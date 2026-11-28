import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { badRequest } from '../common/errors.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AudienceFilter } from './marketing.schemas.js';

export type Channel = 'EMAIL' | 'SMS';

export interface Candidate {
  kind: 'contact' | 'lead';
  id: string;
  name: string;
  /** E-mail (lowercased) or normalised phone number, depending on the channel. */
  address: string;
}

export interface AudienceStats {
  /** Records matching the segment before any exclusion. */
  candidates: number;
  /** Will actually receive the message. */
  eligible: number;
  excluded: {
    optedOut: number;
    noAddress: number;
    suppressed: number;
    duplicate: number;
  };
}

export const MAX_AUDIENCE = 20_000;
const BATCH = 1000;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE = /^\+?[0-9][0-9\s().-]{5,24}$/;

export function normalizeAddress(channel: Channel, raw: string | null | undefined): string | null {
  const v = (raw ?? '').trim();
  if (!v) return null;
  if (channel === 'EMAIL') return v.length <= 200 && EMAIL.test(v) ? v.toLowerCase() : null;
  if (!PHONE.test(v)) return null;
  const digits = v.replace(/[^\d+]/g, '');
  return digits.length >= 6 ? digits : null;
}

/**
 * Resolves a campaign segment to the people who may actually be messaged.
 * Rules (all enforced here, never in the UI): contacts with `marketingOptOut` are excluded, a usable
 * address for the channel is required, addresses on the suppression list are excluded, and an address
 * is only ever used once per campaign.
 */
@Injectable()
export class AudienceService {
  constructor(private readonly prisma: PrismaService) {}

  async resolve(orgId: string, channel: Channel, f: AudienceFilter): Promise<{ recipients: Candidate[]; stats: AudienceStats }> {
    const db = this.prisma.tenant(orgId);
    const stats: AudienceStats = { candidates: 0, eligible: 0, excluded: { optedOut: 0, noAddress: 0, suppressed: 0, duplicate: 0 } };
    const recipients: Candidate[] = [];
    const seen = new Set<string>();

    const consider = async (rows: { kind: 'contact' | 'lead'; id: string; name: string; raw: string | null; optedOut: boolean }[]) => {
      stats.candidates += rows.length;
      const usable: { kind: 'contact' | 'lead'; id: string; name: string; address: string }[] = [];
      for (const r of rows) {
        if (r.optedOut) stats.excluded.optedOut++;
        else {
          const address = normalizeAddress(channel, r.raw);
          if (!address) stats.excluded.noAddress++;
          else usable.push({ kind: r.kind, id: r.id, name: r.name, address });
        }
      }
      const suppressed = usable.length
        ? new Set((await db.messageSuppression.findMany({ where: { address: { in: [...new Set(usable.map((u) => u.address))] } }, select: { address: true } })).map((s) => s.address))
        : new Set<string>();
      for (const u of usable) {
        if (suppressed.has(u.address)) stats.excluded.suppressed++;
        else if (seen.has(u.address)) stats.excluded.duplicate++;
        else {
          seen.add(u.address);
          recipients.push(u);
          if (recipients.length > MAX_AUDIENCE) throw badRequest('AUDIENCE_TOO_LARGE', `A campaign can reach at most ${MAX_AUDIENCE} recipients; narrow the segment`);
        }
      }
    };

    if (f.scope === 'CUSTOMERS') {
      const where: Prisma.ContactWhereInput = {
        deletedAt: null,
        isCustomer: true,
        status: { in: (f.statuses?.length ? f.statuses : ['ACTIVE']) as never },
        ...(f.customerGroupIds?.length ? { customerGroupId: { in: f.customerGroupIds } } : {}),
        ...(f.tags?.length ? { tags: { hasSome: f.tags } } : {}),
      };
      let cursor: string | undefined;
      for (;;) {
        const page = await db.contact.findMany({
          where,
          orderBy: { id: 'asc' },
          take: BATCH,
          ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
          select: { id: true, name: true, email: true, phone: true, mobile: true, marketingOptOut: true },
        });
        if (!page.length) break;
        cursor = page[page.length - 1]!.id;
        await consider(page.map((c) => ({ kind: 'contact' as const, id: c.id, name: c.name, raw: channel === 'EMAIL' ? c.email : (c.mobile ?? c.phone), optedOut: c.marketingOptOut })));
        if (page.length < BATCH) break;
      }
    } else {
      const where: Prisma.LeadWhereInput = {
        status: 'OPEN',
        convertedContactId: null,
        ...(f.leadStageIds?.length ? { stageId: { in: f.leadStageIds } } : {}),
        ...(f.tags?.length ? { tags: { hasSome: f.tags } } : {}),
      };
      let cursor: string | undefined;
      for (;;) {
        const page = await db.lead.findMany({
          where,
          orderBy: { id: 'asc' },
          take: BATCH,
          ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
          select: { id: true, name: true, email: true, phone: true },
        });
        if (!page.length) break;
        cursor = page[page.length - 1]!.id;
        await consider(page.map((l) => ({ kind: 'lead' as const, id: l.id, name: l.name, raw: channel === 'EMAIL' ? l.email : l.phone, optedOut: false })));
        if (page.length < BATCH) break;
      }
    }
    stats.eligible = recipients.length;
    return { recipients, stats };
  }
}
