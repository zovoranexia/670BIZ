/** Printable 80 mm receipts (self-contained HTML, no scripts). Every dynamic value is HTML-escaped. */

const esc = (v: unknown): string =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const money = (v: string | number, currency: string) => `${Number(v).toFixed(2)} ${esc(currency)}`;
/** Local wall-clock time of the organization (a till in Dili at 08:00 must not print 23:00 of the previous day). */
const dt = (d: Date | string, timeZone?: string | null) => {
  const date = new Date(d);
  try {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: timeZone || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date);
    const g = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
    return `${g('year')}-${g('month')}-${g('day')} ${g('hour')}:${g('minute')}`;
  } catch {
    return date.toISOString().replace('T', ' ').slice(0, 16);
  }
};

const METHOD_LABEL: Record<string, string> = { CASH: 'Cash', CARD: 'Card', LOCAL_QR: 'QR payment', E_WALLET: 'E-wallet', BANK_TRANSFER: 'Bank transfer', OTHER: 'Other' };

const STYLE = `
@page { size: 80mm auto; margin: 0 }
* { box-sizing: border-box }
body { margin: 0; padding: 4mm; width: 80mm; font: 12px/1.35 ui-monospace, 'Courier New', monospace; color: #000; background: #fff }
h1 { font-size: 14px; margin: 0 0 2px; text-align: center }
.c { text-align: center } .r { text-align: right }
.muted { color: #333; font-size: 11px }
hr { border: 0; border-top: 1px dashed #000; margin: 6px 0 }
table { width: 100%; border-collapse: collapse }
td { vertical-align: top; padding: 1px 0 }
td.n { text-align: right; white-space: nowrap; padding-left: 6px }
.tot td { font-weight: bold; font-size: 13px }
@media print { body { padding: 2mm } }
`;

export interface ReceiptSale {
  number: string;
  issueDate: string | Date;
  createdAt: string | Date;
  currencyCode: string;
  org: { name: string; legalName?: string | null; taxId?: string | null; addressLine1?: string | null; city?: string | null; phone?: string | null; timezone?: string | null };
  register: { name: string; code: string; receiptHeader: string | null; receiptFooter: string | null } | null;
  cashierName: string | null;
  customerName: string | null;
  isWalkIn: boolean;
  lines: { description: string; quantity: string; unitPrice: string; discountPercent: string; lineTotal: string; lineDiscount: string }[];
  subtotal: string;
  discountTotal: string;
  taxTotal: string;
  total: string;
  payments: { method: string; amount: string; reference: string | null; tendered?: string; change?: string }[];
  tenderedTotal: string;
  changeDue: string;
}

function head(s: { org: ReceiptSale['org']; register: ReceiptSale['register'] }) {
  const addr = [s.org.addressLine1, s.org.city].filter(Boolean).map(esc).join(', ');
  return `<h1>${esc(s.org.legalName || s.org.name)}</h1>
${addr ? `<div class="c muted">${addr}</div>` : ''}
${s.org.phone ? `<div class="c muted">${esc(s.org.phone)}</div>` : ''}
${s.org.taxId ? `<div class="c muted">Tax ID ${esc(s.org.taxId)}</div>` : ''}
${s.register?.receiptHeader ? `<div class="c muted">${esc(s.register.receiptHeader).replace(/\n/g, '<br>')}</div>` : ''}`;
}

