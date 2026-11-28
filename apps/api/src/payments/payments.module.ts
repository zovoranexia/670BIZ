import { Module } from '@nestjs/common';
import { InvoicingModule } from '../invoicing/invoicing.module.js';
import { GatewayController } from './gateway.controller.js';
import { GatewayService } from './gateway.service.js';
import { PublicPayController } from './public-pay.controller.js';

@Module({
  imports: [InvoicingModule],
  controllers: [GatewayController, PublicPayController],
  providers: [GatewayService],
  exports: [GatewayService],
})
export class PaymentsModule {}
