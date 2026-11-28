/**
 * Client Hub data layer: typed wrappers over the real /api/client-hub/* endpoints.
 *
 * Shapes mirror apps/api/src/licensing/client-hub.service.ts. Money and decimal columns
 * (invoice totals, hosting fee, uptime and resource percentages) arrive as exact decimal
 * STRINGS and are only converted for display; dates arrive as ISO strings.
 */
import { api, ApiError, getAccessToken, refreshSession } from './http';

export type LicenseStatus = 'PENDING' | 'ACTIVE' | 'SUSPENDED' | 'EXPIRED' | 'REVOKED';
export type Environment = 'PRODUCTION' | 'STAGING' | 'DEVELOPMENT';
export type ArtifactKind = 'SOURCE_ARCHIVE' | 'DOCKER_BUNDLE' | 'MIGRATION_SCRIPTS' | 'DOCUMENTATION';
export type InstanceStatus = 'PROVISIONING' | 'ONLINE' | 'DEGRADED' | 'OFFLINE' | 'MAINTENANCE' | 'DECOMMISSIONED';
export type HostingStatus = 'PROVISIONING' | 'ACTIVE' | 'PAST_DUE' | 'SUSPENDED' | 'CANCELLED';
export type InvoiceStatus = 'DRAFT' | 'SENT' | 'VIEWED' | 'PARTIALLY_PAID' | 'PAID' | 'OVERDUE' | 'VOID';
export type TicketStatus = 'OPEN' | 'PENDING' | 'IN_PROGRESS' | 'ON_HOLD' | 'RESOLVED' | 'CLOSED';
export type TicketPriority = 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';

export interface Paged<T> {
  items: T[];
  meta: { page: number; pageSize: number; total: number; totalPages: number };
}

export interface HubOverview {
  contacts: { id: string; name: string }[];
  licenses: { total: number; active: number; updatesExpiringSoon: number; updatesExpired: number };
  activations: { active: number };
  hosting: { total: number; needingAttention: number };
  tickets: { open: number };
  invoices: { unpaidCount: number; unpaidAmount: string };
  latestRelease: { version: string; publishedAt: string } | null;
}

export interface Activation {
  id: string;
  domain: string;
  environment: Environment;
  appVersion: string | null;
  activatedAt: string;
  lastCheckInAt: string | null;
}
export interface License {
  id: string;
  key: string;
  status: LicenseStatus;
  issuedAt: string;
  updatesUntil: string;
  supportUntil: string;
  maxInstallations: number;
  maxUsers: number | null;
  whiteLabel: boolean;
  lastCheckInAt: string | null;
  updatesActive: boolean;
  supportActive: boolean;
  /** Active PRODUCTION activations: this is what counts against `maxInstallations`. */
  activeInstallations: number;
  plan: { key: string; name: string; model: 'PERPETUAL_LICENSE' | 'MANAGED_HYBRID'; includesSourceCode: boolean };
  /** Active activations only. */
  activations: Activation[];
}

export interface ReleaseArtifact {
  id: string;
  kind: ArtifactKind;
  filename: string;
  sizeBytes: number;
  sha256: string;
}
export interface Release {
  id: string;
  version: string;
  channel: 'STABLE' | 'BETA';
  title: string | null;
  releaseNotes: string | null;
  requirements: Record<string, string> | null;
  publishedAt: string;
  /** Server-side entitlement verdict: published on or before the best active license's updatesUntil. */
  downloadable: boolean;
  artifacts: ReleaseArtifact[];
}
export interface ReleaseList {
  updatesUntil: string | null;
  items: Release[];
}

export interface Backup {
  id: string;
  status: 'SUCCESS' | 'FAILED';
  takenAt: string;
  sizeBytes: number | null;
  retentionUntil: string | null;
}
export interface HostedInstance {
  id: string;
  name: string;
  domain: string | null;
  region: string | null;
  status: InstanceStatus;
  appVersion: string | null;
  lastHealthCheckAt: string | null;
  uptimePercent30d: string | null;
  lastBackupAt: string | null;
  sslExpiresAt: string | null;
  diskUsagePercent: string | null;
  cpuPercent: string | null;
  memoryPercent: string | null;
  backups: Backup[];
}
export interface HostingSubscription {
  id: string;
  number: string;
  status: HostingStatus;
  billingInterval: 'MONTHLY' | 'ANNUAL';
  amount: string;
  currencyCode: string;
  currentPeriodStart: string;
  currentPeriodEnd: string;
  cancelAtPeriodEnd: boolean;
  slaTier: string | null;
  customDomain: string | null;
  plan: { key: string; name: string };
  instance: HostedInstance | null;
}

export interface HubInvoice {
  id: string;
  number: string;
  status: InvoiceStatus;
  issueDate: string;
  dueDate: string;
  currencyCode: string;
  reference: string | null;
  total: string;
  amountPaid: string;
  balanceDue: string;
}
export interface HubInvoiceDetail extends HubInvoice {
  payUrl: string | null;
  payLink: { token: string } | null;
}

