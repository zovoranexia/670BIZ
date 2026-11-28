export const LICENSE_STATUSES = ['PENDING', 'ACTIVE', 'SUSPENDED', 'EXPIRED', 'REVOKED'] as const;
export type LicenseStatus = (typeof LICENSE_STATUSES)[number];

export const LICENSE_TONE: Record<LicenseStatus, 'success' | 'warning' | 'danger' | 'info' | 'neutral'> = {
  PENDING: 'info',
  ACTIVE: 'success',
  SUSPENDED: 'warning',
  EXPIRED: 'neutral',
  REVOKED: 'danger',
};

/** GET /licensing/licenses */
export interface LicenseRow {
  id: string;
  key: string;
  status: LicenseStatus;
  issuedAt: string;
  updatesUntil: string;
  supportUntil: string;
  maxInstallations: number;
  lastCheckInAt: string | null;
  contact: { id: string; name: string; email: string | null };
  plan: { key: string; name: string };
  activeActivations: number;
}

export interface Activation {
  id: string;
  domain: string;
  environment: 'PRODUCTION' | 'STAGING' | 'DEVELOPMENT';
  installationId: string | null;
  ipAddress: string | null;
  appVersion: string | null;
  status: 'ACTIVE' | 'DEACTIVATED';
  activatedAt: string;
  lastCheckInAt: string | null;
  deactivatedAt: string | null;
}

/** GET /licensing/licenses/:id (the HMAC signature is intentionally not modelled: it is never shown). */
export interface LicenseDetail {
  id: string;
  key: string;
  status: LicenseStatus;
  issuedAt: string;
  updatesUntil: string;
  supportUntil: string;
  maxInstallations: number;
  maxUsers: number | null;
  whiteLabel: boolean;
  revokedAt: string | null;
  revokedReason: string | null;
  lastCheckInAt: string | null;
  notes: string | null;
  contact: { id: string; name: string; email: string | null };
  plan: { key: string; name: string; model: string };
  originOrder: { id: string; number: string } | null;
  activations: Activation[];
  _count: { downloads: number };
}

/** `670B-ABCD-EFGH-IJKL-MNOP` -> `670B-ABCD-••••-••••-MNOP`. */
export function maskKey(key: string): string {
  const parts = key.split('-');
  if (parts.length < 3) return key.replace(/.(?=.{4})/g, '•');
  return parts.map((p, i) => (i === 0 || i === parts.length - 1 ? p : '•'.repeat(p.length))).join('-');
}
