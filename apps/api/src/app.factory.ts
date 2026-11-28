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
  setupSwagger(app);
  return app;
}

export function setupSwagger(app: INestApplication) {
  const config = new DocumentBuilder()
    .setTitle('670Biz API')
    .setDescription('REST API v2 for the 670Biz business suite and licensing platform. Tenant-scoped; permissions per route are listed in docs/RBAC.md.')
    .setVersion('2.0')
    .addBearerAuth()
    .addApiKey({ type: 'apiKey', name: 'x-api-key', in: 'header' }, 'api-key')
    .build();
  const doc = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('api/docs', app, doc, { jsonDocumentUrl: 'api/openapi.json' });
}
