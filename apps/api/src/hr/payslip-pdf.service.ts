import { createElement as h } from 'react';
import { Document, Page, StyleSheet, Text, View, renderToBuffer } from '@react-pdf/renderer';
import { Injectable } from '@nestjs/common';
import { notFound } from '../common/errors.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ymdReq } from './hr-common.js';

const BRAND = '#0B4F5C';
const s = StyleSheet.create({
  page: { padding: 40, fontSize: 10, fontFamily: 'Helvetica', color: '#0B1F24' },
  header: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 20 },
  brand: { fontSize: 20, fontFamily: 'Helvetica-Bold', color: BRAND },
  title: { fontSize: 16, fontFamily: 'Helvetica-Bold', textAlign: 'right' },
  muted: { color: '#4B6670' },
  meta: { flexDirection: 'row', marginBottom: 14 },
  metaCol: { flex: 1 },
  tableHead: { flexDirection: 'row', backgroundColor: BRAND, color: '#fff', padding: 6, fontFamily: 'Helvetica-Bold', marginTop: 10 },
  row: { flexDirection: 'row', padding: 6, borderBottomWidth: 0.5, borderBottomColor: '#D5E0E3' },
  cName: { flex: 4 },
  cAmt: { flex: 1.5, textAlign: 'right' },
  total: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 3 },
  net: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 6, marginTop: 6, borderTopWidth: 1, borderTopColor: BRAND, fontFamily: 'Helvetica-Bold', fontSize: 13 },
  footer: { position: 'absolute', bottom: 28, left: 40, right: 40, textAlign: 'center', color: '#4B6670', fontSize: 8 },
});
const money = (v: { toString(): string } | string, cur: string) => `${Number(String(v)).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${cur}`;

/** Payslip PDF (react-pdf). Callers authorise first; this only renders. */
@Injectable()
export class PayslipPdfService {
  constructor(private readonly prisma: PrismaService) {}

  async render(organizationId: string, payslipId: string): Promise<{ buffer: Buffer; filename: string }> {
    const p = await this.prisma.payslip.findFirst({
      where: { id: payslipId, organizationId },
      include: { items: { orderBy: { id: 'asc' } }, employee: { include: { department: true } }, run: true, organization: true },
    });
    if (!p) throw notFound('Payslip');
    const cur = p.run.currencyCode;
    const earn = p.items.filter((i) => i.type === 'EARNING');
    const ded = p.items.filter((i) => i.type === 'DEDUCTION');
    const er = p.items.filter((i) => i.type === 'EMPLOYER_CONTRIBUTION');
    const lines = (rows: typeof p.items) => rows.map((i) => h(View, { key: i.id, style: s.row, wrap: false }, h(Text, { style: s.cName }, i.name), h(Text, { style: s.cAmt }, money(i.amount, cur))));
    const head = (label: string) => h(View, { style: s.tableHead }, h(Text, { style: s.cName }, label), h(Text, { style: s.cAmt }, 'Amount'));
    const doc = h(
      Document,
      { title: `Payslip ${p.number}`, author: p.organization.name },
      h(
        Page,
        { size: 'A4', style: s.page },
        h(View, { style: s.header }, h(View, null, h(Text, { style: s.brand }, p.organization.name), h(Text, { style: s.muted }, [p.organization.addressLine1, p.organization.city, p.organization.country].filter(Boolean).join(', '))), h(View, null, h(Text, { style: s.title }, 'PAYSLIP'), h(Text, { style: { textAlign: 'right' } }, p.number), p.status === 'DRAFT' ? h(Text, { style: [s.muted, { textAlign: 'right' }] }, 'DRAFT: not final') : null)),
        h(View, { style: s.meta },
          h(View, { style: s.metaCol }, h(Text, { style: s.muted }, 'Employee'), h(Text, { style: { fontFamily: 'Helvetica-Bold' } }, `${p.employee.firstName} ${p.employee.lastName}`), h(Text, null, p.employee.employeeNo), p.employee.jobTitle ? h(Text, null, p.employee.jobTitle) : null, p.employee.department ? h(Text, null, p.employee.department.name) : null),
          h(View, { style: s.metaCol }, h(Text, { style: s.muted }, 'Pay period'), h(Text, null, `${ymdReq(p.run.periodStart)} to ${ymdReq(p.run.periodEnd)}`), h(Text, { style: s.muted }, 'Pay date'), h(Text, null, ymdReq(p.run.payDate)), p.workedDays !== null ? h(Text, { style: s.muted }, `Paid days: ${Number(p.workedDays.toString()).toFixed(2)}`) : null)),
        head('Earnings'),
        ...lines(earn),
        h(View, { style: [s.total, { marginTop: 4 }] }, h(Text, { style: { fontFamily: 'Helvetica-Bold' } }, 'Gross pay'), h(Text, { style: { fontFamily: 'Helvetica-Bold' } }, money(p.grossPay, cur))),
        ded.length ? head('Deductions') : null,
        ...lines(ded),
        h(View, { style: s.net }, h(Text, null, 'Net pay'), h(Text, null, money(p.netPay, cur))),
        er.length ? h(View, { style: { marginTop: 18 } }, h(Text, { style: s.muted }, 'Employer contributions (not deducted from your pay)'), ...er.map((i) => h(View, { key: i.id, style: s.total }, h(Text, null, i.name), h(Text, null, money(i.amount, cur))))) : null,
        h(Text, { style: s.footer, fixed: true }, `${p.organization.name} · Confidential payslip ${p.number}`),
      ),
    );
    const buffer = await renderToBuffer(doc as never);
    return { buffer, filename: `${p.number}.pdf` };
  }
}
