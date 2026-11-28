import { randomBytes } from 'node:crypto';
import { Prisma, PrismaClient, type JournalSource, type SystemAccountKey } from '@prisma/client';

export type Tx = Prisma.TransactionClient;
export const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
const ZERO = D(0);

/** UTC-midnight calendar date, `offset` days from today. */
export function day(offset = 0): Date {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + offset);
  return d;
}

/** Add months to a UTC date (clamps to month end). */
export function addMonths(date: Date, months: number): Date {
  const d = new Date(date);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d;
}

export const token = (bytes = 32) => randomBytes(bytes).toString('base64url');

/** Gap-free number from NumberSequence; call inside the creating transaction. */
export async function nextNo(tx: Tx, organizationId: string, key: string): Promise<string> {
  const seq = await tx.numberSequence.update({
    where: { organizationId_key: { organizationId, key } },
    data: { nextNumber: { increment: 1 } },
  });
  return `${seq.prefix}${String(seq.nextNumber - 1).padStart(seq.padding, '0')}${seq.suffix}`;
}

// --------------------------------------------------------------------------- ledger

export interface Ledger {
  organizationId: string;
  byCode: Map<string, string>;
  byKey: Map<SystemAccountKey, string>;
}

export async function loadLedger(db: PrismaClient | Tx, organizationId: string): Promise<Ledger> {
  const accounts = await db.account.findMany({ where: { organizationId } });
  return {
    organizationId,
    byCode: new Map(accounts.map((a) => [a.code, a.id])),
    byKey: new Map(accounts.filter((a) => a.systemKey).map((a) => [a.systemKey!, a.id])),
  };
}

export function acct(ledger: Ledger, ref: string | SystemAccountKey): string {
  const id = ledger.byCode.get(ref) ?? ledger.byKey.get(ref as SystemAccountKey);
  if (!id) throw new Error(`Ledger account not found: ${ref}`);
  return id;
}

export interface JournalInput {
  date: Date;
  memo: string;
  sourceType: JournalSource;
  sourceId?: string;
  postingKey?: string;
  lines: {
    account: string | SystemAccountKey; // chart code or system key
    debit?: Prisma.Decimal.Value;
    credit?: Prisma.Decimal.Value;
    description?: string;
    contactId?: string;
  }[];
}

/** Post one balanced entry (entry + lines in the same tx, as the DB guard requires). */
export async function postJournal(tx: Tx, ledger: Ledger, input: JournalInput): Promise<string> {
  const lines = input.lines.filter((l) => !D(l.debit ?? 0).isZero() || !D(l.credit ?? 0).isZero());
  const debit = lines.reduce((s, l) => s.plus(l.debit ?? 0), ZERO);
  const credit = lines.reduce((s, l) => s.plus(l.credit ?? 0), ZERO);
  if (!debit.equals(credit)) {
    throw new Error(`Unbalanced journal "${input.memo}": debit ${debit} != credit ${credit}`);
  }
  const entryNumber = await nextNo(tx, ledger.organizationId, 'JOURNAL');
  const base = await tx.organization.findUniqueOrThrow({
    where: { id: ledger.organizationId },
    select: { baseCurrencyCode: true },
  });
  const entry = await tx.journalEntry.create({
    data: {
      organizationId: ledger.organizationId,
      entryNumber,
      entryDate: input.date,
      memo: input.memo,
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      postingKey: input.postingKey,
      currencyCode: base.baseCurrencyCode,
      lines: {
        create: lines.map((l, i) => ({
          organizationId: ledger.organizationId,
          lineNumber: i + 1,
          accountId: acct(ledger, l.account),
          debit: D(l.debit ?? 0),
          credit: D(l.credit ?? 0),
          description: l.description,
          contactId: l.contactId,
        })),
      },
    },
  });
  return entry.id;
}

// --------------------------------------------------------------------------- documents

