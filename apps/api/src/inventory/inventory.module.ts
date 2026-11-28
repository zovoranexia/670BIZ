import { Module } from '@nestjs/common';
import { AccountingModule } from '../accounting/accounting.module.js';
import { InventoryController } from './inventory.controller.js';
import { ProductsService } from './products.service.js';
import { StockOpsService } from './stock-ops.service.js';
import { StockService } from './stock.service.js';
import { WarehousesService } from './warehouses.service.js';

/**
 * Products, categories, warehouses, stock levels and movements, adjustments, transfers.
 * `StockService` (stock.service.ts) is the shared contract: the ONLY writer of StockLevel/StockMovement,
 * used by POS, invoicing and purchasing. `StockService.adjust`'s signature and semantics are stable.
 */
@Module({
  imports: [AccountingModule],
  controllers: [InventoryController],
  providers: [StockService, ProductsService, WarehousesService, StockOpsService],
  exports: [StockService, ProductsService],
})
export class InventoryModule {}
