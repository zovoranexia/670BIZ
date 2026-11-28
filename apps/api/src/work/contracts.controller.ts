import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { Audit, Ctx, RequirePermission, Validate } from '../common/decorators.js';
import { idParam } from '../common/pagination.js';
import { ContractsService } from './contracts.service.js';
import { contractCreate, contractListQuery, contractPatch, contractStatusBody } from './work.schemas.js';

@ApiTags('Work: contracts')
@Controller('work/contracts')
export class ContractsController {
  constructor(private readonly contracts: ContractsService) {}

  @Get()
  @RequirePermission('contract:read')
  @Validate({ query: contractListQuery })
  list(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof contractListQuery>) {
    return this.contracts.list(ctx, q);
  }

  @Post()
  @RequirePermission('contract:create')
  @Validate({ body: contractCreate })
  @Audit('contract.create', 'Contract')
  create(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof contractCreate>) {
    return this.contracts.create(ctx, b);
  }

  @Get(':id')
  @RequirePermission('contract:read')
  @Validate({ params: idParam })
  get(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.contracts.get(ctx, id);
  }

  @Patch(':id')
  @RequirePermission('contract:update')
  @Validate({ params: idParam, body: contractPatch })
  @Audit('contract.update', 'Contract')
  update(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof contractPatch>) {
    return this.contracts.update(ctx, id, b);
  }

  @Post(':id/status')
  @HttpCode(200)
  @RequirePermission('contract:update')
  @Validate({ params: idParam, body: contractStatusBody })
  @Audit('contract.status', 'Contract')
  setStatus(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof contractStatusBody>) {
    return this.contracts.setStatus(ctx, id, b);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('contract:delete')
  @Validate({ params: idParam })
  @Audit('contract.delete', 'Contract')
  async remove(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.contracts.remove(ctx, id);
  }
}
