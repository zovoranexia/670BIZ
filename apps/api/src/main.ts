import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { createApp } from './app.factory.js';
import { loadEnv } from './config/env.js';
import { startWorkers } from './workers/start-workers.js';

async function bootstrap() {
  const env = loadEnv(); // fails fast on bad configuration
  const app = await createApp();
  if (env.EMBED_WORKERS) await startWorkers(app);
  await app.listen(env.PORT, '0.0.0.0');
  new Logger('Bootstrap').log(`API listening on :${env.PORT} (docs: /api/docs)`);
}

bootstrap().catch((e) => {
  console.error(e);
  process.exit(1);
});
