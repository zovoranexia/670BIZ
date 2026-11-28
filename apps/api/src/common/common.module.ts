import { Global, Module } from '@nestjs/common';
import { ENV, loadEnv } from '../config/env.js';
import { MailService } from '../mail/mail.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { QueueService } from '../queues/queue.service.js';
import { AccessService } from './access.service.js';
import { CryptoService } from './crypto.service.js';
import { NumberingService } from './numbering.service.js';
import { DomainEvents } from '../events/domain-events.js';
import { WebhookDispatcher } from '../webhooks/dispatcher.service.js';

/** Cross-cutting providers available everywhere (config, DB, crypto, numbering, queues, mail). */
@Global()
@Module({
  providers: [{ provide: ENV, useFactory: () => loadEnv() }, PrismaService, CryptoService, AccessService, NumberingService, QueueService, MailService, DomainEvents, WebhookDispatcher],
  exports: [ENV, PrismaService, CryptoService, AccessService, NumberingService, QueueService, MailService, DomainEvents, WebhookDispatcher],
})
export class CommonModule {}
