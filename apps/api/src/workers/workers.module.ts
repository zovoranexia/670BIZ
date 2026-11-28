import { Module } from '@nestjs/common';
import { InvoicingModule } from '../invoicing/invoicing.module.js';
import { WebhookDeliveryProcessor } from '../webhooks/delivery.processor.js';
import { WorkerProcessors } from './processors.js';

@Module({ imports: [InvoicingModule], providers: [WorkerProcessors, WebhookDeliveryProcessor], exports: [WorkerProcessors, WebhookDeliveryProcessor] })
export class WorkersModule {}
