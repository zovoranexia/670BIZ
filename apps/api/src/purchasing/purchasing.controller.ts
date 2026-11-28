import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { Audit, Ctx, RequirePermission, Validate } from '../common/decorators.js';
import { forbidden } from '../common/errors.js';
import { idParam } from '../common/pagination.js';
import { BillsService } from './bills.service.js';
import { PurchaseOrdersService } from './purchase-orders.service.js';
import { agingQuery, billCreate, billListQuery, billPatch, billPostBody, convertBody, paymentBody, paymentListQuery, poCreate, poListQuery, poPatch, receiveBody, sendBody, supplierListQuery, voidBody } from './purchasing.schemas.js';
import { SupplierPaymentsService } from './supplier-payments.service.js';
import { SuppliersService } from './suppliers.service.js';

@ApiTags('Purchasing')
@Controller('purchasing')
export class PurchasingController {
  constructor(
    private readonly suppliers: SuppliersService,
    private readonly orders: PurchaseOrdersService,
    private readonly bills: BillsService,
    private readonly payments: SupplierPaymentsService,
  ) {}

  // ------------------------------------------------------------------ suppliers (create/edit: POST/PATCH /crm/suppliers)
  @Get('suppliers')
  @RequirePermission('supplier:read')
  @Validate({ query: supplierListQuery })
  listSuppliers(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof supplierListQuery>) {
    return this.suppliers.list(ctx, q);
  }

  @Get('suppliers/:id/summary')
  @RequirePermission('supplier:read')
  @Validate({ params: idParam })
  supplierSummary(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.suppliers.summary(ctx, id);
  }

  // ------------------------------------------------------------------ purchase orders
  @Get('orders')
  @RequirePermission('purchase_order:read')
  @Validate({ query: poListQuery })
  listOrders(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof poListQuery>) {
    return this.orders.list(ctx, q);
  }

  @Get('orders/lookups')
  @RequirePermission('purchase_order:read')
  orderLookups(@Ctx() ctx: AuthContext) {
    return this.orders.lookups(ctx, false);
  }

  @Post('orders')
  @RequirePermission('purchase_order:create')
  @Validate({ body: poCreate })
  @Audit('purchase_order.create', 'PurchaseOrder')
  createOrder(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof poCreate>) {
    return this.orders.create(ctx, b);
  }

  @Get('orders/:id')
  @RequirePermission('purchase_order:read')
  @Validate({ params: idParam })
  getOrder(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.orders.get(ctx, id);
  }

  @Patch('orders/:id')
  @RequirePermission('purchase_order:update')
  @Validate({ params: idParam, body: poPatch })
  @Audit('purchase_order.update', 'PurchaseOrder')
  updateOrder(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof poPatch>) {
    return this.orders.update(ctx, id, b);
  }

  @Delete('orders/:id')
  @HttpCode(204)
  @RequirePermission('purchase_order:delete')
  @Validate({ params: idParam })
  @Audit('purchase_order.delete', 'PurchaseOrder')
  async deleteOrder(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.orders.remove(ctx, id);
  }

  @Post('orders/:id/approve')
  @HttpCode(200)
  @RequirePermission('purchase_order:approve')
  @Validate({ params: idParam })
  @Audit('purchase_order.approve', 'PurchaseOrder')
  approveOrder(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.orders.approve(ctx, id);
  }

  @Post('orders/:id/send')
  @HttpCode(200)
  @RequirePermission('purchase_order:approve')
  @Validate({ params: idParam, body: sendBody })
  @Audit('purchase_order.send', 'PurchaseOrder')
  sendOrder(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof sendBody>) {
    return this.orders.send(ctx, id, b);
  }

  @Post('orders/:id/receive')
  @HttpCode(200)
  @RequirePermission('purchase_order:receive')
  @Validate({ params: idParam, body: receiveBody })
  @Audit('purchase_order.receive', 'PurchaseOrder')
  receiveOrder(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof receiveBody>) {
    return this.orders.receive(ctx, id, b);
  }

