import { PrismaClient, type AccountSubtype, type AccountType, type SystemAccountKey } from '@prisma/client';
import {
  ALL_PERMISSIONS,
  ROLE_META,
  SYSTEM_ROLES,
  TOGGLEABLE_MODULES,
  permissionsForRole,
  type SystemRole,
} from '@670biz/shared';

// --------------------------------------------------------------------------- currencies

export const CURRENCIES = [
  { code: 'USD', name: 'US Dollar', symbol: '$', decimals: 2 },
  { code: 'EUR', name: 'Euro', symbol: '€', decimals: 2 },
  { code: 'IDR', name: 'Indonesian Rupiah', symbol: 'Rp', decimals: 0 },
  { code: 'AUD', name: 'Australian Dollar', symbol: 'A$', decimals: 2 },
  { code: 'SGD', name: 'Singapore Dollar', symbol: 'S$', decimals: 2 },
  { code: 'GBP', name: 'Pound Sterling', symbol: '£', decimals: 2 },
  { code: 'PHP', name: 'Philippine Peso', symbol: '₱', decimals: 2 },
  { code: 'THB', name: 'Thai Baht', symbol: '฿', decimals: 2 },
];

export async function seedCurrencies(db: PrismaClient) {
  for (const c of CURRENCIES) {
    await db.currency.upsert({ where: { code: c.code }, update: c, create: c });
  }
}

// --------------------------------------------------------------------------- permissions + roles

/** Syncs Permission rows and system Role -> Permission links with packages/shared. */
export async function seedRbac(db: PrismaClient) {
  for (const p of ALL_PERMISSIONS) {
    await db.permission.upsert({
      where: { key: p.key },
      update: { resource: p.resource, action: p.action, module: p.module, description: p.description },
      create: { key: p.key, resource: p.resource, action: p.action, module: p.module, description: p.description },
    });
  }
  const permissions = await db.permission.findMany({ select: { id: true, key: true } });
  const idByKey = new Map(permissions.map((p) => [p.key, p.id]));

  const roleIds = new Map<SystemRole, string>();
  for (const key of SYSTEM_ROLES) {
    const meta = ROLE_META[key];
    let role = await db.role.findFirst({ where: { organizationId: null, key } });
    role = role
      ? await db.role.update({ where: { id: role.id }, data: { name: meta.name, description: meta.description } })
      : await db.role.create({
          data: { key, name: meta.name, description: meta.description, isSystem: true, organizationId: null },
        });
    roleIds.set(key, role.id);

    const wanted = permissionsForRole(key).map((k) => idByKey.get(k)!);
    // One transaction: re-seeding a live system (update.sh) must never expose a window where the role has no
    // permissions (the API caches that for 30 s and would answer 403 to every member of the role).
    await db.$transaction([
      db.rolePermission.deleteMany({ where: { roleId: role.id } }),
      db.rolePermission.createMany({
        data: wanted.map((permissionId) => ({ roleId: role!.id, permissionId })),
        skipDuplicates: true,
      }),
    ]);
  }
  return roleIds;
}

// --------------------------------------------------------------------------- chart of accounts

interface CoaRow {
  code: string;
  name: string;
  type: AccountType;
  subtype?: AccountSubtype;
  systemKey?: SystemAccountKey;
  parent?: string;
  header?: boolean;
}

