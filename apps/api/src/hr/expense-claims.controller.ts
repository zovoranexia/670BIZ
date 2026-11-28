import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { Audit, Ctx, RequirePermission, Validate } from '../common/decorators.js';
import { ExpenseClaimsService } from './expense-claims.service.js';
import { claimApprove, claimCreate, claimListQuery, claimPatch, claimPay, claimReject, idParam } from './hr.schemas.js';

@ApiTags('HR')
@Controller('hr/expense-claims')
export class ExpenseClaimsController {
  constructor(private readonly claims: ExpenseClaimsService) {}

  @Get()
  @RequirePermission('expense_claim:read')
  @Validate({ query: claimListQuery })
  list(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof claimListQuery>) {
    return this.claims.list(ctx, q);
  }

  @Get('accounts')
  @RequirePermission('expense_claim:read')
  accounts(@Ctx() ctx: AuthContext) {
    return this.claims.expenseAccounts(ctx);
  }

  @Get(':id')
  @RequirePermission('expense_claim:read')
  @Validate({ params: idParam })
  get(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.claims.get(ctx, id);
  }

  @Post()
  @RequirePermission('expense_claim:create')
  @Validate({ body: claimCreate })
  @Audit('expense_claim.create', 'ExpenseClaim')
  create(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof claimCreate>) {
    return this.claims.create(ctx, b);
  }

  @Patch(':id')
  @RequirePermission('expense_claim:create')
  @Validate({ params: idParam, body: claimPatch })
  @Audit('expense_claim.update', 'ExpenseClaim')
  update(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof claimPatch>) {
    return this.claims.update(ctx, id, b);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('expense_claim:create')
  @Validate({ params: idParam })
  @Audit('expense_claim.delete', 'ExpenseClaim')
  async remove(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.claims.remove(ctx, id);
  }

  @Post(':id/submit')
  @HttpCode(200)
  @RequirePermission('expense_claim:create')
  @Validate({ params: idParam })
  @Audit('expense_claim.submit', 'ExpenseClaim')
  submit(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.claims.submit(ctx, id);
  }

  @Post(':id/approve')
  @HttpCode(200)
  @RequirePermission('expense_claim:approve')
  @Validate({ params: idParam, body: claimApprove })
  @Audit('expense_claim.approve', 'ExpenseClaim')
  approve(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof claimApprove>) {
    return this.claims.approve(ctx, id, b);
  }

  @Post(':id/reject')
  @HttpCode(200)
  @RequirePermission('expense_claim:approve')
  @Validate({ params: idParam, body: claimReject })
  @Audit('expense_claim.reject', 'ExpenseClaim')
  reject(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof claimReject>) {
    return this.claims.reject(ctx, id, b.reason);
  }

  @Post(':id/pay')
  @HttpCode(200)
  @RequirePermission('expense_claim:approve')
  @Validate({ params: idParam, body: claimPay })
  @Audit('expense_claim.pay', 'ExpenseClaim')
  pay(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof claimPay>) {
    return this.claims.pay(ctx, id, b);
  }
}
