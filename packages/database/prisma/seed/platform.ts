import { createHmac, randomBytes } from 'node:crypto';
import { PrismaClient, type BankAccountType } from '@prisma/client';
import { D, addMonths, createInvoice, day, loadLedger, nextNo, recordPayment, token } from './helpers';
import { seedGateways, seedOrgDefaults } from './core';

export async function createBankAccount(
  db: PrismaClient,
  organizationId: string,
  accountCode: string,
  name: string,
  type: BankAccountType,
  isDefault = false,
) {
  const account = await db.account.findUniqueOrThrow({
    where: { organizationId_code: { organizationId, code: accountCode } },
  });
  const existing = await db.bankAccount.findUnique({ where: { accountId: account.id } });
  if (existing) return existing;
  return db.bankAccount.create({
    data: { organizationId, accountId: account.id, name, type, currencyCode: 'USD', isDefault },
  });
}

// ------------------------------------------------------------------ pricing (sample data)

const PLANS = [
  {
    key: 'perpetual-standard',
    model: 'PERPETUAL_LICENSE' as const,
    name: 'Self-Hosted Perpetual: Standard',
    tagline: 'Own it forever. Pay once.',
    description: 'Full source code, white-label rights and unlimited users for one production installation.',
    features: ['Full source code download', '100% white-label (admin and client portal)', 'Unlimited users', '1 production installation', '12 months of updates and support', 'Automated license key and domain binding', 'All core modules'],
    includesSourceCode: true,
    maxInstallations: 1,
    includedUpdateMonths: 12,
    supportLevel: 'standard',
    sortOrder: 10,
    prices: [
      { kind: 'LICENSE_ONE_TIME' as const, amount: 1490 },
      { kind: 'SUPPORT_RENEWAL_ANNUAL' as const, amount: 299 },
    ],
    translations: {
      pt: { name: 'Licença Perpétua Auto-hospedada: Standard', tagline: 'É seu para sempre. Pague uma vez.' },
      tet: { name: 'Lisensa Perpetua (Hosting rasik): Standard', tagline: "Ita nian ba nafatin. Selu dala ida de'it." },
      id: { name: 'Lisensi Perpetual Self-Hosted: Standard', tagline: 'Milik Anda selamanya. Bayar sekali.' },
    },
  },
  {
    key: 'perpetual-enterprise',
    model: 'PERPETUAL_LICENSE' as const,
    name: 'Self-Hosted Perpetual: Enterprise',
    tagline: 'Everything, including API and priority support.',
    description: 'Standard plus REST API v2, outgoing webhooks and priority support for the first year.',
    features: ['Everything in Standard', 'REST API v2 and API key management', 'Outgoing webhooks', 'Priority support (first year)', '2 production installations', '12 months of updates'],
    includesSourceCode: true,
    maxInstallations: 2,
    includedUpdateMonths: 12,
    supportLevel: 'priority',
    isFeatured: true,
    sortOrder: 20,
    prices: [
      { kind: 'LICENSE_ONE_TIME' as const, amount: 2990 },
      { kind: 'SUPPORT_RENEWAL_ANNUAL' as const, amount: 599 },
    ],
    translations: {
      pt: { name: 'Licença Perpétua Auto-hospedada: Enterprise', tagline: 'Tudo, incluindo API e suporte prioritário.' },
      tet: { name: 'Lisensa Perpetua (Hosting rasik): Enterprise', tagline: 'Buat hotu, inklui API no apoiu prioridade.' },
      id: { name: 'Lisensi Perpetual Self-Hosted: Enterprise', tagline: 'Semuanya, termasuk API dan dukungan prioritas.' },
    },
  },
  {
    key: 'managed-business',
    model: 'MANAGED_HYBRID' as const,
    name: 'Managed Hosting: Business',
    tagline: 'We set it up and run it for you.',
    description: 'One-time setup and implementation, then managed hosting with backups, SSL, monitoring and SLA support.',
    features: ['Brand customization', 'Data migration', 'Local payment gateway integration', 'Staff onboarding and training', 'Managed VPS, SSL and monitoring', 'Automated daily backups', 'Updates and SLA support'],
    includesSourceCode: false,
    includedUsers: 25,
    includedUpdateMonths: 12,
    supportLevel: 'standard',
    sortOrder: 30,
    prices: [
      { kind: 'SETUP_FEE' as const, amount: 990 },
      { kind: 'HOSTING_MONTHLY' as const, amount: 149 },
      { kind: 'HOSTING_ANNUAL' as const, amount: 1490 },
    ],
    translations: {
      pt: { name: 'Alojamento Gerido: Business', tagline: 'Nós instalamos e gerimos por si.' },
      tet: { name: 'Hosting Jere: Business', tagline: 'Ami hari no jere ba ita.' },
      id: { name: 'Hosting Terkelola: Business', tagline: 'Kami pasang dan kelola untuk Anda.' },
    },
  },
  {
    key: 'managed-enterprise',
    model: 'MANAGED_HYBRID' as const,
    name: 'Managed Hosting: Enterprise',
    tagline: 'Dedicated resources and priority SLA.',
    description: 'Everything in Business with dedicated resources, priority SLA and extended onboarding.',
    features: ['Everything in Business', 'Dedicated server resources', 'Priority SLA support', 'Extended onboarding', 'REST API and webhooks'],
    includesSourceCode: false,
    includedUsers: 100,
    includedUpdateMonths: 12,
    supportLevel: 'priority',
    sortOrder: 40,
    prices: [
      { kind: 'SETUP_FEE' as const, amount: 2490 },
      { kind: 'HOSTING_MONTHLY' as const, amount: 349 },
      { kind: 'HOSTING_ANNUAL' as const, amount: 3490 },
    ],
    translations: {
      pt: { name: 'Alojamento Gerido: Enterprise', tagline: 'Recursos dedicados e SLA prioritário.' },
      tet: { name: 'Hosting Jere: Enterprise', tagline: 'Rekursu dedikadu no SLA prioridade.' },
      id: { name: 'Hosting Terkelola: Enterprise', tagline: 'Sumber daya khusus dan SLA prioritas.' },
    },
  },
];