export interface LineInput {
  productId?: string;
  description: string;
  quantity: Prisma.Decimal.Value;
  unitPrice: Prisma.Decimal.Value;
  discountPercent?: Prisma.Decimal.Value;
  taxRateId?: string;
  taxPercent?: Prisma.Decimal.Value;
  unit?: string;
}

export function computeLine(l: LineInput) {
  const qty = D(l.quantity);
  const gross = qty.times(l.unitPrice).toDecimalPlaces(4);
  const discount = gross.times(l.discountPercent ?? 0).dividedBy(100).toDecimalPlaces(4);
  const subtotal = gross; // lineSubtotal is pre-discount, matching the schema comment
  const net = gross.minus(discount);
  const tax = net.times(l.taxPercent ?? 0).dividedBy(100).toDecimalPlaces(4);
  return { subtotal, discount, net, tax, total: net.plus(tax) };
}

export interface CreateInvoiceInput {
  organizationId: string;
  ledger: Ledger;
  contactId: string;
  issueDate: Date;
  dueDate: Date;
  currencyCode: string;
  lines: LineInput[];
  source?: 'MANUAL' | 'QUOTE' | 'RECURRING' | 'POS' | 'LICENSE_ORDER';
  warehouseId?: string;
  notes?: string;
  status?: 'DRAFT' | 'SENT' | 'VIEWED';
  recurringInvoiceId?: string;
  createdById?: string;
  withPayLink?: boolean;
}