export const CHART_OF_ACCOUNTS: CoaRow[] = [
  // Assets
  { code: '1000', name: 'Assets', type: 'ASSET', header: true },
  { code: '1010', name: 'Cash on Hand', type: 'ASSET', subtype: 'CASH', parent: '1000' },
  { code: '1020', name: 'Bank - Operating Account', type: 'ASSET', subtype: 'BANK', parent: '1000' },
  { code: '1030', name: 'E-Wallet / Mobile Money', type: 'ASSET', subtype: 'BANK', parent: '1000' },
  { code: '1100', name: 'Accounts Receivable', type: 'ASSET', subtype: 'ACCOUNTS_RECEIVABLE', systemKey: 'ACCOUNTS_RECEIVABLE', parent: '1000' },
  { code: '1200', name: 'Inventory', type: 'ASSET', subtype: 'INVENTORY', systemKey: 'INVENTORY', parent: '1000' },
  { code: '1300', name: 'Prepaid Expenses', type: 'ASSET', subtype: 'CURRENT_ASSET', parent: '1000' },
  { code: '1350', name: 'Tax Receivable (Input Tax)', type: 'ASSET', subtype: 'CURRENT_ASSET', systemKey: 'TAX_RECEIVABLE', parent: '1000' },
  { code: '1500', name: 'Equipment', type: 'ASSET', subtype: 'FIXED_ASSET', parent: '1000' },
  { code: '1510', name: 'Furniture & Fixtures', type: 'ASSET', subtype: 'FIXED_ASSET', parent: '1000' },
  { code: '1520', name: 'Vehicles', type: 'ASSET', subtype: 'FIXED_ASSET', parent: '1000' },
  { code: '1590', name: 'Accumulated Depreciation', type: 'ASSET', subtype: 'ACCUMULATED_DEPRECIATION', systemKey: 'ACCUMULATED_DEPRECIATION', parent: '1000' },
  // Liabilities
  { code: '2000', name: 'Liabilities', type: 'LIABILITY', header: true },
  { code: '2010', name: 'Accounts Payable', type: 'LIABILITY', subtype: 'ACCOUNTS_PAYABLE', systemKey: 'ACCOUNTS_PAYABLE', parent: '2000' },
  { code: '2100', name: 'Tax Payable (Output Tax)', type: 'LIABILITY', subtype: 'TAX_PAYABLE', systemKey: 'TAX_PAYABLE', parent: '2000' },
  { code: '2200', name: 'Payroll Payable', type: 'LIABILITY', subtype: 'PAYROLL_LIABILITY', systemKey: 'PAYROLL_PAYABLE', parent: '2000' },
  { code: '2210', name: 'Employee Claims Payable', type: 'LIABILITY', subtype: 'CURRENT_LIABILITY', systemKey: 'EXPENSE_CLAIMS_PAYABLE', parent: '2000' },
  { code: '2300', name: 'Customer Deposits', type: 'LIABILITY', subtype: 'CURRENT_LIABILITY', systemKey: 'CUSTOMER_DEPOSITS', parent: '2000' },
  { code: '2500', name: 'Loans Payable', type: 'LIABILITY', subtype: 'LONG_TERM_LIABILITY', parent: '2000' },
  // Equity
  { code: '3000', name: 'Equity', type: 'EQUITY', header: true },
  { code: '3010', name: "Owner's Capital", type: 'EQUITY', subtype: 'OWNER_EQUITY', parent: '3000' },
  { code: '3020', name: 'Retained Earnings', type: 'EQUITY', subtype: 'RETAINED_EARNINGS', systemKey: 'RETAINED_EARNINGS', parent: '3000' },
  { code: '3030', name: 'Opening Balance Equity', type: 'EQUITY', subtype: 'OWNER_EQUITY', systemKey: 'OPENING_BALANCE_EQUITY', parent: '3000' },
  { code: '3040', name: "Owner's Drawings", type: 'EQUITY', subtype: 'OWNER_EQUITY', parent: '3000' },
  // Revenue
  { code: '4000', name: 'Revenue', type: 'REVENUE', header: true },
  { code: '4010', name: 'Product Sales', type: 'REVENUE', subtype: 'SALES', systemKey: 'SALES_REVENUE', parent: '4000' },
  { code: '4020', name: 'Service Revenue', type: 'REVENUE', subtype: 'SALES', parent: '4000' },
  { code: '4030', name: 'Sales Discounts', type: 'REVENUE', subtype: 'SALES', systemKey: 'SALES_DISCOUNTS', parent: '4000' },
  { code: '4090', name: 'Other Income', type: 'REVENUE', subtype: 'OTHER_INCOME', systemKey: 'UNCATEGORIZED_INCOME', parent: '4000' },
  { code: '4095', name: 'Foreign Exchange Gain / Loss', type: 'REVENUE', subtype: 'OTHER_INCOME', systemKey: 'FX_GAIN_LOSS', parent: '4000' },
  // COGS
  { code: '5000', name: 'Cost of Goods Sold', type: 'EXPENSE', subtype: 'COST_OF_GOODS_SOLD', systemKey: 'COGS' },
  // Operating expenses
  { code: '6000', name: 'Operating Expenses', type: 'EXPENSE', header: true },
  { code: '6010', name: 'Salaries & Wages', type: 'EXPENSE', subtype: 'PAYROLL_EXPENSE', systemKey: 'PAYROLL_EXPENSE', parent: '6000' },
  { code: '6020', name: 'Employer Social Contributions', type: 'EXPENSE', subtype: 'PAYROLL_EXPENSE', parent: '6000' },
  { code: '6100', name: 'Rent', type: 'EXPENSE', subtype: 'OPERATING_EXPENSE', parent: '6000' },
  { code: '6110', name: 'Utilities', type: 'EXPENSE', subtype: 'OPERATING_EXPENSE', parent: '6000' },
  { code: '6120', name: 'Office Supplies', type: 'EXPENSE', subtype: 'OPERATING_EXPENSE', parent: '6000' },
  { code: '6130', name: 'Software & Subscriptions', type: 'EXPENSE', subtype: 'OPERATING_EXPENSE', parent: '6000' },
  { code: '6140', name: 'Marketing & Advertising', type: 'EXPENSE', subtype: 'OPERATING_EXPENSE', parent: '6000' },
  { code: '6150', name: 'Travel & Transport', type: 'EXPENSE', subtype: 'OPERATING_EXPENSE', parent: '6000' },
  { code: '6160', name: 'Professional Fees', type: 'EXPENSE', subtype: 'OPERATING_EXPENSE', parent: '6000' },
  { code: '6170', name: 'Bank Charges', type: 'EXPENSE', subtype: 'OPERATING_EXPENSE', parent: '6000' },
  { code: '6180', name: 'Insurance', type: 'EXPENSE', subtype: 'OPERATING_EXPENSE', parent: '6000' },
  { code: '6190', name: 'Repairs & Maintenance', type: 'EXPENSE', subtype: 'OPERATING_EXPENSE', parent: '6000' },
  { code: '6200', name: 'Depreciation Expense', type: 'EXPENSE', subtype: 'DEPRECIATION_EXPENSE', systemKey: 'DEPRECIATION_EXPENSE', parent: '6000' },
  { code: '6900', name: 'Uncategorized Expense', type: 'EXPENSE', subtype: 'OTHER_EXPENSE', systemKey: 'UNCATEGORIZED_EXPENSE', parent: '6000' },
  { code: '6910', name: 'Rounding Differences', type: 'EXPENSE', subtype: 'OTHER_EXPENSE', systemKey: 'ROUNDING', parent: '6000' },
];

