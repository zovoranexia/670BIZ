import { Body, Controller, Delete, Get, Header, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { Audit, Ctx, RequirePermission, Validate } from '../common/decorators.js';
import { idParam, type PageQuery } from '../common/pagination.js';
import { PosService } from './pos.service.js';
import { cashMovementBody, catalogQuery, closeSessionBody, holdBody, holdQuery, openSessionBody, registerBody, registerPatch, registerQuery, returnBody, saleBody, salesQuery, sessionQuery } from './pos.schemas.js';
import { PosSalesService } from './sales.service.js';

const currentQuery = z.object({ registerId: z.string().min(1) });

@ApiTags('Point of sale')
@Controller('pos')
export class PosController {
  constructor(
    private readonly pos: PosService,
    private readonly sales: PosSalesService,
  ) {}

  // ------------------------------------------------------------------ registers
  @Get('registers')
  @RequirePermission('pos:use')
  @Validate({ query: registerQuery })
  listRegisters(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof registerQuery>) {
    return this.pos.listRegisters(ctx, q as PageQuery & z.infer<typeof registerQuery>);
  }

  @Get('registers/:id')
  @RequirePermission('pos:use')
  @Validate({ params: idParam })
  getRegister(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.pos.getRegister(ctx, id);
  }

  @Post('registers')
  @RequirePermission('pos:manage')
  @Validate({ body: registerBody })
  @Audit('pos.register.create', 'PosRegister')
  createRegister(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof registerBody>) {
    return this.pos.createRegister(ctx, b);
  }

  @Patch('registers/:id')
  @RequirePermission('pos:manage')
  @Validate({ params: idParam, body: registerPatch })
  @Audit('pos.register.update', 'PosRegister')
  updateRegister(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof registerPatch>) {
    return this.pos.updateRegister(ctx, id, b);
  }

  @Delete('registers/:id')
  @HttpCode(204)
  @RequirePermission('pos:manage')
  @Validate({ params: idParam })
  @Audit('pos.register.delete', 'PosRegister')
  async deleteRegister(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.pos.deleteRegister(ctx, id);
  }

  // ------------------------------------------------------------------ shifts
  @Get('sessions')
  @RequirePermission('pos:use')
  @Validate({ query: sessionQuery })
  listSessions(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof sessionQuery>) {
    return this.pos.listSessions(ctx, q as PageQuery & z.infer<typeof sessionQuery>);
  }

  @Get('sessions/current')
  @RequirePermission('pos:use')
  @Validate({ query: currentQuery })
  async current(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof currentQuery>) {
    return { session: await this.pos.currentSession(ctx, q.registerId) };
  }

  @Post('sessions')
  @RequirePermission('pos:use')
  @Validate({ body: openSessionBody })
  @Audit('pos.session.open', 'PosSession')
  openSession(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof openSessionBody>) {
    return this.pos.openSession(ctx, b);
  }

  @Get('sessions/:id')
  @RequirePermission('pos:use')
  @Validate({ params: idParam })
  session(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.pos.summary(ctx, id);
  }

  /** Z-report: the same summary, meant to be printed when the shift closes. */
  @Get('sessions/:id/z-report')
  @RequirePermission('pos:use')
  @Validate({ params: idParam })
  zReport(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.pos.summary(ctx, id);
  }

  @Post('sessions/:id/cash-movements')
  @RequirePermission('pos:use')
  @Validate({ params: idParam, body: cashMovementBody })
  @Audit('pos.cash_movement', 'PosSession')
  cashMovement(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof cashMovementBody>) {
    return this.pos.addCashMovement(ctx, id, b);
  }

  @Post('sessions/:id/close')
  @HttpCode(200)
  @RequirePermission('pos:use')
  @Validate({ params: idParam, body: closeSessionBody })
  @Audit('pos.session.close', 'PosSession')
  closeSession(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof closeSessionBody>) {
    return this.pos.closeSession(ctx, id, b);
  }

  // ------------------------------------------------------------------ catalogue
  @Get('catalog')
  @RequirePermission('pos:use')
  @Validate({ query: catalogQuery })
  catalog(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof catalogQuery>) {
    return this.pos.catalog(ctx, q as PageQuery & z.infer<typeof catalogQuery>);
  }

  @Get('categories')
  @RequirePermission('pos:use')
  categories(@Ctx() ctx: AuthContext) {
    return this.pos.categories(ctx);
  }

  @Get('payment-accounts')
  @RequirePermission('pos:use')
  paymentAccounts(@Ctx() ctx: AuthContext) {
    return this.pos.paymentAccounts(ctx);
  }

  // ------------------------------------------------------------------ held carts
  @Get('holds')
  @RequirePermission('pos:use')
  @Validate({ query: holdQuery })
  holds(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof holdQuery>) {
    return this.pos.listHolds(ctx, q.registerId);
  }

  @Post('holds')
  @RequirePermission('pos:use')
  @Validate({ body: holdBody })
  hold(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof holdBody>) {
    return this.pos.hold(ctx, b);
  }

  @Post('holds/:id/resume')
  @HttpCode(200)
  @RequirePermission('pos:use')
  @Validate({ params: idParam })
  resume(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.pos.resumeHold(ctx, id);
  }

  @Delete('holds/:id')
  @HttpCode(204)
  @RequirePermission('pos:use')
  @Validate({ params: idParam })
  async discard(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.pos.discardHold(ctx, id);
  }

  // ------------------------------------------------------------------ sales, receipts, returns
  @Post('sales')
  @RequirePermission('pos:use')
  @Validate({ body: saleBody })
  @Audit('pos.sale', 'Invoice')
  sale(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof saleBody>) {
    return this.sales.sale(ctx, b);
  }

  @Get('sales')
  @RequirePermission('pos:use')
  @Validate({ query: salesQuery })
  listSales(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof salesQuery>) {
    return this.sales.list(ctx, q as PageQuery & z.infer<typeof salesQuery>);
  }

  @Get('sales/:id')
  @RequirePermission('pos:use')
  @Validate({ params: idParam })
  saleDetail(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.sales.detail(ctx, id);
  }

  @Get('sales/:id/receipt.html')
  @RequirePermission('pos:use')
  @Validate({ params: idParam })
  @Header('Content-Type', 'text/html; charset=utf-8')
  receipt(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.sales.receiptHtml(ctx, id);
  }

  @Post('sales/:id/return')
  @RequirePermission('pos:refund')
  @Validate({ params: idParam, body: returnBody })
  @Audit('pos.return', 'CreditNote')
  returnSale(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof returnBody>) {
    return this.sales.returnSale(ctx, id, b);
  }

  @Get('returns/:id')
  @RequirePermission('pos:use')
  @Validate({ params: idParam })
  returnDetail(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.sales.returnDetail(ctx, id);
  }

  @Get('returns/:id/receipt.html')
  @RequirePermission('pos:use')
  @Validate({ params: idParam })
  @Header('Content-Type', 'text/html; charset=utf-8')
  returnReceipt(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.sales.returnReceiptHtml(ctx, id);
  }
}