const ADDONS = [
  { key: 'extra-installation', name: 'Additional production installation', kind: 'ONE_TIME' as const, appliesTo: 'PERPETUAL_LICENSE' as const, amount: 490, unit: 'per installation' },
  { key: 'data-migration', name: 'Data migration', kind: 'ONE_TIME' as const, amount: 350, unit: 'flat' },
  { key: 'gateway-integration', name: 'Local payment gateway integration', kind: 'ONE_TIME' as const, amount: 490, unit: 'per gateway' },
  { key: 'staff-training', name: 'Staff onboarding and training', kind: 'ONE_TIME' as const, amount: 250, unit: 'per day' },
  { key: 'brand-customization', name: 'Brand customization package', kind: 'ONE_TIME' as const, appliesTo: 'MANAGED_HYBRID' as const, amount: 300, unit: 'flat' },
  { key: 'priority-support', name: 'Priority support upgrade', kind: 'RECURRING_ANNUAL' as const, appliesTo: 'PERPETUAL_LICENSE' as const, amount: 300, unit: 'per year' },
];

export async function seedPricing(db: PrismaClient, organizationId: string) {
  for (const p of PLANS) {
    const { prices, ...plan } = p;
    const row = await db.pricingPlan.upsert({
      where: { organizationId_key: { organizationId, key: plan.key } },
      update: {},
      create: { organizationId, ...plan, maxUsers: null, whiteLabel: true },
    });
    for (const price of prices) {
      await db.pricingPrice.upsert({
        where: { planId_kind_currencyCode: { planId: row.id, kind: price.kind, currencyCode: 'USD' } },
        update: {},
        create: { planId: row.id, kind: price.kind, amount: price.amount, currencyCode: 'USD' },
      });
    }
  }
  for (const [i, a] of ADDONS.entries()) {
    await db.pricingAddon.upsert({
      where: { organizationId_key: { organizationId, key: a.key } },
      update: {},
      create: { organizationId, ...a, sortOrder: i },
    });
  }
}

// ------------------------------------------------------------------ platform organization

export async function seedPlatformOrg(db: PrismaClient) {
  const org = await db.organization.upsert({
    where: { slug: '670biz' },
    update: {},
    create: {
      name: '670Biz',
      slug: '670biz',
      legalName: '670Biz',
      country: 'TL',
      isPlatformOwner: true,
      email: 'sales@670biz.test',
      website: 'https://670biz.example.com',
      brandPrimaryHex: '#0B4F5C',
      brandAccentHex: '#E6511A',
    },
  });
  await seedOrgDefaults(db, org.id, { modules: 'all' });
  const bank = await createBankAccount(db, org.id, '1020', 'Operating Bank Account', 'BANK', true);
  await seedGateways(db, org.id, bank.id);
  await seedPricing(db, org.id);
  return org;
}

// ------------------------------------------------------------------ demo licensing customers

function licenseKey() {
  const hex = randomBytes(8).toString('hex').toUpperCase();
  return `670B-${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}`;
}

