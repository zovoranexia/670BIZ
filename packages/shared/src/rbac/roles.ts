import {
  ALL_PERMISSIONS,
  RESOURCES,
  type ActionOf,
  type PermissionKey,
  type ResourceName,
} from './resources';

export const SYSTEM_ROLES = [
  'SUPER_ADMIN',
  'OWNER',
  'ADMIN',
  'ACCOUNTANT',
  'SALES_CRM',
  'HR_MANAGER',
  'SUPPORT_AGENT',
  'STAFF',
  'CLIENT',
] as const;
export type SystemRole = (typeof SYSTEM_ROLES)[number];

export const ROLE_META: Record<SystemRole, { name: string; description: string; scope: 'platform' | 'organization' | 'external' }> = {
  SUPER_ADMIN: {
    name: 'Super Admin',
    description: '670Biz platform operator. Manages every tenant, licensing and hosting.',
    scope: 'platform',
  },
  OWNER: {
    name: 'Owner',
    description: 'Organization owner. Full control including deletion and module toggles.',
    scope: 'organization',
  },
  ADMIN: {
    name: 'Admin',
    description: 'Day-to-day administrator. Everything except deleting the org and editing roles.',
    scope: 'organization',
  },
  ACCOUNTANT: {
    name: 'Accountant',
    description: 'Books, invoicing, bills, payments, reports and payroll approval.',
    scope: 'organization',
  },
  SALES_CRM: {
    name: 'Sales & CRM',
    description: 'Contacts, leads, quotes, orders, campaigns and POS.',
    scope: 'organization',
  },
  HR_MANAGER: {
    name: 'HR Manager',
    description: 'Employees, attendance, leave, claims, recruitment and payroll runs.',
    scope: 'organization',
  },
  SUPPORT_AGENT: {
    name: 'Support Agent',
    description: 'Tickets, knowledge base and read-only customer billing context.',
    scope: 'organization',
  },
  STAFF: {
    name: 'Staff',
    description: 'Regular employee: own tasks, time, leave, attendance, claims and payslips.',
    scope: 'organization',
  },
  CLIENT: {
    name: 'Client',
    description: 'External customer using the client portal / client hub. Own data only.',
    scope: 'external',
  },
};

/** `'*'` = every action of the resource. Otherwise a type-checked list of actions. */
export type Grant<R extends ResourceName> = '*' | readonly ActionOf<R>[];
export type RoleGrants = { [R in ResourceName]?: Grant<R> };

const CRUD = ['read', 'create', 'update', 'delete'] as const;
const RCU = ['read', 'create', 'update'] as const;
const READ = ['read'] as const;

/* ---------------------------------------------------------------------------
 * ADMIN: everything in the organization except the grants below.
 * OWNER: everything in the organization (not the platform resource).
 * SUPER_ADMIN: literally everything.
 * ------------------------------------------------------------------------ */

const ADMIN_EXCLUDED: RoleGrants = {
  // Admin can see but not alter roles, delete the org or change which modules are on.
  platform: [],
  organization: ['read', 'update'],
  role: ['read'],
};

function everything(overrides: RoleGrants = {}): RoleGrants {
  const out: Record<string, unknown> = {};
  for (const r of Object.keys(RESOURCES) as ResourceName[]) out[r] = '*';
  return { ...(out as RoleGrants), ...overrides };
}

