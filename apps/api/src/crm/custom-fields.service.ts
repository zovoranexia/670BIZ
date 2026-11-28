import { Injectable } from '@nestjs/common';
import type { CustomFieldEntity } from '@prisma/client';
import { badRequest, conflict, notFound } from '../common/errors.js';
import { PrismaService } from '../prisma/prisma.service.js';

type Def = { key: string; label: string; type: string; options: unknown; isRequired: boolean };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE = /^[+()\d\s.-]{5,30}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Returns an error message when `v` is not a valid value for the definition, otherwise undefined. */
function checkValue(def: Def, v: unknown): string | undefined {
  const opts = Array.isArray(def.options) ? (def.options as unknown[]).map(String) : [];
  switch (def.type) {
    case 'TEXT':
    case 'TEXTAREA':
      return typeof v === 'string' && v.length <= (def.type === 'TEXT' ? 500 : 5000) ? undefined : 'must be text';
    case 'NUMBER':
      return typeof v === 'number' && Number.isFinite(v) ? undefined : 'must be a number';
    case 'BOOLEAN':
      return typeof v === 'boolean' ? undefined : 'must be true or false';
    case 'DATE':
      return typeof v === 'string' && DATE.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) ? undefined : 'must be a date (YYYY-MM-DD)';
    case 'SELECT':
      return typeof v === 'string' && opts.includes(v) ? undefined : `must be one of: ${opts.join(', ')}`;
    case 'MULTI_SELECT':
      return Array.isArray(v) && v.every((x) => typeof x === 'string' && opts.includes(x)) ? undefined : `must be a list of: ${opts.join(', ')}`;
    case 'URL':
      try {
        const u = new URL(String(v));
        return typeof v === 'string' && (u.protocol === 'http:' || u.protocol === 'https:') ? undefined : 'must be an http(s) URL';
      } catch {
        return 'must be an http(s) URL';
      }
    case 'EMAIL':
      return typeof v === 'string' && EMAIL.test(v) && v.length <= 200 ? undefined : 'must be an email address';
    case 'PHONE':
      return typeof v === 'string' && PHONE.test(v) ? undefined : 'must be a phone number';
    default:
      return 'unsupported field type';
  }
}

const isEmpty = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);

@Injectable()
export class CustomFieldsService {
  constructor(private readonly prisma: PrismaService) {}

  list(orgId: string, entityType?: CustomFieldEntity) {
    return this.prisma.tenant(orgId).customFieldDefinition.findMany({ where: entityType ? { entityType } : {}, orderBy: [{ entityType: 'asc' }, { sortOrder: 'asc' }, { key: 'asc' }] });
  }

  async create(orgId: string, b: { entityType: CustomFieldEntity; key: string; label: string; type: string; options?: string[]; isRequired: boolean; sortOrder: number; isActive: boolean; labelTranslations?: Record<string, string> }) {
    const db = this.prisma.tenant(orgId);
    if (await db.customFieldDefinition.findFirst({ where: { entityType: b.entityType, key: b.key } })) throw conflict('CUSTOM_FIELD_EXISTS', `A ${b.entityType.toLowerCase()} field with key "${b.key}" already exists`);
    return db.customFieldDefinition.create({ data: { entityType: b.entityType, key: b.key, label: b.label, type: b.type as never, options: b.options as never, isRequired: b.isRequired, sortOrder: b.sortOrder, isActive: b.isActive, labelTranslations: b.labelTranslations as never } as never });
  }

  async update(orgId: string, id: string, b: { label?: string; options?: string[]; isRequired?: boolean; sortOrder?: number; isActive?: boolean; labelTranslations?: Record<string, string> }) {
    const db = this.prisma.tenant(orgId);
    const def = await db.customFieldDefinition.findUnique({ where: { id } });
    if (!def) throw notFound('Custom field');
    if (b.options && !['SELECT', 'MULTI_SELECT'].includes(def.type)) throw badRequest('CUSTOM_FIELD_OPTIONS', 'Only SELECT / MULTI_SELECT fields have options');
    return db.customFieldDefinition.update({ where: { id }, data: b as never });
  }

  /** Stored values are kept (they are plain JSON on each record); only the definition goes away. */
  async remove(orgId: string, id: string) {
    const db = this.prisma.tenant(orgId);
    if (!(await db.customFieldDefinition.findUnique({ where: { id } }))) throw notFound('Custom field');
    await db.customFieldDefinition.delete({ where: { id } });
  }

  /**
   * Validates a full customFields object against the ACTIVE definitions for the entity:
   * unknown keys are rejected, values are type-checked and required fields must be present.
   * Returns the cleaned object (empty values dropped) to store.
   */
  async validate(orgId: string, entityType: CustomFieldEntity, input: Record<string, unknown> | null | undefined, existing?: unknown): Promise<Record<string, unknown>> {
    const defs = await this.prisma.tenant(orgId).customFieldDefinition.findMany({ where: { entityType, isActive: true } });
    const byKey = new Map(defs.map((d) => [d.key, d]));
    const values = input ?? {};
    const errors: { path: string; message: string }[] = [];
    const out: Record<string, unknown> = {};
    const reported = new Set<string>();
    // Values already stored under a key that has no ACTIVE definition (field deleted or switched off) are kept as they are:
    // deleting a definition keeps the data, so editing the record afterwards must neither fail on them nor wipe them.
    const stored = existing && typeof existing === 'object' && !Array.isArray(existing) ? (existing as Record<string, unknown>) : {};
    const orphans = Object.entries(stored).filter(([k]) => !byKey.has(k));

    for (const [key, v] of Object.entries(values)) {
      const def = byKey.get(key);
      if (!def) {
        if (Object.hasOwn(stored, key) && JSON.stringify(stored[key]) === JSON.stringify(v)) continue; // unchanged echo of a stored value
        errors.push({ path: `customFields.${key}`, message: 'is not a defined custom field' });
        continue;
      }
      if (isEmpty(v)) continue;
      const err = checkValue(def, v);
      if (err) {
        errors.push({ path: `customFields.${key}`, message: `${def.label} ${err}` });
        reported.add(key);
      } else out[key] = v;
    }
    for (const def of defs) {
      if (def.isRequired && isEmpty(out[def.key]) && !reported.has(def.key)) errors.push({ path: `customFields.${def.key}`, message: `${def.label} is required` });
    }
    if (errors.length) throw badRequest('CUSTOM_FIELD_INVALID', 'Custom field validation failed', errors);
    for (const [k, v] of orphans) out[k] = v;
    return out;
  }
}