/** Creates a posted invoice (lines, totals, journal, stock/COGS, optional pay link). */
export async function createInvoice(db: PrismaClient, input: CreateInvoiceInput) {
  return db.$transaction(async (tx) => {
    const products = await tx.product.findMany({
      where: { id: { in: input.lines.map((l) => l.productId).filter((x): x is string => !!x) } },
    });
    const pmap = new Map(products.map((p) => [p.id, p]));

    let subtotal = ZERO;
    let discountTotal = ZERO;
    let taxTotal = ZERO;
    const revenueByAccount = new Map<string, Prisma.Decimal>();
    let cogs = ZERO;

    const lineRows = input.lines.map((l, i) => {
      const c = computeLine(l);
      subtotal = subtotal.plus(c.subtotal);
      discountTotal = discountTotal.plus(c.discount);
      taxTotal = taxTotal.plus(c.tax);
      const p = l.productId ? pmap.get(l.productId) : undefined;
      const revenueAccountId = p?.incomeAccountId ?? acct(input.ledger, 'SALES_REVENUE');
      revenueByAccount.set(
        revenueAccountId,
        (revenueByAccount.get(revenueAccountId) ?? ZERO).plus(c.net),
      );
      if (p?.trackInventory) cogs = cogs.plus(D(l.quantity).times(p.costPrice));
      return {
        position: i + 1,
        productId: l.productId,
        description: l.description,
        quantity: D(l.quantity),
        unit: l.unit ?? p?.unit,
        unitPrice: D(l.unitPrice),
        unitCost: p?.trackInventory ? p.costPrice : undefined,
        discountPercent: D(l.discountPercent ?? 0),
        taxRateId: l.taxRateId,
        taxPercent: D(l.taxPercent ?? 0),
        lineSubtotal: c.subtotal,
        lineDiscount: c.discount,
        lineTax: c.tax,
        lineTotal: c.total,
      };
    });
    const total = subtotal.minus(discountTotal).plus(taxTotal);
    const number = await nextNo(tx, input.organizationId, 'INVOICE');

    const invoice = await tx.invoice.create({
      data: {
        organizationId: input.organizationId,
        number,
        contactId: input.contactId,
        status: input.status ?? 'SENT',
        source: input.source ?? 'MANUAL',
        issueDate: input.issueDate,
        dueDate: input.dueDate,
        currencyCode: input.currencyCode,
        subtotal,
        discountTotal,
        taxTotal,
        total,
        balanceDue: total,
        notes: input.notes,
        recurringInvoiceId: input.recurringInvoiceId,
        sentAt: input.status === 'DRAFT' ? undefined : input.issueDate,
        createdById: input.createdById,
        lines: { create: lineRows },
      },
    });

    const journalLines: JournalInput['lines'] = [
      {
        account: 'ACCOUNTS_RECEIVABLE',
        debit: total,
        contactId: input.contactId,
        description: `Invoice ${number}`,
      },
    ];
    for (const [accountId, amount] of revenueByAccount) {
      const code = [...input.ledger.byCode.entries()].find(([, id]) => id === accountId)![0];
      journalLines.push({ account: code, credit: amount, description: `Invoice ${number}` });
    }
    if (!taxTotal.isZero()) journalLines.push({ account: 'TAX_PAYABLE', credit: taxTotal });
    if (!cogs.isZero()) {
      journalLines.push({ account: 'COGS', debit: cogs, description: `COGS ${number}` });
      journalLines.push({ account: 'INVENTORY', credit: cogs, description: `COGS ${number}` });
    }
    const journalEntryId = await postJournal(tx, input.ledger, {
      date: input.issueDate,
      memo: `Invoice ${number}`,
      sourceType: 'INVOICE',
      sourceId: invoice.id,
      postingKey: `INVOICE:${invoice.id}:POST`,
      lines: journalLines,
    });
    await tx.invoice.update({ where: { id: invoice.id }, data: { journalEntryId } });

    // Stock out for tracked products
    if (input.warehouseId) {
      for (const l of input.lines) {
        const p = l.productId ? pmap.get(l.productId) : undefined;
        if (!p?.trackInventory) continue;
        const level = await tx.stockLevel.update({
          where: { productId_warehouseId: { productId: p.id, warehouseId: input.warehouseId } },
          data: { quantity: { decrement: D(l.quantity) } },
        });
        await tx.stockMovement.create({
          data: {
            organizationId: input.organizationId,
            productId: p.id,
            warehouseId: input.warehouseId,
            type: input.source === 'POS' ? 'POS_SALE' : 'SALE',
            quantity: D(l.quantity).negated(),
            unitCost: p.costPrice,
            totalCost: D(l.quantity).times(p.costPrice).negated(),
            balanceAfter: level.quantity,
            referenceType: 'Invoice',
            referenceId: invoice.id,
            journalEntryId,
            movedAt: input.issueDate,
          },
        });
      }
    }

    if (input.withPayLink) {
      await tx.payLink.create({
        data: { organizationId: input.organizationId, invoiceId: invoice.id, token: token() },
      });
    }
    return { ...invoice, journalEntryId };
  });
}

export interface RecordPaymentInput {
  organizationId: string;
  ledger: Ledger;
  invoiceId: string;
  bankAccountId: string; // BankAccount.id
  amount: Prisma.Decimal.Value;
  method: 'CASH' | 'BANK_TRANSFER' | 'CARD' | 'STRIPE' | 'PAYPAL' | 'LOCAL_QR' | 'E_WALLET' | 'OTHER';
  date: Date;
  reference?: string;
}

