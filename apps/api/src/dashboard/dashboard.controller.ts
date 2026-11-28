import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { Ctx, RequirePermission, Validate } from '../common/decorators.js';
import { DashboardService } from './dashboard.service.js';
import { SearchService } from './search.service.js';

const searchQuery = z.object({ q: z.string().trim().max(120).default('') });

@ApiTags('Dashboard')
@Controller()
export class DashboardController {
  constructor(
    private readonly dashboard: DashboardService,
    private readonly search: SearchService,
  ) {}

  @Get('dashboard')
  @RequirePermission('dashboard:read')
  summary(@Ctx() ctx: AuthContext) {
    return this.dashboard.summary(ctx);
  }

  /** Command-palette record search; each resource is filtered by the caller's own permissions. */
  @Get('search')
  @RequirePermission('dashboard:read')
  @Validate({ query: searchQuery })
  async find(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof searchQuery>) {
    return { items: await this.search.search(ctx, q.q) };
  }
}
