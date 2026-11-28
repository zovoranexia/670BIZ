import { NestFactory } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { AppModule } from './app.module.js';
import { loadEnv } from './config/env.js';

/** Shared by main.ts and the e2e tests so tests exercise exactly the production pipeline. */
export async function createApp(opts: { logger?: false | ('log' | 'error' | 'warn' | 'debug')[] } = {}): Promise<NestExpressApplication> {
  const env = loadEnv();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true, // gateway webhooks verify signatures over the exact bytes received
    logger: opts.logger ?? (env.NODE_ENV === 'production' ? ['error', 'warn', 'log'] : ['error', 'warn', 'log', 'debug']),
    bodyParser: true,
  });
  app.set('trust proxy', 1); // behind nginx: req.ip is the real client
  app.disable('x-powered-by');
  app.use(helmet({ contentSecurityPolicy: false /* JSON API; the web app sets its own CSP */, crossOriginResourcePolicy: { policy: 'same-site' } }));
  app.enableCors({
    origin: env.CORS_ORIGINS.split(',').map((o) => o.trim()),
    credentials: true,
    allowedHeaders: ['Authorization', 'Content-Type', 'x-api-key', 'Idempotency-Key'],
  });
  app.setGlobalPrefix('api');
  app.enableShutdownHooks();
  if (env.API_DOCS_ENABLED ?? env.NODE_ENV !== 'production') setupSwagger(app);
  return app;
}

/** The OpenAPI document (also written to docs/openapi.json by `pnpm docs:api`). */
export function buildOpenApiDocument(app: INestApplication) {
  const config = new DocumentBuilder()
    .setTitle('670Biz API')
    .setDescription('REST API v2 for the 670Biz business suite and licensing platform. Tenant-scoped; the permission each route needs is listed in docs/API_REFERENCE.md and docs/RBAC.md. See docs/API.md for authentication, errors, pagination and webhooks.')
    .setVersion('2.0')
    .addBearerAuth()
    .addApiKey({ type: 'apiKey', name: 'x-api-key', in: 'header' }, 'api-key')
    .build();
  return SwaggerModule.createDocument(app, config);
}

export function setupSwagger(app: INestApplication) {
  SwaggerModule.setup('api/docs', app, buildOpenApiDocument(app), { jsonDocumentUrl: 'api/openapi.json' });
}
