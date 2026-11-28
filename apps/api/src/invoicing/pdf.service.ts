import { createElement as h } from 'react';
import { Document, Page, StyleSheet, Text, View, renderToBuffer } from '@react-pdf/renderer';
import { Injectable } from '@nestjs/common';
import { notFound } from '../common/errors.js';
import { PrismaService } from '../prisma/prisma.service.js';

const BRAND = '#0B4F5C';
const ACCENT = '#E6511A';
const s = StyleSheet.create({
  page: { padding: 40, fontSize: 10, fontFamily: 'Helvetica', color: '#0B1F24' },
  header: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 24 },
  brand: { fontSize: 22, fontFamily: 'Helvetica-Bold', color: BRAND },
  title: { fontSize: 18, fontFamily: 'Helvetica-Bold', color: ACCENT, textAlign: 'right' },
  muted: { color: '#4B6670' },
  box: { marginBottom: 16 },
  tableHead: { flexDirection: 'row', backgroundColor: BRAND, color: '#fff', padding: 6, fontFamily: 'Helvetica-Bold' },
  row: { flexDirection: 'row', padding: 6, borderBottomWidth: 0.5, borderBottomColor: '#D5E0E3' },
  cDesc: { flex: 4 }, cQty: { flex: 1, textAlign: 'right' }, cPrice: { flex: 1.4, textAlign: 'right' }, cTax: { flex: 1, textAlign: 'right' }, cTotal: { flex: 1.4, textAlign: 'right' },
  totals: { marginTop: 12, alignSelf: 'flex-end', width: 220 },
  totalRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 2 },
  grand: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 6, borderTopWidth: 1, borderTopColor: BRAND, fontFamily: 'Helvetica-Bold', fontSize: 12 },
  footer: { position: 'absolute', bottom: 28, left: 40, right: 40, textAlign: 'center', color: '#4B6670', fontSize: 8 },
});

const money = (v: { toFixed(n: number): string } | string | number, cur: string) => `${Number(String(v)).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${cur}`;

/** Server-side invoice PDF (react-pdf). Rendering is CPU-heavy, so heavy callers go through the `pdf` BullMQ queue. */
@Injectable()
export class PdfService {
  constructor(private readonly prisma: PrismaService) {}

  async invoicePdf(organizationId: string, invoiceId: string): Promise<{ buffer: Buffer; filename: string }> {
    const inv = await this.prisma.invoice.findFirst({
      where: { id: invoiceId, organizationId },
      include: { lines: { orderBy: { position: 'asc' } }, contact: true, organization: true },
    });
    if (!inv) throw notFound('Invoice');
    const cur = inv.currencyCode;
    const o = inv.organization;
    const doc = h(
      Document,
      { title: `Invoice ${inv.number}`, author: o.name },
      h(
        Page,
        { size: 'A4', style: s.page },
        h(View, { style: s.header },
          h(View, null, h(Text, { style: s.brand }, o.name), h(Text, { style: s.muted }, [o.addressLine1, o.city, o.country].filter(Boolean).join(', ')), o.taxId ? h(Text, { style: s.muted }, `Tax ID: ${o.taxId}`) : null),
          h(View, null, h(Text, { style: s.title }, inv.status === 'DRAFT' ? 'DRAFT INVOICE' : 'INVOICE'), h(Text, { style: { textAlign: 'right' } }, inv.number), h(Text, { style: [s.muted, { textAlign: 'right' }] }, `Issued ${inv.issueDate.toISOString().slice(0, 10)}`), h(Text, { style: [s.muted, { textAlign: 'right' }] }, `Due ${inv.dueDate.toISOString().slice(0, 10)}`)),
        ),
        h(View, { style: s.box }, h(Text, { style: s.muted }, 'Bill to'), h(Text, { style: { fontFamily: 'Helvetica-Bold' } }, inv.contact.name), inv.contact.email ? h(Text, null, inv.contact.email) : null, inv.reference ? h(Text, { style: s.muted }, `Reference: ${inv.reference}`) : null),
        h(View, { style: s.tableHead }, h(Text, { style: s.cDesc }, 'Description'), h(Text, { style: s.cQty }, 'Qty'), h(Text, { style: s.cPrice }, 'Unit price'), h(Text, { style: s.cTax }, 'Tax'), h(Text, { style: s.cTotal }, 'Total')),
        ...inv.lines.map((l) => h(View, { key: l.id, style: s.row, wrap: false }, h(Text, { style: s.cDesc }, l.description), h(Text, { style: s.cQty }, Number(l.quantity.toString()).toString()), h(Text, { style: s.cPrice }, money(l.unitPrice, cur)), h(Text, { style: s.cTax }, `${Number(l.taxPercent.toString())}%`), h(Text, { style: s.cTotal }, money(l.lineTotal, cur)))),
        h(View, { style: s.totals },
          h(View, { style: s.totalRow }, h(Text, null, 'Subtotal'), h(Text, null, money(inv.subtotal, cur))),
          Number(inv.discountTotal) ? h(View, { style: s.totalRow }, h(Text, null, 'Discount'), h(Text, null, `-${money(inv.discountTotal, cur)}`)) : null,
          h(View, { style: s.totalRow }, h(Text, null, 'Tax'), h(Text, null, money(inv.taxTotal, cur))),
          Number(inv.shippingAmount) ? h(View, { style: s.totalRow }, h(Text, null, 'Shipping'), h(Text, null, money(inv.shippingAmount, cur))) : null,
          h(View, { style: s.grand }, h(Text, null, 'Total'), h(Text, null, money(inv.total, cur))),
          Number(inv.amountPaid) ? h(View, { style: s.totalRow }, h(Text, null, 'Paid'), h(Text, null, `-${money(inv.amountPaid, cur)}`)) : null,
          h(View, { style: [s.totalRow, { fontFamily: 'Helvetica-Bold' }] }, h(Text, null, 'Balance due'), h(Text, null, money(inv.balanceDue, cur))),
        ),
        inv.notes ? h(View, { style: { marginTop: 18 } }, h(Text, { style: s.muted }, 'Notes'), h(Text, null, inv.notes)) : null,
        inv.terms ? h(View, { style: { marginTop: 10 } }, h(Text, { style: s.muted }, 'Terms'), h(Text, null, inv.terms)) : null,
        h(Text, { style: s.footer, fixed: true }, o.invoiceFooter ?? `${o.name}`),
      ),
    );
    const buffer = await renderToBuffer(doc as never);
    return { buffer, filename: `${inv.number}.pdf` };
  }
}
