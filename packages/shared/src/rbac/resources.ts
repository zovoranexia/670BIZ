/**
 * 670Biz RBAC catalogue.
 *
 * Permission key format: `<resource>:<action>` (e.g. `invoice:send`).
 * Every resource belongs to an app module. Organizations can switch modules
 * on/off in Settings; a disabled module blocks ALL of its permissions
 * regardless of role (enforced by the API ModuleGuard and hidden in the UI).
 *
 * This file is the single source of truth: the DB seed, the NestJS
 * `@RequirePermission()` decorator, the web `<Can />` component and
 * docs/RBAC.md are all derived from it.
 */

/** `CORE` is always on. All others are toggleable per organization. */
export const APP_MODULES = [
  'CORE',
  'ACCOUNTING',
  'SALES',
  'POS',
  'INVENTORY',
  'PURCHASES',
  'CRM',
  'MARKETING',
  'WORK',
  'SUPPORT',
  'KNOWLEDGE_BASE',
  'HRM',
  'PAYROLL',
  'LICENSING',
  'CLIENT_PORTAL',
] as const;
export type AppModuleKey = (typeof APP_MODULES)[number];
export const TOGGLEABLE_MODULES = APP_MODULES.filter((m) => m !== 'CORE');

interface ResourceDef {
  module: AppModuleKey;
  description: string;
  actions: readonly string[];
}

const def = <const A extends readonly string[]>(
  module: AppModuleKey,
  description: string,
  actions: A,
): { module: AppModuleKey; description: string; actions: A } => ({ module, description, actions });