export async function seedChartOfAccounts(db: PrismaClient, organizationId: string) {
  const ids = new Map<string, string>();
  // Parents first (rows are ordered header-before-children).
  for (const row of CHART_OF_ACCOUNTS) {
    const data = {
      name: row.name,
      type: row.type,
      subtype: row.subtype,
      systemKey: row.systemKey,
      isPostable: !row.header,
      isSystem: !!row.systemKey,
      parentId: row.parent ? ids.get(row.parent) : undefined,
    };
    const acc = await db.account.upsert({
      where: { organizationId_code: { organizationId, code: row.code } },
      update: data,
      create: { organizationId, code: row.code, ...data },
    });
    ids.set(row.code, acc.id);
  }
  return ids;
}

// --------------------------------------------------------------------------- org bootstrap

export const SEQUENCES: { key: string; prefix: string; padding?: number; reset?: 'NEVER' | 'YEARLY' }[] = [
  { key: 'INVOICE', prefix: 'INV-' },
  { key: 'QUOTE', prefix: 'QUO-' },
  { key: 'SALES_ORDER', prefix: 'SO-' },
  { key: 'CREDIT_NOTE', prefix: 'CN-' },
  { key: 'PAYMENT', prefix: 'PAY-' },
  { key: 'BILL', prefix: 'BILL-' },
  { key: 'PURCHASE_ORDER', prefix: 'PO-' },
  { key: 'JOURNAL', prefix: 'JE-', padding: 6 },
  { key: 'TRANSACTION', prefix: 'TXN-' },
  { key: 'TRANSFER', prefix: 'TRF-' },
  { key: 'TICKET', prefix: 'TCK-' },
  { key: 'CONTRACT', prefix: 'CTR-' },
  { key: 'EMPLOYEE', prefix: 'EMP-', padding: 4 },
  { key: 'EXPENSE_CLAIM', prefix: 'EXP-' },
  { key: 'PAYROLL_RUN', prefix: 'PR-', padding: 4 },
  { key: 'PAYSLIP', prefix: 'PS-', padding: 6 },
  { key: 'FIXED_ASSET', prefix: 'FA-', padding: 4 },
  { key: 'QUOTE_REQUEST', prefix: 'QR-' },
  { key: 'LICENSE_ORDER', prefix: 'ORD-' },
  { key: 'HOSTING', prefix: 'HST-' },
];

