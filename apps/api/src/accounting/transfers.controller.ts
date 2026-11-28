import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { Audit, Ctx, RequirePermission, Validate } from '../common/decorators.js';
import { idParam } from '../common/pagination.js';
import { transferCreate, transferList, voidBody } from './ops.schemas.js';
import { TransfersService } from './transfers.service.js';

@ApiTags('Accounting')
@Controller('accounting/transfers')
export class TransfersController {
  constructor(private readonly transfers: TransfersService) {}

  @Get()
  @RequirePermission('transfer:read')
  @Validate({ query: transferList })
  list(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof transferList>) {
    return this.transfers.list(ctx, q);
  }

  @Get(':id')
  @RequirePermission('transfer:read')
  @Validate({ params: idParam })
  get(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.transfers.get(ctx, id);
  }

  @Post()
  @RequirePermission('transfer:create')
  @Validate({ body: transferCreate })
  @Audit('transfer.create', 'Transfer')
  create(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof transferCreate>) {
    return this.transfers.create(ctx, b);
  }

  /** Void by reversal. The resource has no delete action, so this needs the ledger's reverse permission. */
  @Post(':id/void')
  @RequirePermission('transfer:read', 'journal_entry:reverse')
  @Validate({ params: idParam, body: voidBody })
  @Audit('transfer.void', 'Transfer')
  void(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof voidBody>) {
    return this.transfers.void(ctx, id, b);
  }
}
