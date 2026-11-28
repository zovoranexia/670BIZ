import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { ENV, type Env } from '../config/env.js';
import { tenantExtension } from './tenant-extension.js';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly tenants = new Map<string, ReturnType<PrismaService['buildTenant']>>();

  constructor(@Inject(ENV) env: Env) {
    super({
      datasources: { db: { url: env.DATABASE_URL } },
      log: env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
    });
  }

  async onModuleInit() {
    await this.$connect();
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }

  private buildTenant(organizationId: string) {
    return this.$extends(tenantExtension(organizationId));
  }

  /** Tenant-scoped client. Use this in every business service. */
  tenant(organizationId: string) {
    let c = this.tenants.get(organizationId);
    if (!c) {
      c = this.buildTenant(organizationId);
      // Bound the cache: tenants are created lazily and the extension is cheap to rebuild.
      if (this.tenants.size > 500) this.tenants.clear();
      this.tenants.set(organizationId, c);
    }
    return c;
  }
}

export type TenantDb = ReturnType<PrismaService['tenant']>;
/** The transaction client handed to `tenant(org).$transaction(async (tx) => ...)`. */
export type TenantTx = Parameters<Parameters<TenantDb['$transaction']>[0]>[0];
export type Tx = Prisma.TransactionClient;