export async function seedOrgDefaults(db: PrismaClient, organizationId: string, opts: { modules: 'all' | 'no-licensing' }) {
  for (const module of TOGGLEABLE_MODULES) {
    const enabled = opts.modules === 'all' || module !== 'LICENSING';
    await db.organizationModule.upsert({
      where: { organizationId_module: { organizationId, module } },
      update: {},
      create: { organizationId, module, enabled },
    });
  }
  for (const s of SEQUENCES) {
    await db.numberSequence.upsert({
      where: { organizationId_key: { organizationId, key: s.key } },
      update: {},
      create: { organizationId, key: s.key, prefix: s.prefix, padding: s.padding ?? 5, resetPeriod: s.reset ?? 'NEVER' },
    });
  }
  await seedChartOfAccounts(db, organizationId);

  // Taxes: a zero rate default plus an obviously-labelled sample. Configure real rates in Settings.
  const taxPayable = await db.account.findFirstOrThrow({ where: { organizationId, systemKey: 'TAX_PAYABLE' } });
  await db.taxRate.upsert({
    where: { organizationId_name: { organizationId, name: 'No Tax (0%)' } },
    update: {},
    create: { organizationId, name: 'No Tax (0%)', ratePercent: 0, isDefault: true, accountId: taxPayable.id },
  });
  await db.taxRate.upsert({
    where: { organizationId_name: { organizationId, name: 'Sample Tax (10%)' } },
    update: {},
    create: { organizationId, name: 'Sample Tax (10%)', ratePercent: 10, accountId: taxPayable.id },
  });

  // Reminder cadence
  const rules = [
    { name: '3 days before due', trigger: 'BEFORE_DUE' as const, offsetDays: 3 },
    { name: 'On due date', trigger: 'ON_DUE' as const, offsetDays: 0 },
    { name: '7 days overdue', trigger: 'AFTER_DUE' as const, offsetDays: 7, repeatEveryDays: 7, maxRepeats: 3 },
  ];
  if ((await db.paymentReminderRule.count({ where: { organizationId } })) === 0) {
    await db.paymentReminderRule.createMany({ data: rules.map((r) => ({ organizationId, ...r })) });
  }

  await seedSystemTemplates(db, organizationId);
}

