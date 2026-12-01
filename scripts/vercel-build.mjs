#!/usr/bin/env node
/**
 * Vercel build (ADR 0017) — writes `.vercel/output` with the Build Output API v3:
 *   static/              the Vite build of apps/web
 *   functions/api.func/  the Fastify API, bundled by esbuild into one ESM file
 *   config.json          /api/* → the function, everything else → the SPA
 * `@node-rs/argon2` (native, password hashing) cannot be bundled: its package and the platform binary installed by
 * pnpm on the build machine (linux-x64 on Vercel) are copied next to the function.
 */
import { execSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, '.vercel/output');
const fn = join(out, 'functions/api.func');
const run = (cmd) => execSync(cmd, { cwd: root, stdio: 'inherit' });

rmSync(out, { recursive: true, force: true });
mkdirSync(fn, { recursive: true });

// 1. Front-end.
run('pnpm --filter @pg/web build');
cpSync(join(root, 'apps/web/dist'), join(out, 'static'), { recursive: true });

// 2. API bundle.
const requireFromApi = createRequire(join(root, 'apps/api/package.json'));
const esbuild = await import(requireFromApi.resolve('esbuild'));
await esbuild.build({
  entryPoints: [join(root, 'apps/api/src/vercel.ts')],
  outfile: join(fn, 'index.mjs'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  sourcemap: false,
  external: ['@node-rs/argon2', 'pg-native'],
  // CommonJS dependencies inside an ESM bundle need `require`, `__filename` and `__dirname`.
  banner: {
    js: "import { createRequire as __cr } from 'node:module'; import { fileURLToPath as __fu } from 'node:url'; import { dirname as __dn } from 'node:path'; const require = __cr(import.meta.url); const __filename = __fu(import.meta.url); const __dirname = __dn(__filename);",
  },
  logLevel: 'info',
});

// 3. Native argon2: the JS package + every platform binary pnpm installed next to it.
const argonPkg = dirname(realpathSync(requireFromApi.resolve('@node-rs/argon2/package.json')));
const nm = join(fn, 'node_modules/@node-rs');
mkdirSync(nm, { recursive: true });
cpSync(argonPkg, join(nm, 'argon2'), { recursive: true, dereference: true });
const siblings = dirname(argonPkg); // …/.pnpm/@node-rs+argon2@x/node_modules/@node-rs
const store = join(root, 'node_modules/.pnpm');
const binaries = [
  ...readdirSync(siblings).filter((d) => d.startsWith('argon2-')).map((d) => join(siblings, d)),
  ...readdirSync(store)
    .filter((d) => d.startsWith('@node-rs+argon2-'))
    .map((d) => join(store, d, 'node_modules/@node-rs', d.split('+')[1].replace(/@.*$/, ''))),
].filter(existsSync);
for (const b of binaries) cpSync(realpathSync(b), join(nm, b.split('/').pop()), { recursive: true, dereference: true });
if (!binaries.length) throw new Error('No @node-rs/argon2 platform binary found: run `pnpm install` on the build machine.');
writeFileSync(join(fn, 'package.json'), JSON.stringify({ type: 'module' }));

writeFileSync(
  join(fn, '.vc-config.json'),
  JSON.stringify({ runtime: 'nodejs22.x', handler: 'index.mjs', launcherType: 'Nodejs', shouldAddHelpers: false, maxDuration: 300 }, null, 2),
);

// 4. Routing: API first, then real files, then the SPA fallback.
writeFileSync(
  join(out, 'config.json'),
  JSON.stringify(
    {
      version: 3,
      routes: [
        // Security headers on every response (the API adds its own through @fastify/helmet). CSP: see ADR 0017.
        {
          src: '^/(.*)$',
          headers: {
            'X-Frame-Options': 'DENY',
            'X-Content-Type-Options': 'nosniff',
            'Referrer-Policy': 'strict-origin-when-cross-origin',
            'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
          },
          continue: true,
        },
        { src: '^/api(?:/.*)?$', dest: '/api' },
        { src: '^/health$', dest: '/api' },
        { handle: 'filesystem' },
        { src: '^/(.*)$', dest: '/index.html' },
      ],
    },
    null,
    2,
  ),
);
console.log(`Vercel output ready: static + api.func (argon2 binaries: ${binaries.map((b) => b.split('/').pop()).join(', ')})`);