export async function seedLicensingDemo(
  db: PrismaClient,
  orgId: string,
  clientRoleId: string,
  passwordHash: string,
) {
  if ((await db.licenseOrder.count({ where: { organizationId: orgId } })) > 0) return;
  const ledger = await loadLedger(db, orgId);
  const bank = await db.bankAccount.findFirstOrThrow({ where: { organizationId: orgId } });
  const secret = process.env.LICENSE_SIGNING_SECRET ?? 'dev-only-license-secret';

  const mkCustomer = async (company: string, email: string, personName: string) => {
    const contact = await db.contact.create({
      data: { organizationId: orgId, name: company, type: 'COMPANY', isCustomer: true, email },
    });
    const user = await db.user.upsert({
      where: { email },
      update: {},
      create: { email, name: personName, passwordHash, emailVerifiedAt: new Date() },
    });
    await db.membership.upsert({
      where: { userId_organizationId: { userId: user.id, organizationId: orgId } },
      update: {},
      create: { userId: user.id, organizationId: orgId, roleId: clientRoleId, joinedAt: new Date() },
    });
    await db.portalAccess.create({ data: { organizationId: orgId, contactId: contact.id, userId: user.id } });
    return contact;
  };

  // --- Customer 1: Self-hosted perpetual license --------------------------------------
  const c1 = await mkCustomer('Sample Customer Lda', 'hubclient@670biz.test', 'Hub Client (Perpetual)');
  const plan1 = await db.pricingPlan.findFirstOrThrow({ where: { organizationId: orgId, key: 'perpetual-standard' }, include: { prices: true } });
  const price1 = plan1.prices.find((p) => p.kind === 'LICENSE_ONE_TIME')!;
  const inv1 = await createInvoice(db, {
    organizationId: orgId, ledger, contactId: c1.id, issueDate: day(-40), dueDate: day(-26), currencyCode: 'USD',
    lines: [{ description: plan1.name, quantity: 1, unitPrice: price1.amount }], source: 'LICENSE_ORDER', withPayLink: true,
  });
  await recordPayment(db, { organizationId: orgId, ledger, invoiceId: inv1.id, bankAccountId: bank.id, amount: inv1.total, method: 'BANK_TRANSFER', date: day(-38), reference: 'Wire' });
  const order1 = await db.$transaction(async (tx) => {
    const number = await nextNo(tx, orgId, 'LICENSE_ORDER');
    return tx.licenseOrder.create({
      data: {
        organizationId: orgId, number, model: 'PERPETUAL_LICENSE', status: 'ACTIVE', contactId: c1.id, planId: plan1.id,
        subtotal: inv1.total, total: inv1.total, invoiceId: inv1.id, paidAt: day(-38), provisionedAt: day(-38),
        items: { create: [{ kind: 'LICENSE', priceId: price1.id, description: plan1.name, unitAmount: price1.amount, total: price1.amount }] },
      },
    });
  });
  const key = licenseKey();
  const issuedAt = day(-38);
  const updatesUntil = addMonths(issuedAt, 12);
  const license = await db.license.create({
    data: {
      organizationId: orgId, key, planId: plan1.id, originOrderId: order1.id, contactId: c1.id, issuedAt,
      updatesUntil, supportUntil: updatesUntil, maxInstallations: 1, whiteLabel: true,
      signature: createHmac('sha256', secret).update(`${key}|${c1.id}|${plan1.key}|${issuedAt.toISOString()}|1`).digest('hex'),
    },
  });
  await db.licenseActivation.create({ data: { licenseId: license.id, domain: 'erp.sample-customer.example', environment: 'PRODUCTION', installationId: token(12), appVersion: '0.1.0', activatedAt: day(-30), lastCheckInAt: new Date() } });

  // A sample release so the portal has something to download (metadata only; no file shipped by the seed).
  const release = await db.release.upsert({
    where: { organizationId_version: { organizationId: orgId, version: '0.1.0' } },
    update: {},
    create: { organizationId: orgId, version: '0.1.0', title: 'Initial release', releaseNotes: '# 0.1.0\n\nFirst production release.', isPublished: true, publishedAt: day(-45), requirements: { node: '>=22', postgres: '>=16', redis: '>=7' } },
  });
  if ((await db.releaseArtifact.count({ where: { releaseId: release.id } })) === 0) {
    await db.releaseArtifact.create({ data: { releaseId: release.id, kind: 'SOURCE_ARCHIVE', filename: '670biz-0.1.0-source.zip', storageKey: 'releases/0.1.0/670biz-0.1.0-source.zip', sizeBytes: BigInt(0), sha256: '0'.repeat(64) } });
  }

  // --- Customer 2: Managed hybrid (setup + hosting) ----------------------------------
  const c2 = await mkCustomer('Hybrid Sample Corp', 'hybridclient@670biz.test', 'Hub Client (Managed)');
  const plan2 = await db.pricingPlan.findFirstOrThrow({ where: { organizationId: orgId, key: 'managed-business' }, include: { prices: true } });
  const setup = plan2.prices.find((p) => p.kind === 'SETUP_FEE')!;
  const monthly = plan2.prices.find((p) => p.kind === 'HOSTING_MONTHLY')!;
  const inv2 = await createInvoice(db, {
    organizationId: orgId, ledger, contactId: c2.id, issueDate: day(-60), dueDate: day(-46), currencyCode: 'USD',
    lines: [{ description: `${plan2.name} - setup and implementation`, quantity: 1, unitPrice: setup.amount }], source: 'LICENSE_ORDER',
  });
  await recordPayment(db, { organizationId: orgId, ledger, invoiceId: inv2.id, bankAccountId: bank.id, amount: inv2.total, method: 'BANK_TRANSFER', date: day(-58) });

  const recurring = await db.recurringInvoice.create({
    data: {
      organizationId: orgId, name: 'Managed hosting - Hybrid Sample Corp', contactId: c2.id, frequency: 'MONTHLY', startDate: day(-30),
      nextRunDate: day(0), daysUntilDue: 7, currencyCode: 'USD', autoSend: true,
      lines: { create: [{ position: 1, description: `${plan2.name} - managed hosting (monthly)`, quantity: 1, unitPrice: monthly.amount }] },
    },
  });
  const project = await db.project.create({
    data: { organizationId: orgId, code: 'IMPL-0001', name: 'Implementation: Hybrid Sample Corp', contactId: c2.id, status: 'COMPLETED', billingType: 'FIXED_PRICE', fixedPrice: setup.amount, currencyCode: 'USD' },
  });
  const order2 = await db.$transaction(async (tx) => {
    const number = await nextNo(tx, orgId, 'LICENSE_ORDER');
    return tx.licenseOrder.create({
      data: {
        organizationId: orgId, number, model: 'MANAGED_HYBRID', status: 'ACTIVE', contactId: c2.id, planId: plan2.id, billingInterval: 'MONTHLY',
        subtotal: inv2.total, total: inv2.total, invoiceId: inv2.id, projectId: project.id, paidAt: day(-58), provisionedAt: day(-50),
        items: { create: [{ kind: 'SETUP_FEE', priceId: setup.id, description: 'Setup and implementation', unitAmount: setup.amount, total: setup.amount }] },
      },
    });
  });
  const sub = await db.$transaction(async (tx) => {
    const number = await nextNo(tx, orgId, 'HOSTING');
    return tx.hostingSubscription.create({
      data: {
        organizationId: orgId, number, contactId: c2.id, planId: plan2.id, orderId: order2.id, status: 'ACTIVE', billingInterval: 'MONTHLY',
        amount: monthly.amount, currentPeriodStart: day(-30), currentPeriodEnd: day(0), recurringInvoiceId: recurring.id, customDomain: 'erp.hybrid-sample.example',
      },
    });
  });
  const instance = await db.hostedInstance.create({
    data: {
      organizationId: orgId, subscriptionId: sub.id, name: 'hybrid-sample-prod', domain: 'erp.hybrid-sample.example', region: 'ap-southeast-1', provider: 'VPS',
      status: 'ONLINE', appVersion: '0.1.0', lastHealthCheckAt: new Date(), uptimePercent30d: D('99.97'), lastBackupAt: new Date(Date.now() - 6 * 3600_000),
      sslExpiresAt: new Date(Date.now() + 60 * 86400_000), diskUsagePercent: D('38.50'), cpuPercent: D('12.00'), memoryPercent: D('44.00'),
    },
  });
  await db.instanceBackup.createMany({
    data: [0, 1, 2].map((i) => ({ instanceId: instance.id, status: 'SUCCESS' as const, takenAt: new Date(Date.now() - (6 + i * 24) * 3600_000), sizeBytes: BigInt(180_000_000 + i * 2_000_000), retentionUntil: new Date(Date.now() + 30 * 86400_000) })),
  });

  // Prospect from the public estimator
  await db.$transaction(async (tx) => {
    const number = await nextNo(tx, orgId, 'QUOTE_REQUEST');
    await tx.b2BQuoteRequest.create({
      data: {
        organizationId: orgId, number, planId: plan2.id, companyName: 'Timor Retail Group', contactName: 'Prospect Person', email: 'prospect@example.test',
        userCount: 25, selectedModules: ['ACCOUNTING', 'SALES', 'POS', 'INVENTORY'], addonKeys: ['data-migration', 'staff-training'],
        needsDataMigration: true, needsTraining: true, desiredBillingInterval: 'ANNUAL', estimatedSetupFee: D(1590), estimatedHostingFee: D(1490),
        estimateBreakdown: { setup: [{ label: 'Business setup', amount: 990 }, { label: 'Data migration', amount: 350 }, { label: 'Staff training (1 day)', amount: 250 }], hosting: [{ label: 'Managed hosting (annual)', amount: 1490 }] },
      },
    });
  });
}
