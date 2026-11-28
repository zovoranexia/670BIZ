import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { Audit, Ctx, RequirePermission, Validate } from '../common/decorators.js';
import { idParam } from '../common/pagination.js';
import { FixedAssetsService } from './fixed-assets.service.js';
import { assetCreate, assetDispose, assetList, assetPatch, depreciationPreview, depreciationRun } from './ops.schemas.js';

@ApiTags('Accounting')
@Controller('accounting/fixed-assets')
export class FixedAssetsController {
  constructor(private readonly assets: FixedAssetsService) {}

  @Get()
  @RequirePermission('fixed_asset:read')
  @Validate({ query: assetList })
  list(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof assetList>) {
    return this.assets.list(ctx, q);
  }

  /** What a monthly run would post (read-only). Declared before `:id` so "depreciation" is not taken as an id. */
  @Get('depreciation/preview')
  @RequirePermission('fixed_asset:read')
  @Validate({ query: depreciationPreview })
  preview(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof depreciationPreview>) {
    return this.assets.preview(ctx, q.period);
  }

  @Post('depreciation/run')
  @RequirePermission('fixed_asset:update')
  @Validate({ body: depreciationRun })
  @Audit('fixed_asset.depreciation_run', 'FixedAsset')
  run(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof depreciationRun>) {
    return this.assets.run(ctx, b.period);
  }

  @Get(':id')
  @RequirePermission('fixed_asset:read')
  @Validate({ params: idParam })
  get(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.assets.get(ctx, id);
  }

  @Post()
  @RequirePermission('fixed_asset:create')
  @Validate({ body: assetCreate })
  @Audit('fixed_asset.create', 'FixedAsset')
  create(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof assetCreate>) {
    return this.assets.create(ctx, b);
  }

  @Patch(':id')
  @RequirePermission('fixed_asset:update')
  @Validate({ params: idParam, body: assetPatch })
  @Audit('fixed_asset.update', 'FixedAsset')
  update(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof assetPatch>) {
    return this.assets.update(ctx, id, b);
  }

  @Post(':id/dispose')
  @RequirePermission('fixed_asset:update')
  @Validate({ params: idParam, body: assetDispose })
  @Audit('fixed_asset.dispose', 'FixedAsset')
  dispose(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof assetDispose>) {
    return this.assets.dispose(ctx, id, b);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('fixed_asset:delete')
  @Validate({ params: idParam })
  @Audit('fixed_asset.delete', 'FixedAsset')
  async remove(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.assets.remove(ctx, id);
  }
}
