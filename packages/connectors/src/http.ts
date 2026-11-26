/**
 * Read-only HTTP client for connectors.
 * Guard rail: only GET/HEAD are possible — there is no code path that can write to an external tool.
 */

export class ConnectorHttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export class ReadOnlyViolation extends Error {}

export interface ReadOptions {
  headers?: Record<string, string>;
  timeoutMs?: number;
  retries?: number;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function readRequest(url: string, opts: ReadOptions & { method?: string } = {}): Promise<Response> {
  const method = (opts.method ?? 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') throw new ReadOnlyViolation(`Méthode ${method} refusée : les connecteurs sont en lecture seule.`);
  const f = opts.fetchImpl ?? fetch;
  const retries = opts.retries ?? 4;
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 30_000);
    const onAbort = () => ctrl.abort();
    opts.signal?.addEventListener('abort', onAbort);
    try {
      const res = await f(url, { method, headers: { accept: 'application/json', ...opts.headers }, signal: ctrl.signal });
      if (res.status === 429 || res.status >= 500) {
        lastErr = new ConnectorHttpError(res.status, `HTTP ${res.status}`);
        if (attempt < retries) {
          const retryAfter = Number(res.headers.get('retry-after'));
          const backoff = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : Math.min(30_000, 500 * 2 ** attempt);
          await sleep(backoff + Math.random() * 250); // jitter
          continue;
        }
      }
      return res;
    } catch (e) {
      lastErr = e;
      if (opts.signal?.aborted || attempt >= retries) break;
      await sleep(Math.min(30_000, 500 * 2 ** attempt) + Math.random() * 250);
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

export async function readJson<T>(url: string, opts: ReadOptions = {}): Promise<T> {
  const res = await readRequest(url, opts);
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new ConnectorHttpError(res.status, `HTTP ${res.status} sur ${new URL(url).host}${body ? ` — ${body.slice(0, 200)}` : ''}`);
  }
  return (await res.json()) as T;
}

/** Reads a dot path (`a.b.0.c`) in a JSON value. */
export function getPath(obj: unknown, path: string): unknown {
  if (!path) return obj;
  let cur: unknown = obj;
  for (const part of path.split('.')) {
    if (cur === null || cur === undefined) return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

export const normFiness = (v: unknown): string | null => {
  const s = String(v ?? '').replace(/\s/g, '');
  return /^[0-9AB]{9}$/i.test(s) ? s.toUpperCase() : null;
};
export const normSiret = (v: unknown): string | null => {
  const s = String(v ?? '').replace(/\D/g, '');
  return s.length === 14 || s.length === 9 ? s : null;
};
