import { Prisma, type Employee, type LeadStage, type PrismaClient } from '@prisma/client';
import { DEMO_ORG_SLUG, DEMO_VIEWER_EMAIL, DEMO_VIEWER_ROLE, type SystemRole } from '@670biz/shared';
import { D, addMonths, createBill, createInvoice, day, loadLedger, nextNo, postJournal, recordPayment, token } from './helpers';
import { seedGateways, seedOrgDefaults } from './core';
import { createBankAccount } from './platform';

export interface DemoResult {
  orgId: string;
  payUrlToken: string | null;
}

const USERS: { email: string; name: string; role: SystemRole }[] = [
  { email: 'owner@demo.670biz.test', name: 'Olivia Owner', role: 'OWNER' },
  { email: 'admin@demo.670biz.test', name: 'Adam Admin', role: 'ADMIN' },
  { email: 'accountant@demo.670biz.test', name: 'Ana Accountant', role: 'ACCOUNTANT' },
  { email: 'sales@demo.670biz.test', name: 'Sam Sales', role: 'SALES_CRM' },
  { email: 'hr@demo.670biz.test', name: 'Hana HR', role: 'HR_MANAGER' },
  { email: 'support@demo.670biz.test', name: 'Sol Support', role: 'SUPPORT_AGENT' },
  { email: 'staff@demo.670biz.test', name: 'Stefan Staff', role: 'STAFF' },
  { email: 'portalclient@demo.670biz.test', name: 'Paulo Portal (Client)', role: 'CLIENT' },
];