  @Post('orders/:id/cancel')
  @HttpCode(200)
  @RequirePermission('purchase_order:update')
  @Validate({ params: idParam })
  @Audit('purchase_order.cancel', 'PurchaseOrder')
  cancelOrder(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.orders.cancel(ctx, id);
  }

  @Post('orders/:id/close')
  @HttpCode(200)
  @RequirePermission('purchase_order:update')
  @Validate({ params: idParam })
  @Audit('purchase_order.close', 'PurchaseOrder')
  closeOrder(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.orders.close(ctx, id);
  }

  @Post('orders/:id/convert-to-bill')
  @RequirePermission('purchase_order:read', 'bill:create')
  @Validate({ params: idParam, body: convertBody })
  @Audit('purchase_order.convert_to_bill', 'PurchaseOrder')
  convertOrder(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof convertBody>) {
    return this.bills.fromPurchaseOrder(ctx, id, b);
  }

  // ------------------------------------------------------------------ bills
  @Get('bills')
  @RequirePermission('bill:read')
  @Validate({ query: billListQuery })
  listBills(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof billListQuery>) {
    return this.bills.list(ctx, q);
  }

  @Get('bills/aging')
  @RequirePermission('bill:read')
  @Validate({ query: agingQuery })
  aging(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof agingQuery>) {
    return this.bills.aging(ctx, q);
  }

  @Get('bills/lookups')
  @RequirePermission('bill:read')
  billLookups(@Ctx() ctx: AuthContext) {
    return this.orders.lookups(ctx, ctx.permissions.has('bill:pay'));
  }

  @Post('bills')
  @RequirePermission('bill:create')
  @Validate({ body: billCreate })
  @Audit('bill.create', 'Bill')
  createBill(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof billCreate>) {
    if (b.post && !ctx.permissions.has('bill:update')) throw forbidden('MISSING_PERMISSION', 'Missing permission: bill:update (required to post immediately)');
    return this.bills.create(ctx, b);
  }

  @Get('bills/:id')
  @RequirePermission('bill:read')
  @Validate({ params: idParam })
  getBill(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.bills.get(ctx, id);
  }

  @Patch('bills/:id')
  @RequirePermission('bill:update')
  @Validate({ params: idParam, body: billPatch })
  @Audit('bill.update', 'Bill')
  updateBill(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof billPatch>) {
    return this.bills.update(ctx, id, b);
  }

  @Delete('bills/:id')
  @HttpCode(204)
  @RequirePermission('bill:delete')
  @Validate({ params: idParam })
  @Audit('bill.delete', 'Bill')
  async deleteBill(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.bills.remove(ctx, id);
  }

  @Post('bills/:id/post')
  @HttpCode(200)
  @RequirePermission('bill:update')
  @Validate({ params: idParam, body: billPostBody })
  @Audit('bill.post', 'Bill')
  postBill(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof billPostBody>) {
    return this.bills.post(ctx, id, b);
  }

  @Post('bills/:id/void')
  @HttpCode(200)
  @RequirePermission('bill:delete')
  @Validate({ params: idParam, body: voidBody })
  @Audit('bill.void', 'Bill')
  voidBill(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof voidBody>) {
    return this.bills.void(ctx, id, b.reason);
  }

  // ------------------------------------------------------------------ supplier payments
  @Get('payments')
  @RequirePermission('bill:read')
  @Validate({ query: paymentListQuery })
  listPayments(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof paymentListQuery>) {
    return this.payments.list(ctx, q);
  }

  @Get('payments/:id')
  @RequirePermission('bill:read')
  @Validate({ params: idParam })
  getPayment(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.payments.get(ctx, id);
  }

  @Post('payments')
  @RequirePermission('bill:pay')
  @Validate({ body: paymentBody })
  @Audit('bill.payment', 'Payment')
  pay(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof paymentBody>) {
    return this.payments.pay(ctx, b);
  }

  @Post('payments/:id/void')
  @HttpCode(200)
  @RequirePermission('bill:pay')
  @Validate({ params: idParam, body: voidBody })
  @Audit('bill.payment_void', 'Payment')
  voidPayment(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof voidBody>) {
    return this.payments.void(ctx, id, b.reason);
  }
}