export const RESOURCES = {
  // ---------------------------------------------------------------- CORE
  platform: def('CORE', 'Platform-wide tenant administration (SUPER_ADMIN only)', [
    'manage_tenants',
    'impersonate',
    'manage_billing',
  ]),
  organization: def('CORE', 'Organization profile, branding and module toggles', [
    'read',
    'update',
    'delete',
    'manage_modules',
  ]),
  user: def('CORE', 'Organization members', ['read', 'create', 'update', 'delete', 'invite']),
  role: def('CORE', 'Roles and permission assignments', ['read', 'manage']),
  api_key: def('CORE', 'REST API v2 keys', ['read', 'manage']),
  webhook: def('CORE', 'Outgoing webhook endpoints and deliveries', ['read', 'manage']),
  setting: def('CORE', 'Organization settings (numbering, taxes, templates)', ['read', 'update']),
  dashboard: def('CORE', 'Executive dashboard', ['read']),
  file: def('CORE', 'File storage', ['read', 'upload', 'delete']),
  note: def('CORE', 'Internal notes on any record', ['read', 'create', 'update', 'delete']),
  activity_log: def('CORE', 'Audit trail of user actions', ['read']),
  email_log: def('CORE', 'Outbound email delivery log', ['read']),
  job_log: def('CORE', 'CRON / BullMQ worker log', ['read']),
  system_health: def('CORE', 'System health monitor', ['read']),
  currency: def('CORE', 'Currencies and exchange rates', ['read', 'manage']),
  tax_rate: def('CORE', 'Tax rates', ['read', 'manage']),

  // ---------------------------------------------------------- ACCOUNTING
  account: def('ACCOUNTING', 'Chart of accounts', ['read', 'create', 'update', 'delete']),
  bank_account: def('ACCOUNTING', 'Bank, cash and wallet accounts', [
    'read',
    'create',
    'update',
    'delete',
  ]),
  journal_entry: def('ACCOUNTING', 'Double-entry journal (append-only; corrections by reversal)', [
    'read',
    'create',
    'reverse',
  ]),
  transaction: def('ACCOUNTING', 'Income and expense transactions', [
    'read',
    'create',
    'update',
    'delete',
  ]),
  transfer: def('ACCOUNTING', 'Inter-account transfers', ['read', 'create']),
  fixed_asset: def('ACCOUNTING', 'Fixed assets and depreciation', [
    'read',
    'create',
    'update',
    'delete',
  ]),
  fiscal_period: def('ACCOUNTING', 'Fiscal periods and period close', ['read', 'close']),
  report: def('ACCOUNTING', 'P&L, balance sheet, cash flow, trial balance, ledgers', [
    'read',
    'export',
  ]),

  // --------------------------------------------------------------- SALES
  quote: def('SALES', 'Quotes and proposals', [
    'read',
    'create',
    'update',
    'delete',
    'send',
    'convert',
  ]),
  sales_order: def('SALES', 'Sales orders', ['read', 'create', 'update', 'delete', 'convert']),
  invoice: def('SALES', 'Invoices', ['read', 'create', 'update', 'delete', 'send', 'void']),
  recurring_invoice: def('SALES', 'Recurring invoices and subscriptions', [
    'read',
    'create',
    'update',
    'delete',
  ]),
  credit_note: def('SALES', 'Credit notes', ['read', 'create', 'update', 'delete', 'apply']),
  payment: def('SALES', 'Customer payments and refunds', ['read', 'create', 'refund', 'void']),
  payment_gateway: def('SALES', 'Payment gateway configuration', ['read', 'manage']),
  invoice_access_log: def('SALES', 'Public pay-link view/download log', ['read']),

  // ----------------------------------------------------------------- POS
  pos: def('POS', 'Point of sale', ['use', 'refund', 'manage']),

  // ----------------------------------------------------------- INVENTORY
  product: def('INVENTORY', 'Products and services catalogue', [
    'read',
    'create',
    'update',
    'delete',
  ]),
  warehouse: def('INVENTORY', 'Warehouses', ['read', 'manage']),
  stock: def('INVENTORY', 'Stock levels and adjustments', ['read', 'adjust']),

  // ----------------------------------------------------------- PURCHASES
  supplier: def('PURCHASES', 'Suppliers / vendors', ['read', 'create', 'update', 'delete']),
  purchase_order: def('PURCHASES', 'Purchase orders', [
    'read',
    'create',
    'update',
    'delete',
    'approve',
    'receive',
  ]),
  bill: def('PURCHASES', 'Vendor bills', ['read', 'create', 'update', 'delete', 'pay']),

  // ----------------------------------------------------------------- CRM
  contact: def('CRM', 'Customers, companies and people (360° profile)', [
    'read',
    'create',
    'update',
    'delete',
    'export',
  ]),
  customer_group: def('CRM', 'Customer groups', ['read', 'manage']),
  custom_field: def('CRM', 'Custom field definitions', ['read', 'manage']),
  lead: def('CRM', 'Leads pipeline', ['read', 'create', 'update', 'delete', 'convert']),
  interaction: def('CRM', 'Interaction timeline entries', ['read', 'create', 'update', 'delete']),

  // ----------------------------------------------------------- MARKETING
  campaign: def('MARKETING', 'Email/SMS campaigns and sequences', [
    'read',
    'create',
    'update',
    'delete',
    'send',
  ]),
  message_template: def('MARKETING', 'Email/SMS templates', ['read', 'manage']),

  // ---------------------------------------------------------------- WORK
  project: def('WORK', 'Projects and milestones', ['read', 'create', 'update', 'delete']),
  task: def('WORK', 'Tasks (list and Kanban)', ['read', 'create', 'update', 'delete']),
  timesheet: def('WORK', 'Time tracking', ['read', 'create', 'update', 'approve', 'bill']),
  contract: def('WORK', 'Contracts', ['read', 'create', 'update', 'delete']),
  calendar_event: def('WORK', 'Calendar', ['read', 'create', 'update', 'delete']),
  vault: def('WORK', 'Encrypted team vault', ['read', 'manage']),

  // ------------------------------------------------------------- SUPPORT
  ticket: def('SUPPORT', 'Support tickets', [
    'read',
    'create',
    'update',
    'delete',
    'assign',
    'reply',
  ]),
  canned_reply: def('SUPPORT', 'Canned replies', ['read', 'manage']),
  sla_policy: def('SUPPORT', 'SLA policies', ['read', 'manage']),
  support_department: def('SUPPORT', 'Support departments', ['read', 'manage']),

  // ------------------------------------------------------ KNOWLEDGE BASE
  kb_article: def('KNOWLEDGE_BASE', 'Knowledge base', [
    'read',
    'create',
    'update',
    'delete',
    'publish',
  ]),

  // ----------------------------------------------------------------- HRM
  employee: def('HRM', 'Employee directory', [
    'read',
    'create',
    'update',
    'delete',
    'read_compensation',
  ]),
  attendance: def('HRM', 'Attendance', ['read', 'record', 'manage']),
  leave: def('HRM', 'Leave management', ['read', 'request', 'approve', 'manage_types']),
  expense_claim: def('HRM', 'Employee expense claims', ['read', 'create', 'approve']),
  hr_policy: def('HRM', 'Company policies', ['read', 'manage']),
  recruitment: def('HRM', 'Recruitment pipeline', ['read', 'manage']),

  // ------------------------------------------------------------- PAYROLL
  payroll: def('PAYROLL', 'Payroll runs', ['read', 'run', 'approve']),
  payslip: def('PAYROLL', 'Payslips', ['read', 'read_own']),

  // ----------------------------------------------------------- LICENSING
  pricing_plan: def('LICENSING', 'Commercial pricing plans and add-ons', ['read', 'manage']),
  license_order: def('LICENSING', 'License and hosting orders', [
    'read',
    'create',
    'update',
    'refund',
  ]),
  license: def('LICENSING', 'Issued license keys and domain bindings', [
    'read',
    'create',
    'update',
    'revoke',
  ]),
  release: def('LICENSING', 'Release archives', ['read', 'manage', 'download']),
  hosting: def('LICENSING', 'Managed hosting subscriptions and servers', ['read', 'manage']),
  quote_request: def('LICENSING', 'B2B estimator / quote requests', ['read', 'manage']),

  // ------------------------------------------------------ CLIENT PORTAL
  portal: def('CLIENT_PORTAL', 'White-label client portal (/portal/[org]), own data only', [
    'access',
    'view_invoices',
    'pay_invoices',
    'view_orders',
    'view_projects',
    'view_downloads',
    'read_tickets',
    'create_tickets',
  ]),
  client_hub: def('LICENSING', 'Customer license hub (/client-hub), own data only', [
    'access',
    'view_licenses',
    'manage_domains',
    'download_releases',
    'view_hosting',
    'view_invoices',
    'pay_invoices',
    'read_tickets',
    'create_tickets',
  ]),
} as const satisfies Record<string, ResourceDef>;