export async function seedDemoOrg(
  db: PrismaClient,
  roleIds: Map<SystemRole, string>,
  passwordHash: string,
): Promise<DemoResult | null> {
  if (await db.organization.findUnique({ where: { slug: DEMO_ORG_SLUG } })) return null;

  const org = await db.organization.create({
    data: {
      name: 'Demo Company Lda',
      slug: 'demo',
      legalName: 'Demo Company, Lda',
      email: 'hello@demo.670biz.test',
      phone: '+670 7000 0000',
      addressLine1: 'Rua de Demonstração 1',
      city: 'Dili',
      country: 'TL',
      invoiceFooter: 'Thank you for your business.',
      brandPrimaryHex: '#0B4F5C',
      brandAccentHex: '#E6511A',
    },
  });
  const orgId = org.id;
  await seedOrgDefaults(db, orgId, { modules: 'no-licensing' });
  const ledger = await loadLedger(db, orgId);

  // ---------------------------------------------------------------- users
  const users: Record<string, string> = {};
  for (const u of USERS) {
    const user = await db.user.upsert({
      where: { email: u.email },
      update: {},
      create: { email: u.email, name: u.name, passwordHash, emailVerifiedAt: new Date() },
    });
    users[u.role] = user.id;
    await db.membership.create({
      data: { userId: user.id, organizationId: orgId, roleId: roleIds.get(u.role)!, joinedAt: new Date() },
    });
  }

  // ---------------------------------------------------------------- bank accounts + gateways
  const cash = await createBankAccount(db, orgId, '1010', 'Cash on Hand', 'CASH');
  const bank = await createBankAccount(db, orgId, '1020', 'Operating Bank Account', 'BANK', true);
  const wallet = await createBankAccount(db, orgId, '1030', 'E-Wallet', 'MOBILE_WALLET');
  await seedGateways(db, orgId, bank.id);

  // ---------------------------------------------------------------- catalogue + stock
  const noTax = await db.taxRate.findFirstOrThrow({ where: { organizationId: orgId, name: 'No Tax (0%)' } });
  const sampleTax = await db.taxRate.findFirstOrThrow({ where: { organizationId: orgId, name: 'Sample Tax (10%)' } });
  const serviceRevenue = ledger.byCode.get('4020')!;
  const category = await db.productCategory.create({ data: { organizationId: orgId, name: 'General' } });
  const warehouse = await db.warehouse.create({ data: { organizationId: orgId, name: 'Main Warehouse', code: 'MAIN', isDefault: true } });
  await db.posRegister.create({ data: { organizationId: orgId, name: 'Front Counter', code: 'POS1', warehouseId: warehouse.id, defaultBankAccountId: cash.id } });

  const mkProduct = (sku: string, name: string, price: number, cost: number, tracked: boolean, serviceType = false) =>
    db.product.create({
      data: {
        organizationId: orgId, sku, name, categoryId: category.id, type: serviceType ? 'SERVICE' : 'PRODUCT',
        salePrice: price, costPrice: cost, trackInventory: tracked, taxRateId: noTax.id,
        unit: serviceType ? 'hour' : 'pcs', reorderLevel: tracked ? 10 : undefined,
        incomeAccountId: serviceType ? serviceRevenue : undefined,
        inventoryAccountId: tracked ? ledger.byKey.get('INVENTORY') : undefined,
        barcode: tracked ? `67000${sku.replace(/\D/g, '').padStart(7, '0')}` : undefined,
      },
    });
  const coffee = await mkProduct('COF-001', 'Timor Arabica Coffee 1kg', 18, 9.5, true);
  const tshirt = await mkProduct('TSH-001', 'Branded T-Shirt', 12, 5, true);
  const mug = await mkProduct('MUG-001', 'Ceramic Mug', 6, 2.2, true);
  const consulting = await mkProduct('SRV-CON', 'Consulting', 45, 0, false, true);
  const support = await mkProduct('SRV-SUP', 'Monthly Support Retainer', 250, 0, false, true);
  await mkProduct('SRV-TRN', 'Training Session (per day)', 300, 0, false, true);

  // opening stock + opening balances (one balanced entry)
  const opening = [
    { p: coffee, qty: 120 },
    { p: tshirt, qty: 200 },
    { p: mug, qty: 150 },
  ];
  let inventoryValue = D(0);
  await db.$transaction(async (tx) => {
    for (const o of opening) {
      const value = D(o.qty).times(o.p.costPrice);
      inventoryValue = inventoryValue.plus(value);
      await tx.stockLevel.create({ data: { organizationId: orgId, productId: o.p.id, warehouseId: warehouse.id, quantity: o.qty, averageCost: o.p.costPrice } });
      await tx.stockMovement.create({
        data: { organizationId: orgId, productId: o.p.id, warehouseId: warehouse.id, type: 'OPENING', quantity: o.qty, unitCost: o.p.costPrice, totalCost: value, balanceAfter: o.qty, movedAt: day(-90), referenceType: 'OpeningBalance' },
      });
    }
    const cashOpen = D(1500);
    const bankOpen = D(25000);
    await postJournal(tx, ledger, {
      date: day(-90),
      memo: 'Opening balances',
      sourceType: 'OPENING_BALANCE',
      postingKey: 'OPENING_BALANCE:v1',
      lines: [
        { account: '1010', debit: cashOpen },
        { account: '1020', debit: bankOpen },
        { account: 'INVENTORY', debit: inventoryValue },
        { account: 'OPENING_BALANCE_EQUITY', credit: cashOpen.plus(bankOpen).plus(inventoryValue) },
      ],
    });
    await tx.bankAccount.update({ where: { id: cash.id }, data: { openingBalance: cashOpen, openingBalanceDate: day(-90) } });
    await tx.bankAccount.update({ where: { id: bank.id }, data: { openingBalance: bankOpen, openingBalanceDate: day(-90) } });
  });

  // ---------------------------------------------------------------- contacts
  const group = await db.customerGroup.create({ data: { organizationId: orgId, name: 'Wholesale', discountPercent: 5 } });
  const mkCustomer = (name: string, email: string, extra: object = {}) =>
    db.contact.create({ data: { organizationId: orgId, name, email, type: 'COMPANY', isCustomer: true, paymentTermsDays: 14, ownerId: users.SALES_CRM, ...extra } });
  const cDili = await mkCustomer('Dili Trading Lda', 'accounts@dili-trading.example', { customerGroupId: group.id, code: 'C-0001' });
  const cCafe = await mkCustomer('Cafe Hera Unipessoal', 'owner@cafe-hera.example', { code: 'C-0002' });
  const cNgo = await mkCustomer('Lorosae Community Foundation', 'finance@lorosae.example', { code: 'C-0003', paymentTermsDays: 30 });
  await db.contact.create({
    data: { organizationId: orgId, type: 'PERSON', isCustomer: true, name: 'Maria da Silva', firstName: 'Maria', lastName: 'da Silva', jobTitle: 'Procurement Manager', email: 'maria@dili-trading.example', mobile: '+670 7722 0000', companyId: cDili.id },
  });
  const sSupplier = await db.contact.create({ data: { organizationId: orgId, name: 'Baucau Roasters Lda', email: 'sales@baucau-roasters.example', type: 'COMPANY', isCustomer: false, isSupplier: true, code: 'S-0001' } });
  const sOffice = await db.contact.create({ data: { organizationId: orgId, name: 'Office World', email: 'orders@office-world.example', type: 'COMPANY', isCustomer: false, isSupplier: true, code: 'S-0002' } });
  await db.contactAddress.createMany({ data: [
    { contactId: cDili.id, type: 'BILLING', isDefault: true, line1: 'Av. de Portugal 12', city: 'Dili', country: 'TL' },
    { contactId: cCafe.id, type: 'BILLING', isDefault: true, line1: 'Rua Hera 5', city: 'Hera', country: 'TL' },
  ] });
  const portalUser = users.CLIENT!;
  await db.portalAccess.create({ data: { organizationId: orgId, contactId: cDili.id, userId: portalUser } });

  // ---------------------------------------------------------------- sales documents
  const base = { organizationId: orgId, ledger, currencyCode: 'USD', warehouseId: warehouse.id, createdById: users.SALES_CRM };
  const t10 = { taxRateId: sampleTax.id, taxPercent: 10 };

  // 1) fully paid (product + service)
  const inv1 = await createInvoice(db, { ...base, contactId: cDili.id, issueDate: day(-60), dueDate: day(-46), lines: [
    { productId: coffee.id, description: coffee.name, quantity: 20, unitPrice: 18, discountPercent: 5, ...t10 },
    { productId: consulting.id, description: 'Consulting - supply chain review', quantity: 8, unitPrice: 45, ...t10 },
  ] });
  await recordPayment(db, { organizationId: orgId, ledger, invoiceId: inv1.id, bankAccountId: bank.id, amount: inv1.total, method: 'BANK_TRANSFER', date: day(-50), reference: 'TRF-88213' });

  // 2) partially paid
  const inv2 = await createInvoice(db, { ...base, contactId: cCafe.id, issueDate: day(-30), dueDate: day(-16), lines: [
    { productId: coffee.id, description: coffee.name, quantity: 40, unitPrice: 18 },
    { productId: mug.id, description: mug.name, quantity: 24, unitPrice: 6 },
  ] });
  await recordPayment(db, { organizationId: orgId, ledger, invoiceId: inv2.id, bankAccountId: wallet.id, amount: 400, method: 'E_WALLET', date: day(-20) });

  // 3) overdue + public pay link
  const inv3 = await createInvoice(db, { ...base, contactId: cNgo.id, issueDate: day(-45), dueDate: day(-15), status: 'SENT', withPayLink: true, lines: [
    { productId: tshirt.id, description: tshirt.name, quantity: 100, unitPrice: 12 },
  ], notes: 'Community event merchandise.' });
  await db.invoice.update({ where: { id: inv3.id }, data: { status: 'OVERDUE' } });
  const payLink = await db.payLink.findFirst({ where: { invoiceId: inv3.id } });

  // 4) recurring retainer + one generated invoice
  const recurring = await db.recurringInvoice.create({
    data: { organizationId: orgId, name: 'Monthly support retainer - Dili Trading', contactId: cDili.id, frequency: 'MONTHLY', startDate: day(-30), nextRunDate: addMonths(day(-30), 1), daysUntilDue: 14, currencyCode: 'USD', autoSend: true, occurrenceCount: 1, lastRunAt: day(-30),
      lines: { create: [{ position: 1, productId: support.id, description: support.name, quantity: 1, unitPrice: 250 }] } },
  });
  await createInvoice(db, { ...base, contactId: cDili.id, issueDate: day(-30), dueDate: day(-16), source: 'RECURRING', recurringInvoiceId: recurring.id, lines: [{ productId: support.id, description: support.name, quantity: 1, unitPrice: 250 }] });

  // 5) a sent quote
  await db.$transaction(async (tx) => {
    const number = await nextNo(tx, orgId, 'QUOTE');
    await tx.quote.create({ data: { organizationId: orgId, number, contactId: cCafe.id, status: 'SENT', issueDate: day(-3), expiryDate: day(27), currencyCode: 'USD', subtotal: 1800, total: 1800, publicToken: token(), sentAt: day(-3),
      lines: { create: [{ position: 1, productId: coffee.id, description: coffee.name, quantity: 100, unitPrice: 18, lineSubtotal: 1800, lineTotal: 1800 }] } } });
  });

  // ---------------------------------------------------------------- purchases, expenses, assets
  const bill = await createBill(db, { organizationId: orgId, ledger, supplierId: sSupplier.id, billDate: day(-20), dueDate: day(10), currencyCode: 'USD', supplierInvoiceNumber: 'BR-2291', lines: [
    { description: 'Green coffee beans (restock)', account: 'INVENTORY', quantity: 60, unitCost: 9.5 },
  ] });
  void bill;
  await db.$transaction(async (tx) => {
    const number = await nextNo(tx, orgId, 'PURCHASE_ORDER');
    await tx.purchaseOrder.create({ data: { organizationId: orgId, number, supplierId: sOffice.id, status: 'DRAFT', orderDate: day(-1), currencyCode: 'USD', warehouseId: warehouse.id, subtotal: 240, total: 240,
      lines: { create: [{ position: 1, description: 'Printer paper (cartons)', quantity: 20, unitCost: 12, lineSubtotal: 240, lineTotal: 240 }] } } });
  });

  const rentCat = await db.transactionCategory.create({ data: { organizationId: orgId, name: 'Rent', type: 'EXPENSE', accountId: ledger.byCode.get('6100')! } });
  const utilCat = await db.transactionCategory.create({ data: { organizationId: orgId, name: 'Utilities', type: 'EXPENSE', accountId: ledger.byCode.get('6110')! } });
  await db.transactionCategory.create({ data: { organizationId: orgId, name: 'Other income', type: 'INCOME', accountId: ledger.byCode.get('4090')! } });
  for (const [cat, code, amount, off, desc] of [[rentCat, '6100', 800, -28, 'Office rent'], [utilCat, '6110', 95.5, -14, 'Electricity and internet']] as const) {
    await db.$transaction(async (tx) => {
      const number = await nextNo(tx, orgId, 'TRANSACTION');
      const je = await postJournal(tx, ledger, { date: day(off), memo: desc, sourceType: 'TRANSACTION', lines: [{ account: code, debit: amount }, { account: '1020', credit: amount }] });
      await tx.transaction.create({ data: { organizationId: orgId, number, type: 'EXPENSE', transactionDate: day(off), bankAccountId: bank.id, categoryId: cat.id, accountId: ledger.byCode.get(code)!, amount, currencyCode: 'USD', description: desc, journalEntryId: je } });
    });
  }
  await db.$transaction(async (tx) => {
    const number = await nextNo(tx, orgId, 'TRANSFER');
    const je = await postJournal(tx, ledger, { date: day(-7), memo: 'Deposit cash to bank', sourceType: 'TRANSFER', lines: [{ account: '1020', debit: 500 }, { account: '1010', credit: 500 }] });
    await tx.transfer.create({ data: { organizationId: orgId, number, transferDate: day(-7), fromBankAccountId: cash.id, toBankAccountId: bank.id, amount: 500, toAmount: 500, journalEntryId: je, description: 'Deposit cash to bank' } });
  });
  await db.$transaction(async (tx) => {
    const number = await nextNo(tx, orgId, 'FIXED_ASSET');
    const je = await postJournal(tx, ledger, { date: day(-75), memo: 'Purchase laptops', sourceType: 'TRANSACTION', lines: [{ account: '1500', debit: 2400 }, { account: '1020', credit: 2400 }] });
    void je;
    const asset = await tx.fixedAsset.create({ data: { organizationId: orgId, assetNumber: number, name: 'Laptops (3x)', category: 'Equipment', purchaseDate: day(-75), purchaseCost: 2400, salvageValue: 0, usefulLifeMonths: 36, accumulatedDepreciation: 66.6667, assetAccountId: ledger.byCode.get('1500')!, accumulatedDepAccountId: ledger.byCode.get('1590')!, depreciationExpenseAccountId: ledger.byCode.get('6200')! } });
    const depJe = await postJournal(tx, ledger, { date: day(-45), memo: 'Depreciation: Laptops', sourceType: 'ASSET_DEPRECIATION', sourceId: asset.id, postingKey: `ASSET_DEP:${asset.id}:1`, lines: [{ account: '6200', debit: 66.6667 }, { account: '1590', credit: 66.6667 }] });
    await tx.fixedAssetDepreciation.create({ data: { organizationId: orgId, assetId: asset.id, periodDate: day(-45), amount: 66.6667, journalEntryId: depJe } });
  });

  // ---------------------------------------------------------------- CRM
  const stageDefs = [['New', 10, 'OPEN'], ['Contacted', 25, 'OPEN'], ['Qualified', 50, 'OPEN'], ['Proposal', 75, 'OPEN'], ['Won', 100, 'WON'], ['Lost', 0, 'LOST']] as const;
  const stages: LeadStage[] = [];
  for (const [i, [name, probability, type]] of stageDefs.entries()) stages.push(await db.leadStage.create({ data: { organizationId: orgId, name, sortOrder: i, probability, type } }));
  const lead = (name: string, company: string, stage: number, value: number, source: string) =>
    db.lead.create({ data: { organizationId: orgId, name, company, email: `${name.split(' ')[0]!.toLowerCase()}@${company.toLowerCase().replace(/\W+/g, '')}.example`, stageId: stages[stage]!.id, expectedValue: value, currencyCode: 'USD', source, ownerId: users.SALES_CRM, nextFollowUpAt: new Date(Date.now() + 2 * 86400_000) } });
  const l1 = await lead('Joao Pereira', 'Same Hotel', 2, 5200, 'Referral');
  await lead('Lina Gusmao', 'Suai Fisheries', 0, 1800, 'Website form');
  await lead('Tomas Ximenes', 'Maliana Rice Co', 3, 9400, 'Trade fair');
  await lead('Rosa Belo', 'Ermera Agroforestry', 1, 3100, 'Cold call');
  await db.interaction.createMany({ data: [
    { organizationId: orgId, leadId: l1.id, type: 'CALL', subject: 'Intro call', body: 'Interested in POS + inventory.', durationMinutes: 20, createdById: users.SALES_CRM },
    { organizationId: orgId, contactId: cDili.id, type: 'MEETING', subject: 'Quarterly review', body: 'Discussed wholesale pricing.', createdById: users.SALES_CRM },
    { organizationId: orgId, contactId: cCafe.id, type: 'EMAIL', subject: 'Quote sent', body: 'Sent 100kg coffee quote.', createdById: users.SALES_CRM },
  ] });
  const tpl = await db.messageTemplate.findFirstOrThrow({ where: { organizationId: orgId, key: 'invoice.send' } });
  await db.campaign.create({ data: { organizationId: orgId, name: 'Harvest season promo', channel: 'EMAIL', status: 'DRAFT', templateId: tpl.id, subject: 'Fresh harvest, fresh prices', body: 'Our new harvest has arrived.', audienceFilter: { customerGroupIds: [group.id] } } });

  // ---------------------------------------------------------------- Work
  const project = await db.project.create({ data: { organizationId: orgId, code: 'PRJ-0001', name: 'Warehouse Digitisation', description: 'Barcode labelling and stock count for Dili Trading.', contactId: cDili.id, status: 'ACTIVE', billingType: 'TIME_AND_MATERIAL', hourlyRate: 45, budgetHours: 120, currencyCode: 'USD', startDate: day(-20), endDate: day(40), managerId: users.ADMIN } });
  await db.projectMember.createMany({ data: [{ projectId: project.id, userId: users.ADMIN! }, { projectId: project.id, userId: users.STAFF! }] });
  const ms = await db.milestone.create({ data: { projectId: project.id, name: 'Stock count complete', dueDate: day(14), sortOrder: 1 } });
  const taskDefs: [string, 'BACKLOG' | 'TODO' | 'IN_PROGRESS' | 'REVIEW' | 'DONE', 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT'][] = [
    ['Print barcode labels', 'DONE', 'MEDIUM'], ['Count aisle A', 'IN_PROGRESS', 'HIGH'], ['Count aisle B', 'TODO', 'MEDIUM'], ['Reconcile variances', 'BACKLOG', 'HIGH'], ['Staff handover training', 'REVIEW', 'LOW'],
  ];
  const tasks = [];
  for (const [i, [title, status, priority]] of taskDefs.entries()) {
    tasks.push(await db.task.create({ data: { organizationId: orgId, projectId: project.id, milestoneId: ms.id, title, status, priority, assigneeId: users.STAFF, reporterId: users.ADMIN, position: (i + 1) * 1000, dueDate: day(i * 3), completedAt: status === 'DONE' ? new Date() : undefined } }));
  }
  await db.timeEntry.createMany({ data: [
    { organizationId: orgId, userId: users.STAFF!, projectId: project.id, taskId: tasks[0]!.id, workDate: day(-5), durationMinutes: 240, description: 'Label printing', hourlyRate: 45, status: 'APPROVED' },
    { organizationId: orgId, userId: users.STAFF!, projectId: project.id, taskId: tasks[1]!.id, workDate: day(-1), durationMinutes: 180, description: 'Aisle A count', hourlyRate: 45, status: 'SUBMITTED' },
    { organizationId: orgId, userId: users.ADMIN!, projectId: project.id, workDate: day(-3), durationMinutes: 90, description: 'Project planning', hourlyRate: 45, status: 'DRAFT' },
  ] });
  await db.calendarEvent.create({ data: { organizationId: orgId, title: 'Warehouse project kickoff', type: 'MEETING', startsAt: new Date(Date.now() + 86400_000), endsAt: new Date(Date.now() + 86400_000 + 3600_000), organizerId: users.ADMIN, attendeeUserIds: [users.ADMIN!, users.STAFF!], contactId: cDili.id } });
  await db.$transaction(async (tx) => {
    const number = await nextNo(tx, orgId, 'CONTRACT');
    await tx.contract.create({ data: { organizationId: orgId, number, title: 'Support & Maintenance Agreement', contactId: cDili.id, projectId: project.id, status: 'ACTIVE', value: 3000, currencyCode: 'USD', startDate: day(-30), endDate: addMonths(day(-30), 12), autoRenew: true, signedAt: day(-31), signedByName: 'Maria da Silva' } });
  });

  // ---------------------------------------------------------------- Support & KB
  const dept = await db.supportDepartment.create({ data: { organizationId: orgId, name: 'General Support', email: 'support@demo.670biz.test' } });
  await db.supportDepartmentMember.create({ data: { departmentId: dept.id, userId: users.SUPPORT_AGENT! } });
  const slaDefs = [['LOW', 1440, 7200], ['MEDIUM', 480, 2880], ['HIGH', 120, 960], ['URGENT', 30, 240]] as const;
  const slas = new Map<string, string>();
  for (const [priority, fr, res] of slaDefs) slas.set(priority, (await db.slaPolicy.create({ data: { organizationId: orgId, name: `${priority} priority`, priority, firstResponseMinutes: fr, resolutionMinutes: res } })).id);
  await db.cannedReply.createMany({ data: [
    { organizationId: orgId, title: 'Payment link', shortcut: '/paylink', body: 'You can pay your invoice securely using the link in your invoice email, no login required.' },
    { organizationId: orgId, title: 'Closing', shortcut: '/thanks', body: 'Thanks for getting in touch. Let us know if there is anything else we can help with.' },
  ] });
  await db.$transaction(async (tx) => {
    const number = await nextNo(tx, orgId, 'TICKET');
    await tx.ticket.create({ data: { organizationId: orgId, number, subject: 'Question about invoice ' + inv3.number, status: 'OPEN', priority: 'HIGH', source: 'PORTAL', departmentId: dept.id, contactId: cNgo.id, requesterEmail: 'finance@lorosae.example', assigneeId: users.SUPPORT_AGENT, slaPolicyId: slas.get('HIGH'), firstResponseDueAt: new Date(Date.now() + 2 * 3600_000), resolutionDueAt: new Date(Date.now() + 16 * 3600_000), relatedInvoiceId: inv3.id,
      messages: { create: [
        { authorType: 'CONTACT', body: 'Hello, can we pay this invoice in two instalments?', channel: 'PORTAL' },
        { authorType: 'AGENT', authorUserId: users.SUPPORT_AGENT, body: 'Checking with accounting.', isInternal: true },
      ] } } });
  });
  const kbCat = await db.kbCategory.create({ data: { organizationId: orgId, name: 'Billing', slug: 'billing' } });
  await db.kbArticle.createMany({ data: [
    { organizationId: orgId, categoryId: kbCat.id, title: 'How to pay an invoice online', slug: 'pay-invoice-online', excerpt: 'Use the secure pay link from your invoice email.', body: '## Paying online\n\n1. Open the link in your invoice email.\n2. Review the invoice.\n3. Choose a payment method and pay.\n\nNo account is required.', status: 'PUBLISHED', visibility: 'PUBLIC', publishedAt: new Date(), authorId: users.SUPPORT_AGENT },
    { organizationId: orgId, categoryId: kbCat.id, title: 'Internal: refund policy', slug: 'refund-policy', body: 'Refunds over $500 need accountant approval.', status: 'PUBLISHED', visibility: 'INTERNAL', publishedAt: new Date(), authorId: users.ADMIN },
  ] });

  // ---------------------------------------------------------------- HRM + payroll
  const hrDept = await db.department.create({ data: { organizationId: orgId, name: 'Operations', code: 'OPS' } });
  const employees: Employee[] = [];
  const empDefs = [
    { firstName: 'Stefan', lastName: 'Staff', userKey: 'STAFF', title: 'Operations Associate', salary: 450 },
    { firstName: 'Hana', lastName: 'HR', userKey: 'HR_MANAGER', title: 'HR Manager', salary: 900 },
    { firstName: 'Sol', lastName: 'Support', userKey: 'SUPPORT_AGENT', title: 'Support Agent', salary: 520 },
    { firstName: 'Carlos', lastName: 'Amaral', userKey: undefined, title: 'Warehouse Lead', salary: 600 },
  ];
  for (const e of empDefs) {
    const employeeNo = await db.$transaction((tx) => nextNo(tx, orgId, 'EMPLOYEE'));
    employees.push(await db.employee.create({ data: { organizationId: orgId, employeeNo, firstName: e.firstName, lastName: e.lastName, email: `${e.firstName.toLowerCase()}@demo.670biz.test`, userId: e.userKey ? users[e.userKey] : undefined, departmentId: hrDept.id, jobTitle: e.title, hireDate: day(-400), baseSalary: e.salary, currencyCode: 'USD' } }));
  }
  const leaveTypes = [['Annual leave', 'AL', 12, true], ['Sick leave', 'SL', 12, true], ['Unpaid leave', 'UL', 0, false]] as const;
  const leaveIds = new Map<string, string>();
  for (const [name, code, days, paid] of leaveTypes) leaveIds.set(code, (await db.leaveType.create({ data: { organizationId: orgId, name, code, defaultDaysPerYear: days, isPaid: paid } })).id);
  const year = new Date().getUTCFullYear();
  for (const e of employees) for (const code of ['AL', 'SL']) await db.leaveBalance.create({ data: { employeeId: e.id, leaveTypeId: leaveIds.get(code)!, year, entitled: 12 } });
  await db.leaveRequest.create({ data: { organizationId: orgId, employeeId: employees[0]!.id, leaveTypeId: leaveIds.get('AL')!, startDate: day(10), endDate: day(12), days: 3, reason: 'Family event' } });
  // Public holidays: sample only, verify each year against the official calendar.
  for (const [md, name] of [['01-01', "New Year's Day"], ['05-20', 'Independence Restoration Day'], ['08-30', 'Popular Consultation Day'], ['11-28', 'Proclamation of Independence Day'], ['12-07', 'National Heroes Day']] as const) {
    await db.holiday.create({ data: { organizationId: orgId, date: new Date(`${year + 1}-${md}T00:00:00Z`), name } });
  }
  for (const e of employees.slice(0, 3)) for (const off of [-3, -2, -1]) await db.attendance.create({ data: { organizationId: orgId, employeeId: e.id, date: day(off), status: 'PRESENT', checkInAt: new Date(day(off).getTime() + 8 * 3600_000), checkOutAt: new Date(day(off).getTime() + 17 * 3600_000), workedMinutes: 480 } });

  // Pay elements are DATA (rates are samples; configure per statutory rules).
  const pc = async (name: string, code: string, type: 'EARNING' | 'DEDUCTION' | 'EMPLOYER_CONTRIBUTION', calc: 'FIXED' | 'PERCENT_OF_BASE' | 'PERCENT_OF_GROSS', value: number, account?: string) =>
    db.payComponent.create({ data: { organizationId: orgId, name, code, type, calcMethod: calc, value, accountId: account ? ledger.byCode.get(account) : undefined } });
  const transport = await pc('Transport allowance', 'TRANSPORT', 'EARNING', 'FIXED', 40, '6010');
  const incomeTax = await pc('Income tax withholding (sample 10% of gross)', 'WIT', 'DEDUCTION', 'PERCENT_OF_GROSS', 0, '2100');
  const ssEmp = await pc('Social security: employee (sample 4%)', 'SS_EMP', 'DEDUCTION', 'PERCENT_OF_BASE', 4, '2200');
  const ssEr = await pc('Social security: employer (sample 6%)', 'SS_ER', 'EMPLOYER_CONTRIBUTION', 'PERCENT_OF_BASE', 6, '6020');
  void incomeTax;
  for (const e of employees) await db.employeePayComponent.create({ data: { employeeId: e.id, componentId: transport.id, effectiveFrom: day(-400) } });

  // One approved (unpaid) payroll run for last month, with balanced posting
  await db.$transaction(async (tx) => {
    const runNo = await nextNo(tx, orgId, 'PAYROLL_RUN');
    let tGross = D(0), tDed = D(0), tEr = D(0), tNet = D(0);
    const slips = [];
    for (const e of employees) {
      const gross = e.baseSalary.plus(40);
      const empSS = e.baseSalary.times(0.04).toDecimalPlaces(4);
      const erSS = e.baseSalary.times(0.06).toDecimalPlaces(4);
      const net = gross.minus(empSS);
      tGross = tGross.plus(gross); tDed = tDed.plus(empSS); tEr = tEr.plus(erSS); tNet = tNet.plus(net);
      slips.push({ e, gross, empSS, erSS, net });
    }
    const je = await postJournal(tx, ledger, { date: day(-5), memo: `Payroll ${runNo}`, sourceType: 'PAYROLL', postingKey: `PAYROLL:${runNo}:APPROVE`, lines: [
      { account: 'PAYROLL_EXPENSE', debit: tGross }, { account: '6020', debit: tEr },
      { account: 'PAYROLL_PAYABLE', credit: tNet.plus(tDed).plus(tEr) },
    ] });
    const run = await tx.payrollRun.create({ data: { organizationId: orgId, number: runNo, name: 'Payroll (last month)', periodStart: day(-35), periodEnd: day(-5), payDate: day(-2), status: 'APPROVED', currencyCode: 'USD', totalGross: tGross, totalDeductions: tDed, totalEmployerCost: tEr, totalNet: tNet, bankAccountId: bank.id, approvedById: users.ACCOUNTANT, approvedAt: new Date(), journalEntryId: je } });
    for (const s of slips) {
      const number = await nextNo(tx, orgId, 'PAYSLIP');
      await tx.payslip.create({ data: { organizationId: orgId, runId: run.id, employeeId: s.e.id, number, baseSalary: s.e.baseSalary, grossPay: s.gross, totalDeductions: s.empSS, employerContributions: s.erSS, netPay: s.net, status: 'FINAL', items: { create: [
        { type: 'EARNING', name: 'Base salary', amount: s.e.baseSalary }, { componentId: transport.id, type: 'EARNING', name: transport.name, amount: 40 },
        { componentId: ssEmp.id, type: 'DEDUCTION', name: ssEmp.name, amount: s.empSS }, { componentId: ssEr.id, type: 'EMPLOYER_CONTRIBUTION', name: ssEr.name, amount: s.erSS },
      ] } } });
    }
  });

  await db.$transaction(async (tx) => {
    const number = await nextNo(tx, orgId, 'EXPENSE_CLAIM');
    await tx.expenseClaim.create({ data: { organizationId: orgId, number, employeeId: employees[0]!.id, title: 'Site visit travel', status: 'SUBMITTED', currencyCode: 'USD', totalAmount: 32.5, submittedAt: new Date(),
      items: { create: [{ expenseDate: day(-4), category: 'Travel', description: 'Taxi to client site', amount: 32.5, accountId: ledger.byCode.get('6150')! }] } } });
  });
  await db.hrPolicy.createMany({ data: [
    { organizationId: orgId, title: 'Code of Conduct', category: 'General', body: 'Be respectful. Protect company and customer data.', requiresAcknowledgement: true, isPublished: true },
    { organizationId: orgId, title: 'Leave Policy', category: 'HR', body: 'Annual leave must be requested 5 working days in advance.', isPublished: true },
  ] });
  const opening2 = await db.jobOpening.create({ data: { organizationId: orgId, title: 'Sales Executive', departmentId: hrDept.id, status: 'OPEN', openings: 1, description: 'Grow wholesale accounts.', location: 'Dili', closesAt: day(30) } });
  await db.jobApplication.createMany({ data: [
    { organizationId: orgId, jobOpeningId: opening2.id, firstName: 'Ines', lastName: 'Soares', email: 'ines@example.test', stage: 'INTERVIEW', rating: 4 },
    { organizationId: orgId, jobOpeningId: opening2.id, firstName: 'Paulo', lastName: 'Freitas', email: 'paulo@example.test', stage: 'APPLIED' },
  ] });

  return { orgId, payUrlToken: payLink?.token ?? null };
}


