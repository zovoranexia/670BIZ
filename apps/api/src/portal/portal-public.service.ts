import { Injectable } from '@nestjs/common';
import { AccessService } from '../common/access.service.js';
import { DomainError, notFound, unauthorized } from '../common/errors.js';
import { AuthService, type ClientInfo } from '../auth/auth.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

/** Identical for an unknown email, a wrong password, a locked account, a staff account and a customer of ANOTHER organization. */
const generic = () => unauthorized('INVALID_CREDENTIALS', 'Email or password is incorrect');

@Injectable()
export class PortalPublicService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly auth: AuthService,
  ) {}

  /** The organization behind /portal/<slug>, only while its portal is switched on (flag AND module). */
  private async activePortalOrg(slug: string) {
    const org = await this.prisma.organization.findFirst({
      where: { slug, status: 'ACTIVE', deletedAt: null, portalEnabled: true },
      select: { id: true, name: true, slug: true, logoUrl: true, brandPrimaryHex: true, brandAccentHex: true, defaultLocale: true },
    });
    if (!org) return null;
    const access = await this.access.organization(org.id);
    return access?.modules.has('CLIENT_PORTAL') ? org : null;
  }

  /** Branding only. Nothing else about the organization (no email, address, tax id, ids of people) is exposed. */
  async branding(slug: string) {
    const org = await this.activePortalOrg(slug);
    if (!org) throw notFound('Portal');
    return { name: org.name, slug: org.slug, logoUrl: org.logoUrl, brandPrimaryHex: org.brandPrimaryHex, brandAccentHex: org.brandAccentHex, defaultLocale: org.defaultLocale, portalEnabled: true };
  }

  /**
   * Customer sign-in for ONE organization. Only a CLIENT membership of exactly that organization succeeds; every other
   * outcome is the same 401, so the endpoint cannot be used to learn which emails or organizations exist.
   */
  async login(slug: string, email: string, password: string, client: ClientInfo) {
    const org = await this.activePortalOrg(slug);
    if (!org) throw generic(); // the public branding endpoint already tells the world this portal does not exist
    let result: Awaited<ReturnType<AuthService['login']>>;
    try {
      result = await this.auth.login(email, password, slug, client);
    } catch (e) {
      if (e instanceof DomainError) throw generic();
      throw e;
    }
    if (result.user.role !== 'CLIENT' || result.organizationId !== org.id) {
      await this.auth.logout(result.refreshToken); // never leave a session behind for a staff account or another organization
      throw generic();
    }
    return result;
  }
}
