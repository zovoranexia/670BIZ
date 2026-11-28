import { Injectable } from '@nestjs/common';
import { moduleOfPermission, type PermissionKey } from '@670biz/shared';
import type { AuthContext } from '../common/auth-context.js';
import { forbidden } from '../common/errors.js';
import { D } from '../common/money.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { contactListWhere, type ContactFilters } from './contacts.service.js';
import { contactCreate, type ImportRow } from './crm.schemas.js';

const EXPORT_MAX = 10_000;

/** RFC 4180 quoting, plus a leading apostrophe on cells a spreadsheet would run as a formula (=, @, tab, CR, or +/- that is not a plain phone number). */
export function csvCell(v: unknown): string {
  let t = v === null || v === undefined ? '' : String(v);
  if (/^[=@\t\r]/.test(t) || (/^[+-]/.test(t) && !/^\+[\d\s().]+$/.test(t))) t = `'${t}`;
  return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
}

const can = (ctx: AuthContext, key: PermissionKey) => {
  const mod = moduleOfPermission(key);
  return ctx.permissions.has(key) && (mod === 'CORE' || ctx.modules.has(mod));
};

export interface ImportResult {
  total: number;
  valid: number;
  created: number;
  skipped: { row: number; reason: 'DUPLICATE_EMAIL' | 'DUPLICATE_CODE'; value: string }[];
  errors: { row: number; field: string; message: string }[];
  dryRun: boolean;
}

/** CSV export / import of contacts and the owner picker. Kept apart from ContactsService so the core CRUD stays small. */
@Injectable()
export class ContactsIoService {
  constructor(private readonly prisma: PrismaService) {}

  /** Active members who can own a contact or lead. */
  async owners(ctx: AuthContext) {
    const rows = await this.prisma.tenant(ctx.orgId).membership.findMany({ where: { status: 'ACTIVE' }, include: { user: { select: { id: true, name: true, email: true } } }, orderBy: { createdAt: 'asc' } });
    return rows.map((m) => ({ id: m.user.id, name: m.user.name, email: m.user.email })).sort((a, b) => a.name.localeCompare(b.name));
  }

  /** CSV of the contacts matching the list filters (max 10 000 rows, same visibility rules as the list). */
  async exportCsv(ctx: AuthContext, q: ContactFilters): Promise<string> {
    const rows = await this.prisma.tenant(ctx.orgId).contact.findMany({
      where: contactListWhere(ctx, q, 'contact'),
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      take: EXPORT_MAX,
      include: { customerGroup: { select: { name: true } }, company: { select: { name: true } } },
    });
    const head = ['code', 'type', 'name', 'firstName', 'lastName', 'company', 'jobTitle', 'email', 'phone', 'mobile', 'website', 'taxId', 'status', 'group', 'paymentTermsDays', 'creditLimit', 'currencyCode', 'tags', 'source', 'marketingOptOut', 'isCustomer', 'isSupplier', 'createdAt'];
    const lines = [head.join(',')];
    for (const c of rows) {
      lines.push(
        [c.code, c.type, c.name, c.firstName, c.lastName, c.company?.name, c.jobTitle, c.email, c.phone, c.mobile, c.website, c.taxId, c.status, c.customerGroup?.name, c.paymentTermsDays, c.creditLimit ? D(c.creditLimit).toFixed(4) : '', c.currencyCode, c.tags.join(';'), c.source, c.marketingOptOut, c.isCustomer, c.isSupplier, c.createdAt.toISOString()]
          .map(csvCell)
          .join(','),
      );
    }
    return lines.join('\r\n') + '\r\n';
  }

