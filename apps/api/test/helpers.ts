import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

// Environment must be in place BEFORE the app modules are imported (loadEnv reads process.env).
const envFile = resolve(process.cwd(), '../../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);
process.env.NODE_ENV = 'test';
process.env.EMBED_WORKERS = 'false';
process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS = 'true';
process.env.SMTP_HOST = '';
process.env.PASSWORD_HASH_ROUNDS = '8'; // fast hashing in tests; production default is 12
process.env.DATABASE_URL ??= 'postgresql://biz670:change-me-strong-password@localhost:55432/biz670_test?schema=public';

const { createApp } = await import('../src/app.factory.js');
const { PrismaService } = await import('../src/prisma/prisma.service.js');
const supertest = (await import('supertest')).default;
import type { NestExpressApplication } from '@nestjs/platform-express';

export const PASSWORD = process.env.SEED_DEFAULT_PASSWORD ?? 'ChangeMe!670Biz';

export interface TestApp {
  app: NestExpressApplication;
  http: ReturnType<typeof supertest>;
  prisma: InstanceType<typeof PrismaService>;
  close: () => Promise<void>;
}

export async function boot(): Promise<TestApp> {
  const app = await createApp({ logger: false });
  await app.init();
  const http = supertest(app.getHttpServer());
  return { app, http, prisma: app.get(PrismaService), close: () => app.close() };
}

export interface Session {
  token: string;
  refreshToken: string;
  orgId: string;
  userId: string;
  auth: { Authorization: string };
}

export async function login(t: TestApp, email: string, password = PASSWORD, organization?: string): Promise<Session> {
  const res = await t.http.post('/api/auth/login').send({ email, password, organization }).expect(200);
  return { token: res.body.accessToken, refreshToken: res.body.refreshToken, orgId: res.body.organizationId, userId: res.body.user.id, auth: { Authorization: `Bearer ${res.body.accessToken}` } };
}

export const DEMO = {
  owner: 'owner@demo.670biz.test',
  admin: 'admin@demo.670biz.test',
  accountant: 'accountant@demo.670biz.test',
  sales: 'sales@demo.670biz.test',
  hr: 'hr@demo.670biz.test',
  support: 'support@demo.670biz.test',
  staff: 'staff@demo.670biz.test',
  portalClient: 'portalclient@demo.670biz.test',
  superAdmin: 'superadmin@670biz.test',
  hubClient: 'hubclient@670biz.test',
};

/** Unique suffix so repeated runs never collide on unique constraints. */
export const uid = () => Math.random().toString(36).slice(2, 8);
