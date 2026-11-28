import { api } from '@/lib/http';

export type Provider = 'STRIPE' | 'PAYPAL' | 'BANK_TRANSFER' | 'LOCAL_QR' | 'E_WALLET' | 'CASH';
export type GatewayMode = 'TEST' | 'LIVE';

export interface Gateway {
  id: string;
  provider: Provider;
  displayName: string;
  mode: GatewayMode;
  isActive: boolean;
  isDefault: boolean;
  hasCredentials: boolean;
  settings: Record<string, unknown> | null;
  supportedCurrencies: string[];
  bankAccountId: string | null;
  sortOrder: number;
  createdAt: string;
}

export const ONLINE_PROVIDERS: Provider[] = ['STRIPE', 'PAYPAL'];
export const MANUAL_PROVIDERS: Provider[] = ['BANK_TRANSFER', 'LOCAL_QR', 'E_WALLET', 'CASH'];
export const ALL_PROVIDERS: Provider[] = [...ONLINE_PROVIDERS, ...MANUAL_PROVIDERS];
export const isOnline = (p: Provider) => ONLINE_PROVIDERS.includes(p);

/** Exactly the credential fields each payment adapter reads (apps/api/src/payments/adapters). */
export const CREDENTIAL_FIELDS = {
  STRIPE: ['secretKey', 'webhookSecret'],
  PAYPAL: ['clientId', 'clientSecret', 'webhookId'],
} as const;
export type CredentialField = 'secretKey' | 'webhookSecret' | 'clientId' | 'clientSecret' | 'webhookId';
export const credentialFieldsOf = (p: Provider): readonly CredentialField[] => (p === 'STRIPE' ? CREDENTIAL_FIELDS.STRIPE : p === 'PAYPAL' ? CREDENTIAL_FIELDS.PAYPAL : []);

export const MANUAL_SETTING_KEYS = ['instructions', 'accountName', 'accountNumber', 'bankName', 'qrImageUrl'] as const;

export const settingText = (g: Pick<Gateway, 'settings'> | null | undefined, key: string): string => {
  const v = g?.settings?.[key];
  return typeof v === 'string' || typeof v === 'number' ? String(v) : '';
};

/**
 * PATCH helper. The API's patch schema is the create schema made partial, which re-applies the create defaults
 * (mode TEST, isActive false) to every omitted field, so `mode` and `isActive` must ALWAYS be sent explicitly or a
 * simple rename would silently switch a live gateway off and back to test mode.
 */
export function patchGateway(g: Pick<Gateway, 'id' | 'mode' | 'isActive'>, changes: Record<string, unknown>) {
  return api<Gateway>(`/gateways/${g.id}`, { method: 'PATCH', body: { mode: g.mode, isActive: g.isActive, ...changes } });
}

/** The API does not enforce a single default, so choosing one clears the flag on every other gateway. */
export async function chooseDefault(target: Pick<Gateway, 'id' | 'mode' | 'isActive'>, all: Pick<Gateway, 'id' | 'mode' | 'isActive' | 'isDefault'>[]) {
  await patchGateway(target, { isDefault: true });
  for (const o of all) if (o.id !== target.id && o.isDefault) await patchGateway(o, { isDefault: false });
}
