import {
  BadgeDollarSign, BarChart3, BookOpen, Boxes, Briefcase, Building2, CalendarDays, CircleDollarSign, ClipboardList, Cloud, CreditCard,
  FileSignature, FileText, FolderKanban, Gauge, GraduationCap, HandCoins, Headset, History, KeyRound, Landmark, LayoutDashboard, LifeBuoy,
  Mail, MailPlus, Megaphone, MonitorCog, Package, PackageSearch, Percent, PiggyBank, Plane, Receipt, Repeat, ScrollText, Server, Settings2,
  ShieldCheck, ShoppingCart, Store, Tags, Timer, Truck, UserCog, UserPlus, UserRound, Users, Vault, Warehouse, Webhook, Wallet, Workflow,
  type LucideIcon,
} from 'lucide-react';
import type { PermissionKey } from '@670biz/shared';

/**
 * Single source of truth for backoffice navigation. Each item lists the permission that
 * gates it; the module that permission belongs to must also be enabled for the organization
 * (checked with `moduleOfPermission`). Pages live under /app/<href>; module owners create the
 * page files, the sidebar and command palette pick them up automatically.
 *
 * Labels: bo.common.nav.items.<key>; group titles: bo.common.nav.groups.<group>.
 */
export interface NavItem {
  key: string;
  href: string;
  permission: PermissionKey;
  icon: LucideIcon;
  /** Extra keywords for the command palette (not translated; matched case-insensitively). */
  keywords?: string[];
}
export interface NavGroup {
  group: string;
  items: NavItem[];
}

