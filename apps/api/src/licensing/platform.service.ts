import { Injectable } from '@nestjs/common';
import { badRequest } from '../common/errors.js';
import { PrismaService } from '../prisma/prisma.service.js';

/** Resolves the 670Biz vendor organization (Organization.isPlatformOwner = true) that owns plans, orders and licenses. */
@Injectable()
export class PlatformService {
  private cache?: { id: string; at: number };

  constructor(private readonly prisma: PrismaService) {}

  async orgId(): Promise<string> {
    if (this.cache && Date.now() - this.cache.at < 60_000) return this.cache.id;
    const org = await this.prisma.organization.findFirst({ where: { isPlatformOwner: true, deletedAt: null, status: 'ACTIVE' }, select: { id: true } });
    if (!org) throw badRequest('PLATFORM_NOT_CONFIGURED', 'The licensing platform is not configured');
    this.cache = { id: org.id, at: Date.now() };
    return org.id;
  }
}