// --------------------------------------------------------------------------- public shared demo (read-only)

/** Resources a public visitor must never see even read-only: people, access control, integrations, logs and secrets. */
const DEMO_HIDDEN = new Set(['user', 'role', 'api_key', 'webhook', 'activity_log', 'email_log', 'job_log', 'system_health', 'platform']);
const DEMO_HIDDEN_PATTERN = /vault|secret|gateway|payroll_bank|credential/;

/**
 * The account behind the website's "Try demo" button: a passwordless user in the demo organization with a custom
 * role that holds ONLY read permissions (and not for people, access control, integrations, logs or secrets).
 * Idempotent; the API additionally refuses every write for this role. Needs the demo organization to exist.
 */
export async function seedDemoViewer(db: PrismaClient): Promise<{ email: string } | null> {
  const org = await db.organization.findUnique({ where: { slug: DEMO_ORG_SLUG }, select: { id: true } });
  if (!org) return null;

  const permissions = await db.permission.findMany({ where: { action: 'read' }, select: { id: true, resource: true } });
  const wanted = permissions.filter((p) => !DEMO_HIDDEN.has(p.resource) && !DEMO_HIDDEN_PATTERN.test(p.resource));

  let role = await db.role.findFirst({ where: { organizationId: org.id, key: DEMO_VIEWER_ROLE } });
  role = role ?? (await db.role.create({ data: { organizationId: org.id, key: DEMO_VIEWER_ROLE, name: 'Demo viewer', description: 'Public shared demo: read-only', isSystem: false } }));
  await db.$transaction([
    db.rolePermission.deleteMany({ where: { roleId: role.id } }),
    db.rolePermission.createMany({ data: wanted.map((p) => ({ roleId: role!.id, permissionId: p.id })), skipDuplicates: true }),
  ]);

  // No password: it can only be entered through POST /auth/demo (which exists only when PUBLIC_DEMO_ENABLED=true).
  const user = await db.user.upsert({
    where: { email: DEMO_VIEWER_EMAIL },
    update: { passwordHash: null, status: 'ACTIVE' },
    create: { email: DEMO_VIEWER_EMAIL, name: 'Demo visitor', emailVerifiedAt: new Date() },
  });
  await db.membership.upsert({
    where: { userId_organizationId: { userId: user.id, organizationId: org.id } },
    update: { roleId: role.id, status: 'ACTIVE', permissionOverrides: Prisma.DbNull },
    create: { userId: user.id, organizationId: org.id, roleId: role.id, joinedAt: new Date() },
  });
  return { email: DEMO_VIEWER_EMAIL };
}
