import { z } from 'zod';

/**
 * Environment contract. The API refuses to boot with a missing/short secret so a
 * misconfigured production deployment fails loudly instead of running insecurely.
 */
const bool = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(4000),
  APP_URL: z.string().url().default('http://localhost:3000'),
  API_URL: z.string().url().default('http://localhost:4000'),
  CORS_ORIGINS: z.string().default('http://localhost:3000'),

  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().default('redis://localhost:6379'),

  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
  JWT_ACCESS_TTL: z.string().default('15m'),
  JWT_REFRESH_TTL_DAYS: z.coerce.number().int().default(30),
  PASSWORD_HASH_ROUNDS: z.coerce.number().int().min(8).max(15).default(12),

  /** base64-encoded 32 bytes. */
  ENCRYPTION_KEY: z.string().min(1),
  ENCRYPTION_KEY_VERSION: z.coerce.number().int().default(1),
  LICENSE_SIGNING_SECRET: z.string().min(32, 'LICENSE_SIGNING_SECRET must be at least 32 characters'),

  COOKIE_DOMAIN: z.string().optional(),
  COOKIE_SECURE: bool.default(false),

  /** Public, read-only shared demo ("Try demo" on the website). Needs the seeded demo organization. Run it on a separate demo deployment when possible. */
  PUBLIC_DEMO_ENABLED: bool.default(false),

  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().default(587),
  SMTP_USER: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),
  SMTP_SECURE: bool.default(false),
  MAIL_FROM_NAME: z.string().default('670Biz'),
  MAIL_FROM_ADDRESS: z.string().default('no-reply@670biz.example.com'),

  STORAGE_LOCAL_PATH: z.string().default('./storage'),
  RELEASES_PATH: z.string().default('./storage/releases'),

  THROTTLE_TTL_SECONDS: z.coerce.number().int().default(60),
  THROTTLE_LIMIT: z.coerce.number().int().default(120),

  /** Tests/dev only: allow webhook targets on private networks. */
  ALLOW_PRIVATE_WEBHOOK_TARGETS: bool.default(false),
  /** Run BullMQ workers inside the API process (dev/test convenience). */
  EMBED_WORKERS: bool.default(false),
  DISABLE_QUEUES: bool.default(false),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  /**
   * Serve Swagger UI (/api/docs) and the OpenAPI JSON (/api/openapi.json). On by default in
   * development and test; OFF by default in production (the spec lists every internal route).
   * The same spec is committed as docs/openapi.json for integrators.
   */
  API_DOCS_ENABLED: bool.optional(),
});

export type Env = z.infer<typeof schema>;

let cached: Env | undefined;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  if (cached && source === process.env) return cached;
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${lines}`);
  }
  const key = Buffer.from(parsed.data.ENCRYPTION_KEY, 'base64');
  if (key.length !== 32) throw new Error('ENCRYPTION_KEY must be 32 bytes, base64-encoded (openssl rand -base64 32)');
  if (source === process.env) cached = parsed.data;
  return parsed.data;
}

export const ENV = Symbol('ENV');