/** Records a payment, allocates it, updates invoice balances and posts Dr Bank / Cr AR. */
export async function recordPayment(db: PrismaClient, input: RecordPaymentInput) {
  return db.$transaction(async (tx) => {
    const invoice = await tx.invoice.findUniqueOrThrow({ where: { id: input.invoiceId } });
    const bank = await tx.bankAccount.findUniqueOrThrow({
      where: { id: input.bankAccountId },
      include: { account: true },
    });
    const amount = D(input.amount);
    if (amount.greaterThan(invoice.balanceDue)) throw new Error('Payment exceeds invoice balance');
    const number = await nextNo(tx, input.organizationId, 'PAYMENT');

    const journalEntryId = await postJournal(tx, input.ledger, {
      date: input.date,
      memo: `Payment ${number} for ${invoice.number}`,
      sourceType: 'PAYMENT',
      postingKey: `PAYMENT:${number}:POST`,
      lines: [
        { account: bank.account.code, debit: amount, description: `Payment ${number}` },
        {
          account: 'ACCOUNTS_RECEIVABLE',
          credit: amount,
          contactId: invoice.contactId,
          description: `Payment ${number}`,
        },
      ],
    });
    const payment = await tx.payment.create({
      data: {
        organizationId: input.organizationId,
        number,
        contactId: invoice.contactId,
        bankAccountId: input.bankAccountId,
        method: input.method,
        paymentDate: input.date,
        amount,
        currencyCode: invoice.currencyCode,
        reference: input.reference,
        journalEntryId,
        allocations: {
          create: { organizationId: input.organizationId, invoiceId: invoice.id, amount },
        },
      },
    });
    const paid = invoice.amountPaid.plus(amount);
    const balance = invoice.total.minus(paid).minus(invoice.amountCredited);
    await tx.invoice.update({
      where: { id: invoice.id },
      data: {
        amountPaid: paid,
        balanceDue: balance,
        status: balance.isZero() ? 'PAID' : 'PARTIALLY_PAID',
        paidAt: balance.isZero() ? input.date : null,
      },
    });
    return payment;
  });
}

export interface CreateBillInput {
  organizationId: string;
  ledger: Ledger;
  supplierId: string;
  billDate: Date;
  dueDate: Date;
  currencyCode: string;
  supplierInvoiceNumber?: string;
  lines: { description: string; account: string; quantity: Prisma.Decimal.Value; unitCost: Prisma.Decimal.Value; taxPercent?: Prisma.Decimal.Value }[];
}

export async function createBill(db: PrismaClient, input: CreateBillInput) {
  return db.$transaction(async (tx) => {
    let subtotal = ZERO;
    let taxTotal = ZERO;
    const rows = input.lines.map((l, i) => {
      const sub = D(l.quantity).times(l.unitCost).toDecimalPlaces(4);
      const tax = sub.times(l.taxPercent ?? 0).dividedBy(100).toDecimalPlaces(4);
      subtotal = subtotal.plus(sub);
      taxTotal = taxTotal.plus(tax);
      return {
        position: i + 1,
        accountId: acct(input.ledger, l.account),
        description: l.description,
        quantity: D(l.quantity),
        unitCost: D(l.unitCost),
        taxPercent: D(l.taxPercent ?? 0),
        lineSubtotal: sub,
        lineTax: tax,
        lineTotal: sub.plus(tax),
      };
    });
    const total = subtotal.plus(taxTotal);
    const number = await nextNo(tx, input.organizationId, 'BILL');
    const bill = await tx.bill.create({
      data: {
        organizationId: input.organizationId,
        number,
        supplierInvoiceNumber: input.supplierInvoiceNumber,
        supplierId: input.supplierId,
        status: 'OPEN',
        billDate: input.billDate,
        dueDate: input.dueDate,
        currencyCode: input.currencyCode,
        subtotal,
        taxTotal,
        total,
        balanceDue: total,
        lines: { create: rows },
      },
    });
    const journalEntryId = await postJournal(tx, input.ledger, {
      date: input.billDate,
      memo: `Bill ${number}`,
      sourceType: 'BILL',
      sourceId: bill.id,
      postingKey: `BILL:${bill.id}:POST`,
      lines: [
        ...input.lines.map((l, i) => ({
          account: l.account,
          debit: rows[i]!.lineSubtotal,
          description: l.description,
        })),
        { account: 'TAX_RECEIVABLE', debit: taxTotal },
        { account: 'ACCOUNTS_PAYABLE', credit: total, contactId: input.supplierId, description: `Bill ${number}` },
      ],
    });
    await tx.bill.update({ where: { id: bill.id }, data: { journalEntryId } });
    return bill;
  });
}