export const NAV: NavGroup[] = [
  { group: 'overview', items: [{ key: 'dashboard', href: '/app', permission: 'dashboard:read', icon: LayoutDashboard }] },
  {
    group: 'sales',
    items: [
      { key: 'invoices', href: '/app/sales/invoices', permission: 'invoice:read', icon: Receipt, keywords: ['bill', 'faktur', 'fatura'] },
      { key: 'quotes', href: '/app/sales/quotes', permission: 'quote:read', icon: FileText, keywords: ['proposal', 'estimate'] },
      { key: 'creditNotes', href: '/app/sales/credit-notes', permission: 'credit_note:read', icon: ScrollText },
      { key: 'recurring', href: '/app/sales/recurring', permission: 'recurring_invoice:read', icon: Repeat, keywords: ['subscription'] },
      { key: 'payments', href: '/app/sales/payments', permission: 'payment:read', icon: Wallet },
      { key: 'pos', href: '/app/pos', permission: 'pos:use', icon: Store, keywords: ['checkout', 'register', 'till'] },
    ],
  },
  {
    group: 'crm',
    items: [
      { key: 'contacts', href: '/app/crm/contacts', permission: 'contact:read', icon: Users, keywords: ['customers', 'clients', 'companies'] },
      { key: 'leads', href: '/app/crm/leads', permission: 'lead:read', icon: UserPlus, keywords: ['pipeline', 'prospects'] },
      { key: 'campaigns', href: '/app/crm/campaigns', permission: 'campaign:read', icon: Megaphone, keywords: ['email', 'sms', 'marketing'] },
      { key: 'templates', href: '/app/crm/templates', permission: 'message_template:read', icon: MailPlus },
      { key: 'groups', href: '/app/crm/groups', permission: 'customer_group:read', icon: Tags },
    ],
  },
  {
    group: 'inventory',
    items: [
      { key: 'products', href: '/app/inventory/products', permission: 'product:read', icon: Package, keywords: ['services', 'catalog', 'items'] },
      { key: 'stock', href: '/app/inventory/stock', permission: 'stock:read', icon: PackageSearch, keywords: ['movements', 'adjustments'] },
      { key: 'warehouses', href: '/app/inventory/warehouses', permission: 'warehouse:read', icon: Warehouse },
    ],
  },
  {
    group: 'purchases',
    items: [
      { key: 'suppliers', href: '/app/purchases/suppliers', permission: 'supplier:read', icon: Truck, keywords: ['vendors'] },
      { key: 'purchaseOrders', href: '/app/purchases/orders', permission: 'purchase_order:read', icon: ShoppingCart, keywords: ['po'] },
      { key: 'bills', href: '/app/purchases/bills', permission: 'bill:read', icon: HandCoins, keywords: ['payables'] },
    ],
  },
  {
    group: 'accounting',
    items: [
      { key: 'accounts', href: '/app/accounting/accounts', permission: 'account:read', icon: BookOpen, keywords: ['chart', 'coa', 'ledger'] },
      { key: 'journal', href: '/app/accounting/journal', permission: 'journal_entry:read', icon: ClipboardList },
      { key: 'bankAccounts', href: '/app/accounting/bank-accounts', permission: 'bank_account:read', icon: Landmark, keywords: ['cash'] },
      { key: 'transactions', href: '/app/accounting/transactions', permission: 'transaction:read', icon: CircleDollarSign, keywords: ['income', 'expense'] },
      { key: 'transfers', href: '/app/accounting/transfers', permission: 'transfer:read', icon: PiggyBank },
      { key: 'fixedAssets', href: '/app/accounting/fixed-assets', permission: 'fixed_asset:read', icon: Building2, keywords: ['depreciation'] },
      { key: 'reports', href: '/app/accounting/reports', permission: 'report:read', icon: BarChart3, keywords: ['profit', 'loss', 'balance sheet', 'trial balance', 'cash flow'] },
    ],
  },
  {
    group: 'work',
    items: [
      { key: 'projects', href: '/app/work/projects', permission: 'project:read', icon: FolderKanban },
      { key: 'tasks', href: '/app/work/tasks', permission: 'task:read', icon: Workflow, keywords: ['kanban'] },
      { key: 'timesheets', href: '/app/work/timesheets', permission: 'timesheet:read', icon: Timer, keywords: ['time tracking'] },
      { key: 'calendar', href: '/app/work/calendar', permission: 'calendar_event:read', icon: CalendarDays },
      { key: 'contracts', href: '/app/work/contracts', permission: 'contract:read', icon: FileSignature },
      { key: 'vault', href: '/app/work/vault', permission: 'vault:read', icon: Vault, keywords: ['passwords', 'secrets'] },
    ],
  },
  {
    group: 'support',
    items: [
      { key: 'tickets', href: '/app/support/tickets', permission: 'ticket:read', icon: Headset, keywords: ['helpdesk'] },
      { key: 'knowledgeBase', href: '/app/support/kb', permission: 'kb_article:read', icon: LifeBuoy, keywords: ['articles', 'help'] },
      { key: 'cannedReplies', href: '/app/support/canned-replies', permission: 'canned_reply:read', icon: Mail },
      { key: 'slaPolicies', href: '/app/support/sla', permission: 'sla_policy:read', icon: Gauge },
      { key: 'supportDepartments', href: '/app/support/departments', permission: 'support_department:read', icon: Building2 },
    ],
  },
  {
    group: 'hr',
    items: [
      { key: 'employees', href: '/app/hr/employees', permission: 'employee:read', icon: UserCog, keywords: ['staff', 'people'] },
      { key: 'myHr', href: '/app/hr/me', permission: 'attendance:read', icon: UserRound, keywords: ['my payslips', 'clock in', 'my leave', 'self service'] },
      { key: 'attendance', href: '/app/hr/attendance', permission: 'attendance:read', icon: History },
      { key: 'leave', href: '/app/hr/leave', permission: 'leave:read', icon: Plane, keywords: ['vacation', 'time off'] },
      { key: 'expenseClaims', href: '/app/hr/expense-claims', permission: 'expense_claim:read', icon: CreditCard, keywords: ['reimbursement'] },
      { key: 'payroll', href: '/app/hr/payroll', permission: 'payroll:read', icon: BadgeDollarSign, keywords: ['payslips', 'salary'] },
      { key: 'policies', href: '/app/hr/policies', permission: 'hr_policy:read', icon: ShieldCheck },
      { key: 'recruitment', href: '/app/hr/recruitment', permission: 'recruitment:read', icon: GraduationCap, keywords: ['hiring', 'jobs', 'candidates'] },
    ],
  },
  {
    group: 'platform',
    items: [
      { key: 'quoteRequests', href: '/app/platform/quote-requests', permission: 'quote_request:read', icon: Briefcase },
      { key: 'orders', href: '/app/platform/orders', permission: 'license_order:read', icon: ShoppingCart },
      { key: 'licenses', href: '/app/platform/licenses', permission: 'license:read', icon: KeyRound },
      { key: 'releases', href: '/app/platform/releases', permission: 'release:read', icon: Cloud },
      { key: 'hosting', href: '/app/platform/hosting', permission: 'hosting:read', icon: Server },
      { key: 'pricing', href: '/app/platform/pricing', permission: 'pricing_plan:read', icon: Percent },
    ],
  },
  {
    group: 'settings',
    items: [
      { key: 'organization', href: '/app/settings/organization', permission: 'organization:read', icon: Building2 },
      { key: 'members', href: '/app/settings/members', permission: 'user:read', icon: Users, keywords: ['team', 'users', 'invite'] },
      { key: 'roles', href: '/app/settings/roles', permission: 'role:read', icon: ShieldCheck, keywords: ['permissions', 'rbac'] },
      { key: 'modules', href: '/app/settings/modules', permission: 'organization:manage_modules', icon: Settings2 },
      { key: 'apiKeys', href: '/app/settings/api-keys', permission: 'api_key:read', icon: KeyRound },
      { key: 'webhooks', href: '/app/settings/webhooks', permission: 'webhook:read', icon: Webhook },
      { key: 'gateways', href: '/app/settings/gateways', permission: 'payment_gateway:read', icon: CreditCard, keywords: ['stripe', 'paypal', 'qr'] },
      { key: 'taxes', href: '/app/settings/taxes', permission: 'tax_rate:read', icon: Percent, keywords: ['currency', 'vat'] },
      { key: 'activityLog', href: '/app/logs/activity', permission: 'activity_log:read', icon: History, keywords: ['audit'] },
      { key: 'emailLog', href: '/app/logs/emails', permission: 'email_log:read', icon: Mail },
      { key: 'jobLog', href: '/app/logs/jobs', permission: 'job_log:read', icon: MonitorCog, keywords: ['cron', 'worker', 'queue'] },
      { key: 'systemHealth', href: '/app/logs/health', permission: 'system_health:read', icon: Gauge },
    ],
  },
];

export const ALL_NAV_ITEMS: NavItem[] = NAV.flatMap((g) => g.items);
