export const ORDER_STATUSES = ['PENDING_PAYMENT', 'PAID', 'PROVISIONING', 'ACTIVE', 'CANCELLED', 'REFUNDED', 'FAILED'] as const;
export const ORDER_KINDS = ['NEW', 'RENEWAL', 'UPGRADE', 'ADDON'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];
export type OrderKind = (typeof ORDER_KINDS)[number];

export const ORDER_TONE: Record<OrderStatus, 'success' | 'warning' | 'danger' | 'info' | 'neutral'> = {
  PENDING_PAYMENT: 'warning',
  PAID: 'success',
  PROVISIONING: 'info',
  ACTIVE: 'success',
  CANCELLED: 'danger',
  REFUNDED: 'neutral',
  FAILED: 'danger',
};

export interface OrderMeta {
  company?: string;
  contactName?: string;
  phone?: string;
  country?: string;
  taxId?: string;
  domain?: string;
  paymentMethod?: string;
  locale?: string;
  userCount?: number;
  notes?: string;
}

/** GET /licensing/orders */
export interface OrderRow {
  id: string;
  number: string;
  kind: OrderKind;
  model: 'PERPETUAL_LICENSE' | 'MANAGED_HYBRID';
  status: OrderStatus;
  contactId: string;
  planId: string;
  billingInterval: 'MONTHLY' | 'ANNUAL' | null;
  currencyCode: string;
  subtotal: string;
  discountTotal: string;
  taxTotal: string;
  total: string;
  promoCode: string | null;
  invoiceId: string | null;
  projectId: string | null;
  paidAt: string | null;
  provisionedAt: string | null;
  createdAt: string;
  contact: { id: string; name: string; email: string | null };
  plan: { key: string; name: string; model?: string };
  invoice: { id: string; number: string; status: string; total: string; balanceDue?: string } | null;
  checkout: OrderMeta;
}

/** GET /licensing/orders/:id */
export interface OrderDetail extends OrderRow {
  items: { id: string; kind: string; description: string; quantity: string; unitAmount: string; total: string; addon: { key: string; name: string } | null }[];
  project: { id: string; code: string; name: string; status: string } | null;
  issuedLicenses: { id: string; key: string; status: string; updatesUntil: string }[];
  hosting: { id: string; number: string; status: string }[];
}

export const INVOICE_STATUSES = ['DRAFT', 'SENT', 'VIEWED', 'PARTIALLY_PAID', 'PAID', 'OVERDUE', 'VOID'] as const;