export type ResourceName = keyof typeof RESOURCES;
export type ActionOf<R extends ResourceName> = (typeof RESOURCES)[R]['actions'][number];

export type PermissionKey = {
  [R in ResourceName]: `${R}:${ActionOf<R>}`;
}[ResourceName];

export interface PermissionDef {
  key: PermissionKey;
  resource: ResourceName;
  action: string;
  module: AppModuleKey;
  description: string;
}

/** Flat list of every permission (stable order: resource declaration order, then action order). */
export const ALL_PERMISSIONS: readonly PermissionDef[] = (
  Object.keys(RESOURCES) as ResourceName[]
).flatMap((resource) => {
  const r = RESOURCES[resource];
  return r.actions.map((action) => ({
    key: `${resource}:${action}` as PermissionKey,
    resource,
    action,
    module: r.module,
    description: `${r.description} — ${action.replace(/_/g, ' ')}`,
  }));
});

/** Convenience map: PERMISSIONS.invoice_send style is avoided on purpose; use keys directly. */
export const PERMISSION_KEYS: readonly PermissionKey[] = ALL_PERMISSIONS.map((p) => p.key);

export function isPermissionKey(value: string): value is PermissionKey {
  return (PERMISSION_KEYS as readonly string[]).includes(value);
}

export function moduleOfPermission(key: PermissionKey): AppModuleKey {
  return RESOURCES[key.split(':')[0] as ResourceName].module;
}
