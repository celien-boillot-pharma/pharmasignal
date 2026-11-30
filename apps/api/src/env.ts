import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().url(),
  API_PORT: z.coerce.number().int().default(3001),
  /** 127.0.0.1 in development; 0.0.0.0 inside the container (Caddy is the only public entry). */
  API_HOST: z.string().default('127.0.0.1'),
  WEB_ORIGIN: z.string().url().default('http://localhost:5173'),
  /** Public URL of the API, used as the OAuth callback (`/api/connectors/oauth/callback`). Default: http://localhost:API_PORT. */
  API_PUBLIC_URL: z.string().url().optional(),
  MASTER_KEY: z.string().refine((v) => Buffer.from(v, 'base64').length === 32, 'MASTER_KEY must be 32 bytes base64'),
  MASTER_KEY_ID: z.string().default('k1'),
  LEMLIST_DRY_RUN: z.enum(['true', 'false']).default('true'),
  HUBSPOT_WRITE_DRY_RUN: z.enum(['true', 'false']).default('true'),
  AUTO_PUSH_ENABLED: z.enum(['true', 'false']).default('false'),
});

export type Env = z.infer<typeof envSchema>;
export const loadEnv = (source: NodeJS.ProcessEnv = process.env): Env => envSchema.parse(source);