  /**
   * CSV import. Each row is normalised and validated with the same schema as POST /crm/contacts; valid rows are created (unless
   * `dryRun`), rows repeating an existing or earlier e-mail / code are skipped, invalid rows are reported with row, field and reason.
   * Imported contacts are customers (suppliers are managed in Purchasing).
   */
  async importRows(ctx: AuthContext, rows: ImportRow[], dryRun: boolean): Promise<ImportResult> {
    if (!can(ctx, 'contact:create')) throw forbidden('MISSING_PERMISSION', 'Missing permission: contact:create');
    const db = this.prisma.tenant(ctx.orgId);
    const clean = (v: string | undefined) => {
      const t = v?.replace(/^'(?=[=+\-@\t\r])/, '').trim(); // undo the export's formula guard
      return t ? t : undefined;
    };

    const groups = new Map((await db.customerGroup.findMany({ select: { id: true, name: true } })).map((g) => [g.name.toLowerCase(), g.id]));
    const emails = [...new Set(rows.map((r) => clean(r.email)?.toLowerCase()).filter((e): e is string => !!e))];
    const codes = [...new Set(rows.map((r) => clean(r.code)).filter((e): e is string => !!e))];
    const companyNames = [...new Set(rows.map((r) => clean(r.company)?.toLowerCase()).filter((e): e is string => !!e))];
    const [existingEmails, existingCodes, companies] = await Promise.all([
      emails.length ? db.contact.findMany({ where: { deletedAt: null, OR: emails.map((e) => ({ email: { equals: e, mode: 'insensitive' as const } })) }, select: { email: true } }) : [],
      codes.length ? db.contact.findMany({ where: { code: { in: codes } }, select: { code: true } }) : [], // soft-deleted rows still hold the unique code
      companyNames.length ? db.contact.findMany({ where: { deletedAt: null, type: 'COMPANY', OR: companyNames.map((n) => ({ name: { equals: n, mode: 'insensitive' as const } })) }, select: { id: true, name: true } }) : [],
    ]);
    const emailSet = new Set(existingEmails.map((e) => (e.email ?? '').toLowerCase()));
    const codeSet = new Set(existingCodes.map((c) => c.code ?? ''));
    const companyByName = new Map(companies.map((c) => [c.name.toLowerCase(), c.id]));

    const errors: ImportResult['errors'] = [];
    const skipped: ImportResult['skipped'] = [];
    const valid: { row: number; data: Record<string, unknown> }[] = [];
    const seenEmail = new Set<string>();
    const seenCode = new Set<string>();

    rows.forEach((raw, i) => {
      const row = i + 1;
      const fail = (field: string, message: string) => void errors.push({ row, field, message });
      const first = clean(raw.firstName);
      const last = clean(raw.lastName);
      const typeText = clean(raw.type)?.toUpperCase();
      if (typeText && typeText !== 'PERSON' && typeText !== 'COMPANY') return fail('type', 'Type must be PERSON or COMPANY');
      const statusText = clean(raw.status)?.toUpperCase();
      if (statusText && !['ACTIVE', 'INACTIVE', 'BLOCKED'].includes(statusText)) return fail('status', 'Status must be ACTIVE, INACTIVE or BLOCKED');
      const optText = clean(raw.marketingOptOut)?.toLowerCase();
      if (optText && !['true', 'false', 'yes', 'no', '1', '0'].includes(optText)) return fail('marketingOptOut', 'Use true/false, yes/no or 1/0');
      const termsText = clean(raw.paymentTermsDays);
      if (termsText && !/^\d{1,3}$/.test(termsText)) return fail('paymentTermsDays', 'Payment terms must be a whole number of days');
      const group = clean(raw.group);
      const groupId = group ? groups.get(group.toLowerCase()) : undefined;
      if (group && !groupId) return fail('group', `Customer group "${group}" does not exist`);
      const company = clean(raw.company);
      const companyId = company ? companyByName.get(company.toLowerCase()) : undefined;
      if (company && !companyId) return fail('company', `Company "${company}" does not exist`);

      const candidate = {
        type: typeText ?? (company || first || last ? 'PERSON' : 'COMPANY'),
        name: clean(raw.name) ?? [first, last].filter(Boolean).join(' '),
        firstName: first ?? null,
        lastName: last ?? null,
        companyId: companyId ?? null,
        jobTitle: clean(raw.jobTitle) ?? null,
        email: clean(raw.email) ?? null,
        phone: clean(raw.phone) ?? null,
        mobile: clean(raw.mobile) ?? null,
        website: clean(raw.website) ?? null,
        taxId: clean(raw.taxId) ?? null,
        code: clean(raw.code) ?? null,
        status: statusText ?? 'ACTIVE',
        customerGroupId: groupId ?? null,
        paymentTermsDays: termsText ? Number(termsText) : null,
        creditLimit: clean(raw.creditLimit) ?? null,
        currencyCode: clean(raw.currencyCode) ?? null,
        tags: (clean(raw.tags) ?? '').split(/[;|]/).map((t) => t.trim()).filter(Boolean),
        source: clean(raw.source) ?? null,
        marketingOptOut: optText ? ['true', 'yes', '1'].includes(optText) : false,
        isCustomer: true,
        isSupplier: false,
      };
      const parsed = contactCreate.safeParse(candidate);
      if (!parsed.success) {
        for (const issue of parsed.error.issues) fail(String(issue.path[0] ?? 'row'), issue.message);
        return;
      }
      const email = parsed.data.email ?? undefined;
      const code = parsed.data.code ?? undefined;
      if (email && (emailSet.has(email) || seenEmail.has(email))) return void skipped.push({ row, reason: 'DUPLICATE_EMAIL', value: email });
      if (code && (codeSet.has(code) || seenCode.has(code))) return void skipped.push({ row, reason: 'DUPLICATE_CODE', value: code });
      if (email) seenEmail.add(email);
      if (code) seenCode.add(code);
      valid.push({ row, data: Object.fromEntries(Object.entries(parsed.data).filter(([k, v]) => v !== undefined && k !== 'customFields')) });
    });

    // Currency codes are verified once per file, not per row.
    const currencies = [...new Set(valid.map((v) => v.data.currencyCode).filter((c): c is string => typeof c === 'string'))];
    if (currencies.length) {
      const known = new Set((await this.prisma.currency.findMany({ where: { code: { in: currencies } }, select: { code: true } })).map((c) => c.code));
      for (let i = valid.length - 1; i >= 0; i--) {
        const cur = valid[i]!.data.currencyCode;
        if (typeof cur === 'string' && !known.has(cur)) {
          errors.push({ row: valid[i]!.row, field: 'currencyCode', message: `Unknown currency "${cur}"` });
          valid.splice(i, 1);
        }
      }
    }
    errors.sort((a, b) => a.row - b.row);

    let created = 0;
    if (!dryRun && valid.length) {
      const res = await db.contact.createMany({ data: valid.map((v) => ({ ...v.data, customFields: {}, createdById: ctx.userId })) as never });
      created = res.count;
    }
    return { total: rows.length, valid: valid.length, created, skipped, errors, dryRun };
  }
}