export interface HubTicket {
  id: string;
  number: string;
  subject: string;
  status: TicketStatus;
  priority: TicketPriority;
  licenseId: string | null;
  hostingSubscriptionId: string | null;
  createdAt: string;
  lastActivityAt: string;
}
export interface NewTicket {
  subject: string;
  message: string;
  priority: TicketPriority;
  licenseId?: string;
  hostingSubscriptionId?: string;
}

const BASE = '/client-hub';
const PAGE = '?pageSize=100';

export const hubApi = {
  overview: () => api<HubOverview>(`${BASE}/overview`),
  licenses: async () => (await api<Paged<License>>(`${BASE}/licenses${PAGE}`)).items,
  bindDomain: (licenseId: string, domain: string) =>
    api<Activation>(`${BASE}/licenses/${encodeURIComponent(licenseId)}/activations`, { method: 'POST', body: { domain, environment: 'PRODUCTION' } }),
  unbindDomain: (licenseId: string, activationId: string) =>
    api(`${BASE}/licenses/${encodeURIComponent(licenseId)}/activations/${encodeURIComponent(activationId)}`, { method: 'DELETE' }),
  /** Starts (or resumes) a 12-month updates and support renewal. Pay at /pay/<payToken>. */
  renewLicense: (licenseId: string) =>
    api<{ orderNumber: string; invoiceNumber: string; payToken: string }>(`${BASE}/licenses/${encodeURIComponent(licenseId)}/renew`, { method: 'POST' }),
  releases: () => api<ReleaseList>(`${BASE}/releases`),
  hosting: async () => (await api<{ items: HostingSubscription[] }>(`${BASE}/hosting`)).items,
  invoices: async () => (await api<Paged<HubInvoice>>(`${BASE}/invoices${PAGE}`)).items,
  invoice: (id: string) => api<HubInvoiceDetail>(`${BASE}/invoices/${encodeURIComponent(id)}`),
  tickets: async () => (await api<Paged<HubTicket>>(`${BASE}/tickets${PAGE}`)).items,
  createTicket: (body: NewTicket) => api<HubTicket>(`${BASE}/tickets`, { method: 'POST', body }),
};

// ------------------------------------------------------------------ binary downloads

/**
 * GET a binary endpoint as a Blob. Unlike api() this does not JSON-parse the success body.
 * Sends the bearer token (the release download requires the Authorization header, so a plain
 * <a href> cannot be used) and refreshes once on 401, like api().
 */
export async function apiBlob(path: string, opts: { auth?: boolean } = {}): Promise<Blob> {
  const { auth = true } = opts;
  const send = () => {
    const token = getAccessToken();
    return fetch(`/api${path}`, { credentials: 'include', headers: auth && token ? { Authorization: `Bearer ${token}` } : {} });
  };
  let res: Response;
  try {
    res = await send();
    if (res.status === 401 && auth && (await refreshSession())) res = await send();
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Network error');
  }
  if (!res.ok) {
    let b: { code?: string; message?: string; details?: unknown } = {};
    try {
      b = (await res.json()) as typeof b;
    } catch {
      /* non-JSON error body */
    }
    throw new ApiError(res.status, b.code ?? `HTTP_${res.status}`, b.message ?? res.statusText, b.details);
  }
  return res.blob();
}

/** Save a Blob through a temporary object URL (revoked shortly after the click). */
export function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export const downloadArtifact = async (releaseId: string, artifactId: string, filename: string) => {
  const blob = await apiBlob(`${BASE}/releases/${encodeURIComponent(releaseId)}/artifacts/${encodeURIComponent(artifactId)}/download`);
  saveBlob(blob, filename);
};

/**
 * Invoice PDF for a client. The staff endpoint (GET /api/invoices/:id/pdf) needs `invoice:read`,
 * which the CLIENT role does not have, so the hub uses the public pay-link PDF: the invoice
 * detail endpoint hands back the invoice's pay token.
 */
export async function downloadInvoicePdf(invoice: { id: string; number: string }) {
  const token = (await hubApi.invoice(invoice.id)).payLink?.token;
  if (!token) throw new ApiError(404, 'NO_PAY_LINK', 'No pay link');
  saveBlob(await apiBlob(`/public/pay/${encodeURIComponent(token)}/pdf`, { auth: false }), `${invoice.number}.pdf`);
}

// ------------------------------------------------------------------ helpers

/** Plain-text release notes -> list lines (strips markdown headings, bullets and numbering). */
export const noteLines = (notes: string | null | undefined): string[] =>
  (notes ?? '')
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+)/, '').trim())
    .filter(Boolean);

/** Decimal string -> number for display meters only (never for money arithmetic). */
export const pct = (v: string | null | undefined): number | null => (v === null || v === undefined ? null : Number(v));

export const bytesToMb = (n: number) => n / 1_048_576;
