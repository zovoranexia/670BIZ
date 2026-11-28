import { Module } from '@nestjs/common';
import { AccountingModule } from '../accounting/accounting.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { InvoicingModule } from '../invoicing/invoicing.module.js';
import { PosController } from './pos.controller.js';
import { PosService } from './pos.service.js';
import { PosSalesService } from './sales.service.js';

/** Point of sale: registers, shifts (sessions), cash movements, sales, receipts, returns, parked carts. */
@Module({
  imports: [AccountingModule, InventoryModule, InvoicingModule],
  controllers: [PosController],
  providers: [PosService, PosSalesService],
})
export class PosModule {}