export const ROLE_GRANTS: Record<SystemRole, RoleGrants> = {
  SUPER_ADMIN: everything(),

  OWNER: everything({ platform: [] }),

  ADMIN: everything(ADMIN_EXCLUDED),

  ACCOUNTANT: {
    dashboard: READ,
    file: ['read', 'upload'],
    note: CRUD,
    currency: '*',
    tax_rate: '*',
    setting: READ,
    organization: READ,
    activity_log: READ,
    // accounting: full
    account: '*',
    bank_account: '*',
    journal_entry: '*',
    transaction: '*',
    transfer: '*',
    fixed_asset: '*',
    fiscal_period: '*',
    report: '*',
    // sales: billing side
    quote: ['read'],
    sales_order: ['read'],
    invoice: '*',
    recurring_invoice: '*',
    credit_note: '*',
    payment: '*',
    payment_gateway: READ,
    invoice_access_log: READ,
    // purchases: full
    supplier: '*',
    purchase_order: '*',
    bill: '*',
    // inventory: read for costing
    product: READ,
    warehouse: READ,
    stock: READ,
    // crm: read for statements
    contact: ['read', 'export'],
    customer_group: READ,
    // work: billable time
    project: READ,
    timesheet: ['read', 'approve', 'bill'],
    contract: READ,
    // hr: approvals only
    expense_claim: ['read', 'approve'],
    payroll: ['read', 'approve'],
    payslip: READ,
    employee: ['read', 'read_compensation'],
    // licensing (only effective when the LICENSING module is on)
    license_order: ['read', 'refund'],
  },

  SALES_CRM: {
    dashboard: READ,
    file: ['read', 'upload'],
    note: CRUD,
    organization: READ,
    tax_rate: READ,
    currency: READ,
    contact: '*',
    customer_group: '*',
    custom_field: READ,
    lead: '*',
    interaction: CRUD,
    campaign: '*',
    message_template: '*',
    quote: '*',
    sales_order: '*',
    invoice: ['read', 'create', 'update', 'send'],
    recurring_invoice: READ,
    credit_note: READ,
    payment: READ,
    pos: ['use', 'manage'],
    product: READ,
    stock: READ,
    warehouse: READ,
    project: READ,
    calendar_event: CRUD,
    ticket: ['read', 'create', 'reply'],
    kb_article: READ,
    // licensing / B2B sales
    quote_request: '*',
    license_order: ['read', 'create', 'update'],
    license: READ,
    hosting: READ,
    pricing_plan: READ,
  },

  HR_MANAGER: {
    dashboard: READ,
    file: ['read', 'upload'],
    note: CRUD,
    organization: READ,
    user: ['read', 'invite'],
    employee: '*',
    attendance: '*',
    leave: '*',
    expense_claim: ['read', 'create', 'approve'],
    hr_policy: '*',
    recruitment: '*',
    payroll: ['read', 'run'],
    payslip: '*',
    calendar_event: CRUD,
    task: RCU,
    project: READ,
    ticket: ['read', 'create'],
    kb_article: READ,
    vault: READ,
  },

  SUPPORT_AGENT: {
    dashboard: READ,
    file: ['read', 'upload'],
    note: CRUD,
    organization: READ,
    ticket: ['read', 'create', 'update', 'assign', 'reply'],
    canned_reply: READ,
    sla_policy: READ,
    support_department: READ,
    kb_article: ['read', 'create', 'update', 'publish'],
    // billing / order context shown beside each ticket (read-only)
    contact: ['read', 'update'],
    interaction: ['read', 'create'],
    invoice: READ,
    quote: READ,
    sales_order: READ,
    payment: READ,
    credit_note: READ,
    product: READ,
    project: READ,
    contract: READ,
    // licensing context for implementation / hosting tickets
    license: READ,
    license_order: READ,
    hosting: READ,
    release: READ,
  },

  STAFF: {
    dashboard: READ,
    file: ['read', 'upload'],
    note: CRUD,
    contact: READ,
    product: READ,
    project: READ,
    task: CRUD,
    timesheet: RCU,
    calendar_event: CRUD,
    vault: READ,
    ticket: ['read', 'create', 'reply'],
    kb_article: READ,
    attendance: ['read', 'record'],
    leave: ['read', 'request'],
    expense_claim: ['read', 'create'],
    hr_policy: READ,
    payslip: ['read_own'],
    pos: ['use'],
  },

  CLIENT: {
    portal: '*',
    client_hub: '*',
  },
};

/** Expand a role's grants into concrete permission keys. */
export function permissionsForRole(role: SystemRole): PermissionKey[] {
  const grants = ROLE_GRANTS[role] as Record<string, '*' | readonly string[] | undefined>;
  const out: PermissionKey[] = [];
  for (const p of ALL_PERMISSIONS) {
    const g = grants[p.resource];
    if (g === '*' || (g && g.includes(p.action))) out.push(p.key);
  }
  return out;
}

export const ROLE_PERMISSIONS: Record<SystemRole, ReadonlySet<PermissionKey>> = Object.fromEntries(
  SYSTEM_ROLES.map((r) => [r, new Set(permissionsForRole(r))]),
) as unknown as Record<SystemRole, ReadonlySet<PermissionKey>>;

export function roleHasPermission(role: SystemRole, key: PermissionKey): boolean {
  return ROLE_PERMISSIONS[role].has(key);
}