export function renderSaleReceipt(s: ReceiptSale): string {
  const cur = s.currencyCode;
  const lines = s.lines
    .map((l) => `<tr><td colspan="2">${esc(l.description)}</td></tr>
<tr><td class="muted">${esc(Number(l.quantity))} x ${money(l.unitPrice, cur)}${Number(l.discountPercent) > 0 ? ` (-${esc(Number(l.discountPercent))}%)` : ''}</td><td class="n">${money(Number(l.lineTotal), cur)}</td></tr>`)
    .join('');
  const pays = s.payments
    .map((p) => `<tr><td>${esc(METHOD_LABEL[p.method] ?? p.method)}${p.reference ? ` <span class="muted">${esc(p.reference)}</span>` : ''}</td><td class="n">${money(p.tendered ?? p.amount, cur)}</td></tr>`)
    .join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Receipt ${esc(s.number)}</title><style>${STYLE}</style></head><body>
${head(s)}
<hr>
<table><tr><td>Receipt</td><td class="n">${esc(s.number)}</td></tr>
<tr><td>Date</td><td class="n">${esc(dt(s.createdAt, s.org.timezone))}</td></tr>
${s.register ? `<tr><td>Register</td><td class="n">${esc(s.register.name)}</td></tr>` : ''}
${s.cashierName ? `<tr><td>Cashier</td><td class="n">${esc(s.cashierName)}</td></tr>` : ''}
${s.customerName && !s.isWalkIn ? `<tr><td>Customer</td><td class="n">${esc(s.customerName)}</td></tr>` : ''}</table>
<hr>
<table>${lines}</table>
<hr>
<table>
<tr><td>Subtotal</td><td class="n">${money(s.subtotal, cur)}</td></tr>
${Number(s.discountTotal) > 0 ? `<tr><td>Discount</td><td class="n">-${money(s.discountTotal, cur)}</td></tr>` : ''}
${Number(s.taxTotal) > 0 ? `<tr><td>Tax</td><td class="n">${money(s.taxTotal, cur)}</td></tr>` : ''}
<tr class="tot"><td>TOTAL</td><td class="n">${money(s.total, cur)}</td></tr>
</table>
<hr>
<table>${pays}
${Number(s.changeDue) > 0 ? `<tr><td>Change</td><td class="n">${money(s.changeDue, cur)}</td></tr>` : ''}</table>
${s.register?.receiptFooter ? `<hr><div class="c muted">${esc(s.register.receiptFooter).replace(/\n/g, '<br>')}</div>` : ''}
<hr><div class="c muted">Thank you</div>
</body></html>`;
}

export interface ReceiptReturn {
  number: string;
  originalNumber: string;
  createdAt: string | Date;
  currencyCode: string;
  org: ReceiptSale['org'];
  register: ReceiptSale['register'];
  cashierName: string | null;
  reason: string | null;
  lines: { description: string; quantity: string; lineTotal: string }[];
  subtotal: string;
  taxTotal: string;
  total: string;
  refunds: { method: string; amount: string }[];
}

export function renderReturnReceipt(r: ReceiptReturn): string {
  const cur = r.currencyCode;
  const lines = r.lines.map((l) => `<tr><td>${esc(Number(l.quantity))} x ${esc(l.description)}</td><td class="n">${money(Number(l.lineTotal), cur)}</td></tr>`).join('');
  const refunds = r.refunds.map((p) => `<tr><td>Refunded: ${esc(METHOD_LABEL[p.method] ?? p.method)}</td><td class="n">${money(p.amount, cur)}</td></tr>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Return ${esc(r.number)}</title><style>${STYLE}</style></head><body>
${head(r)}
<hr><div class="c"><strong>RETURN / CREDIT NOTE</strong></div>
<table><tr><td>Credit note</td><td class="n">${esc(r.number)}</td></tr>
<tr><td>Original sale</td><td class="n">${esc(r.originalNumber)}</td></tr>
<tr><td>Date</td><td class="n">${esc(dt(r.createdAt, r.org.timezone))}</td></tr>
${r.cashierName ? `<tr><td>Cashier</td><td class="n">${esc(r.cashierName)}</td></tr>` : ''}</table>
${r.reason ? `<div class="muted">Reason: ${esc(r.reason)}</div>` : ''}
<hr><table>${lines}</table><hr>
<table>
<tr><td>Subtotal</td><td class="n">${money(r.subtotal, cur)}</td></tr>
${Number(r.taxTotal) > 0 ? `<tr><td>Tax</td><td class="n">${money(r.taxTotal, cur)}</td></tr>` : ''}
<tr class="tot"><td>TOTAL</td><td class="n">${money(r.total, cur)}</td></tr>
${refunds}
</table>
${r.register?.receiptFooter ? `<hr><div class="c muted">${esc(r.register.receiptFooter).replace(/\n/g, '<br>')}</div>` : ''}
</body></html>`;
}
