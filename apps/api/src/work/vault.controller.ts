import { Body, Controller, Delete, Get, Header, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { Audit, Ctx, RequirePermission, Validate } from '../common/decorators.js';
import { idParam } from '../common/pagination.js';
import { VaultService } from './vault.service.js';
import { vaultCreate, vaultListQuery, vaultPatch, vaultSharesBody } from './work.schemas.js';

@ApiTags('Work: vault')
@Controller('work/vault')
export class VaultController {
  constructor(private readonly vault: VaultService) {}

  /** Metadata only: no secret, ciphertext, iv or tag is ever part of a list/get response. */
  @Get()
  @RequirePermission('vault:read')
  @Validate({ query: vaultListQuery })
  list(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof vaultListQuery>) {
    return this.vault.list(ctx, q);
  }

  @Post()
  @RequirePermission('vault:manage')
  @Validate({ body: vaultCreate })
  @Audit('vault.create', 'VaultItem')
  create(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof vaultCreate>) {
    return this.vault.create(ctx, b);
  }

  @Get(':id')
  @RequirePermission('vault:read')
  @Validate({ params: idParam })
  get(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.vault.get(ctx, id);
  }

  @Patch(':id')
  @RequirePermission('vault:manage')
  @Validate({ params: idParam, body: vaultPatch })
  @Audit('vault.update', 'VaultItem')
  update(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof vaultPatch>) {
    return this.vault.update(ctx, id, b);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('vault:manage')
  @Validate({ params: idParam })
  @Audit('vault.delete', 'VaultItem')
  async remove(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.vault.remove(ctx, id);
  }

  @Put(':id/shares')
  @RequirePermission('vault:manage')
  @Validate({ params: idParam, body: vaultSharesBody })
  @Audit('vault.share', 'VaultItem')
  setShares(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof vaultSharesBody>) {
    return this.vault.setShares(ctx, id, b);
  }

  /**
   * The ONLY route that returns a secret. POST (never cached, never prefetched), `no-store`, rate limited,
   * audited by the service ("vault.reveal"; fail-closed) so it carries no @Audit decorator.
   */
  @Post(':id/reveal')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @RequirePermission('vault:read')
  @Validate({ params: idParam })
  reveal(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    this.vault.assertUser(ctx);
    return this.vault.reveal(ctx, id);
  }
}
