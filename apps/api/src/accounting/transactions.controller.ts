import { Body, Controller, Get, Param, Patch, Post, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { Audit, Ctx, RequirePermission, Validate } from '../common/decorators.js';
import { idParam } from '../common/pagination.js';
import { categoryBody, categoryPatch, transactionCreate, transactionList, transactionPatch, voidBody } from './ops.schemas.js';
import { TransactionsService } from './transactions.service.js';

@ApiTags('Accounting')
@Controller('accounting')
export class TransactionsController {
  constructor(private readonly transactions: TransactionsService) {}

  @Get('transactions')
  @RequirePermission('transaction:read')
  @Validate({ query: transactionList })
  list(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof transactionList>) {
    return this.transactions.list(ctx, q);
  }

  @Get('transactions/export')
  @RequirePermission('transaction:read')
  @Validate({ query: transactionList })
  async export(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof transactionList>, @Res({ passthrough: true }) res: Response) {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="transactions.csv"');
    return this.transactions.exportCsv(ctx, q);
  }

  @Get('transactions/:id')
  @RequirePermission('transaction:read')
  @Validate({ params: idParam })
  get(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.transactions.get(ctx, id);
  }

  @Post('transactions')
  @RequirePermission('transaction:create')
  @Validate({ body: transactionCreate })
  @Audit('transaction.create', 'Transaction')
  create(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof transactionCreate>) {
    return this.transactions.create(ctx, b);
  }

  @Patch('transactions/:id')
  @RequirePermission('transaction:update')
  @Validate({ params: idParam, body: transactionPatch })
  @Audit('transaction.update', 'Transaction')
  update(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof transactionPatch>) {
    return this.transactions.update(ctx, id, b);
  }

  /** Void by reversal (`transaction:delete`): posts the mirror entry and keeps the row for audit. */
  @Post('transactions/:id/void')
  @RequirePermission('transaction:delete')
  @Validate({ params: idParam, body: voidBody })
  @Audit('transaction.void', 'Transaction')
  void(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof voidBody>) {
    return this.transactions.void(ctx, id, b);
  }

  // ------------------------------------------------------------ categories
  @Get('transaction-categories')
  @RequirePermission('transaction:read')
  categories(@Ctx() ctx: AuthContext) {
    return this.transactions.listCategories(ctx);
  }

  @Post('transaction-categories')
  @RequirePermission('transaction:create')
  @Validate({ body: categoryBody })
  @Audit('transaction_category.create', 'TransactionCategory')
  createCategory(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof categoryBody>) {
    return this.transactions.createCategory(ctx, b);
  }

  @Patch('transaction-categories/:id')
  @RequirePermission('transaction:update')
  @Validate({ params: idParam, body: categoryPatch })
  @Audit('transaction_category.update', 'TransactionCategory')
  updateCategory(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof categoryPatch>) {
    return this.transactions.updateCategory(ctx, id, b);
  }
}
