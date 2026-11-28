'use client';

import { useParams } from 'next/navigation';
import { ApiError, api, getAccessToken, refreshSession } from '@/lib/http';

/** Shapes returned by `apps/api/src/portal/*`. Money is a 4-dp decimal string, business dates are YYYY-MM-DD. */

export interface PortalBranding {
  name: string;
  slug: string;
  logoUrl: string | null;
  brandPrimaryHex: string | null;
  brandAccentHex: string | null;
  defaultLocale: string;
  portalEnabled: boolean;
}

export interface PortalMe {
  user: { id: string; name: string; email: string; locale: string };
  contacts: { id: string; name: string; email: string | null; phone: string | null; code: string | null }[];
  organization: { name: string; slug: string; logoUrl: string | null; brandPrimaryHex: string | null; brandAccentHex: string | null; baseCurrencyCode: string; defaultLocale: string; email: string | null; phone: string | null };
  permissions: string[];
}

export interface InvoiceRow {
  id: string;
  number: string;
  status: string;
  issueDate: string | null;
  dueDate: string | null;
  currencyCode: string;
  total: string;
  amountPaid: string;
  balanceDue: string;
  reference: string | null;
  overdue: boolean;
  payable: boolean;
}

export interface DocLine {
  position: number;
  description: string;
  quantity: string;
  unit: string | null;
  unitPrice: string;
  discountPercent: string;
  taxPercent: string;
  lineSubtotal: string;
  lineDiscount: string;
  lineTax: string;
  lineTotal: string;
}

export interface InvoiceDetail extends InvoiceRow {
  contact: { id: string; name: string };
  subtotal: string;
  discountTotal: string;
  taxTotal: string;
  shippingAmount: string;
  amountCredited: string;
  notes: string | null;
  terms: string | null;
  sentAt: string | null;
  paidAt: string | null;
  lines: DocLine[];
  payments: { number: string; method: string; date: string | null; amount: string }[];
  payToken: string | null;
}

export interface QuoteRow {
  id: string;
  number: string;
  status: string;
  issueDate: string | null;
  expiryDate: string | null;
  currencyCode: string;
  total: string;
  reference: string | null;
  sentAt: string | null;
  acceptedAt: string | null;
  declinedAt: string | null;
  canRespond: boolean;
}

export interface QuoteDetail extends QuoteRow {
  subtotal: string;
  discountTotal: string;
  taxTotal: string;
  notes: string | null;
  terms: string | null;
  lines: DocLine[];
}

export interface DashboardData {
  currency: string;
  balances: { currencyCode: string; amount: string; invoices: number }[];
  overdue: { currencyCode: string; amount: string; invoices: number }[];
  openInvoices: number;
  overdueInvoices: number;
  openQuotes: number;
  openTickets: number;
  recentInvoices: InvoiceRow[];
}

export interface StatementData {
  currency: string;
  contact: { id: string; name: string };
  from: string;
  to: string;
  openingBalance: string;
  lines: { entryNumber: string; date: string; memo: string | null; source: string; debit: string; credit: string; balance: string }[];
  closingBalance: string;
}

export interface TicketRow {
  id: string;
  number: string;
  subject: string;
  status: string;
  priority: string;
  contactId: string | null;
  createdAt: string;
  lastActivityAt: string;
}

export interface TicketDetail extends TicketRow {
  messages: { id: string; authorType: 'AGENT' | 'CONTACT' | 'SYSTEM'; body: string; createdAt: string }[];
}

/** The organization slug of the current /portal/[org]/... route. */
export function usePortalSlug(): string {
  const params = useParams<{ org: string }>();
  return decodeURIComponent(params.org);
}

/** Locale-aware app path inside the portal, e.g. `portalPath('acme', '/invoices')`. */
export const portalPath = (slug: string, sub = '') => `/portal/${encodeURIComponent(slug)}${sub}`;

export function usePortalPath() {
  const slug = usePortalSlug();
  return (sub = '') => portalPath(slug, sub);
}

/** Query-key resource for TanStack: every portal query lives under ['bo', 'portal', ...] so mutations can invalidate by prefix. */
export const PORTAL = 'portal';

export const fetchBranding = (slug: string) => api<PortalBranding>(`/public/portal/${encodeURIComponent(slug)}`, { auth: false });

/** Downloads a binary endpoint with the bearer token (refreshing once on 401) and hands the browser a Blob. */
export async function downloadPortalFile(path: string, filename: string): Promise<void> {
  const send = () =>
    fetch(`/api${path}`, { credentials: 'include', headers: getAccessToken() ? { Authorization: `Bearer ${getAccessToken()}` } : {} });
  let res = await send().catch(() => {
    throw new ApiError(0, 'NETWORK_ERROR', 'Network error');
  });
  if (res.status === 401 && (await refreshSession())) {
    res = await send().catch(() => {
      throw new ApiError(0, 'NETWORK_ERROR', 'Network error');
    });
  }
  if (!res.ok) {
    let code = `HTTP_${res.status}`;
    let message = res.statusText;
    try {
      const body = (await res.json()) as { code?: string; message?: string };
      code = body.code ?? code;
      message = body.message ?? message;
    } catch {
      /* not JSON */
    }
    throw new ApiError(res.status, code, message);
  }
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