const TEMPLATES = [
  { key: 'invoice.send', name: 'Invoice email', subject: 'Invoice {{invoice.number}} from {{org.name}}', body: 'Hello {{contact.name}},\n\nYour invoice {{invoice.number}} for {{invoice.total}} is ready. Pay securely or download the PDF here: {{invoice.payUrl}}\n\nDue date: {{invoice.dueDate}}\n\nThank you,\n{{org.name}}' },
  { key: 'invoice.reminder', name: 'Payment reminder', subject: 'Reminder: invoice {{invoice.number}} is {{invoice.dueStatus}}', body: 'Hello {{contact.name}},\n\nThis is a friendly reminder that invoice {{invoice.number}} ({{invoice.balanceDue}} outstanding) is {{invoice.dueStatus}}. Pay here: {{invoice.payUrl}}\n\n{{org.name}}' },
  { key: 'invoice.receipt', name: 'Payment receipt', subject: 'Payment received for {{invoice.number}}', body: 'Hello {{contact.name}},\n\nWe received your payment of {{payment.amount}}. Thank you!\n\n{{org.name}}' },
  { key: 'quote.send', name: 'Quote email', subject: 'Quote {{quote.number}} from {{org.name}}', body: 'Hello {{contact.name}},\n\nPlease review quote {{quote.number}}: {{quote.url}}\n\n{{org.name}}' },
  { key: 'ticket.reply', name: 'Ticket reply', subject: '[{{ticket.number}}] {{ticket.subject}}', body: '{{message.body}}\n\n-- {{agent.name}}, {{org.name}}' },
  { key: 'payslip.ready', name: 'Payslip ready', subject: 'Your payslip for {{period}}', body: 'Hello {{employee.name}}, your payslip for {{period}} is available in the portal.' },
  { key: 'license.issued', name: 'License issued', subject: 'Your 670Biz license key', body: 'Hello {{contact.name}},\n\nYour license key: {{license.key}}\nManage domains and download releases in the Client Hub: {{hub.url}}' },
  { key: 'auth.invite', name: 'Team invitation', subject: 'You have been invited to {{org.name}}', body: 'Hello,\n\n{{inviter.name}} invited you to join {{org.name}}. Accept: {{invite.url}}' },
  { key: 'auth.password_reset', name: 'Password reset', subject: 'Reset your password', body: 'Reset your password using this link (valid 1 hour): {{reset.url}}' },
];

async function seedSystemTemplates(db: PrismaClient, organizationId: string) {
  for (const t of TEMPLATES) {
    await db.messageTemplate.upsert({
      where: { organizationId_key_locale: { organizationId, key: t.key, locale: 'en' } },
      update: {},
      create: { organizationId, key: t.key, locale: 'en', name: t.name, subject: t.subject, body: t.body, isSystem: true },
    });
  }
}

export async function seedGateways(db: PrismaClient, organizationId: string, bankAccountId?: string) {
  const gateways = [
    { provider: 'BANK_TRANSFER' as const, displayName: 'Bank Transfer', isDefault: true, isActive: true, mode: 'LIVE' as const, settings: { instructions: 'Transfer to the bank account shown on the invoice and use the invoice number as the reference.' } },
    { provider: 'CASH' as const, displayName: 'Cash', isActive: true, mode: 'LIVE' as const, settings: {} },
    { provider: 'LOCAL_QR' as const, displayName: 'Local QR Payment', isActive: false, mode: 'TEST' as const, settings: { note: 'Upload your bank QR image in Settings > Payments.' } },
    { provider: 'E_WALLET' as const, displayName: 'E-Wallet', isActive: false, mode: 'TEST' as const, settings: { note: 'Add the wallet number and account name.' } },
    { provider: 'STRIPE' as const, displayName: 'Stripe', isActive: false, mode: 'TEST' as const, settings: {} },
    { provider: 'PAYPAL' as const, displayName: 'PayPal', isActive: false, mode: 'TEST' as const, settings: {} },
  ];
  for (const g of gateways) {
    await db.paymentGatewayConfig.upsert({
      where: { organizationId_provider_displayName: { organizationId, provider: g.provider, displayName: g.displayName } },
      update: {},
      create: { organizationId, ...g, bankAccountId, supportedCurrencies: ['USD'] },
    });
  }
}
