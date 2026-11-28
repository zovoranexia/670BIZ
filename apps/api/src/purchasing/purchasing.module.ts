import { Module } from '@nestjs/common';
import { AccountingModule } from '../accounting/accounting.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { BillsService } from './bills.service.js';
import { PurchaseOrdersService } from './purchase-orders.service.js';
import { PurchasingController } from './purchasing.controller.js';
import { SupplierPaymentsService } from './supplier-payments.service.js';
import { SuppliersService } from './suppliers.service.js';

/** Suppliers view, purchase orders, goods receipts, bills, supplier payments, payables aging. */
@Module({
  imports: [AccountingModule, InventoryModule],
  controllers: [PurchasingController],
  providers: [SuppliersService, PurchaseOrdersService, BillsService, SupplierPaymentsService],
  exports: [BillsService, PurchaseOrdersService, SupplierPaymentsService],
})
export class PurchasingModule {}
