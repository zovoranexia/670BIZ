import { Inject, Injectable } from '@nestjs/common';
import { CryptoService } from '../common/crypto.service.js';
import { badRequest } from '../common/errors.js';
import { ENV, type Env } from '../config/env.js';
import { PrismaService } from '../prisma/prisma.service.js';

/**
 * Unsubscribe links. token = `<subjectId>.<campaignId>.<HMAC-SHA256(subjectId, campaignId)>` where the subject is the
 * contact (or lead) the message was sent to. The HMAC key is derived from the server's ENCRYPTION_KEY, so a token cannot
 * be forged or re-targeted to another contact/campaign; comparison is constant-time.
 */
@Injectable()
export class UnsubscribeService {
  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly crypto: CryptoService,
    private readonly prisma: PrismaService,
  ) {}

  private sign(subjectId: string, campaignId: string): string {
    return this.crypto.hmac(this.env.ENCRYPTION_KEY, `marketing-unsubscribe|${subjectId}|${campaignId}`);
  }

  token(subjectId: string, campaignId: string): string {
    return `${subjectId}.${campaignId}.${this.sign(subjectId, campaignId)}`;
  }

  url(subjectId: string, campaignId: string): string {
    return `${this.env.API_URL.replace(/\/+$/, '')}/api/public/marketing/unsubscribe?token=${encodeURIComponent(this.token(subjectId, campaignId))}`;
  }

  /** Returns the ids when the token is authentic, otherwise null. */
  verify(token: string): { subjectId: string; campaignId: string } | null {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [subjectId, campaignId, sig] = parts as [string, string, string];
    if (!/^[\w-]{1,40}$/.test(subjectId) || !/^[\w-]{1,40}$/.test(campaignId) || !/^[0-9a-f]{64}$/.test(sig)) return null;
    return this.crypto.safeEqual(sig, this.sign(subjectId, campaignId)) ? { subjectId, campaignId } : null;
  }

  /** Describes what a valid token would unsubscribe, without changing anything (for the confirmation page). */
  async describe(token: string) {
    const t = this.verify(token);
    if (!t) throw badRequest('INVALID_TOKEN', 'This unsubscribe link is not valid');
    const campaign = await this.prisma.campaign.findUnique({ where: { id: t.campaignId }, select: { id: true, organizationId: true, organization: { select: { name: true } } } });
    const recipient = campaign ? await this.prisma.campaignRecipient.findFirst({ where: { campaignId: campaign.id, OR: [{ contactId: t.subjectId }, { leadId: t.subjectId }] }, select: { id: true } }) : null;
    if (!campaign || !recipient) throw badRequest('INVALID_TOKEN', 'This unsubscribe link is not valid');
    return { organizationName: campaign.organization.name };
  }

  /**
   * Opts the recipient out of marketing. Idempotent. A contact gets `marketingOptOut = true` (re-subscribing is an
   * explicit edit by staff); a lead's address goes on the suppression list. The campaign's recipient row is marked
   * UNSUBSCRIBED and the campaign counter is recomputed from the rows.
   */
  async unsubscribe(token: string) {
    const t = this.verify(token);
    if (!t) throw badRequest('INVALID_TOKEN', 'This unsubscribe link is not valid');
    const campaign = await this.prisma.campaign.findUnique({ where: { id: t.campaignId }, select: { id: true, name: true, organizationId: true, organization: { select: { name: true } } } });
    if (!campaign) throw badRequest('INVALID_TOKEN', 'This unsubscribe link is not valid');
    const orgId = campaign.organizationId;
    const recipient = await this.prisma.campaignRecipient.findFirst({ where: { campaignId: campaign.id, OR: [{ contactId: t.subjectId }, { leadId: t.subjectId }] } });
    if (!recipient) throw badRequest('INVALID_TOKEN', 'This unsubscribe link is not valid');

    const already = recipient.status === 'UNSUBSCRIBED';
    await this.prisma.$transaction(async (tx) => {
      if (recipient.contactId) {
        // Explicit organizationId: the public route has no tenant client.
        const res = await tx.contact.updateMany({ where: { id: recipient.contactId, organizationId: orgId, marketingOptOut: false }, data: { marketingOptOut: true } });
        if (res.count) {
          await tx.interaction.create({ data: { organizationId: orgId, contactId: recipient.contactId, type: 'NOTE', subject: 'Unsubscribed from marketing', body: `Unsubscribed via the link in campaign "${campaign.name}".` } });
        }
      }
      const address = (recipient.email ?? recipient.phone ?? '').toLowerCase();
      if (recipient.leadId && address) {
        await tx.messageSuppression.upsert({ where: { organizationId_address: { organizationId: orgId, address } }, create: { organizationId: orgId, address, reason: 'unsubscribed' }, update: {} });
      }
      if (!already) await tx.campaignRecipient.update({ where: { id: recipient.id }, data: { status: 'UNSUBSCRIBED' } });
      const unsubscribedCount = await tx.campaignRecipient.count({ where: { campaignId: campaign.id, status: 'UNSUBSCRIBED' } });
      await tx.campaign.update({ where: { id: campaign.id }, data: { unsubscribedCount } });
    });
    return { ok: true, alreadyUnsubscribed: already, organizationName: campaign.organization.name };
  }
}
