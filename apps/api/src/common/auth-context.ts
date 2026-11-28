import type { Request } from 'express';

/** Resolved identity + tenant + authorization for one request. Built by the guards. */
export interface AuthContext {
  /** Present for user (JWT) requests. */
  userId?: string;
  /** Present for API-key requests. */
  apiKeyId?: string;
  orgId: string;
  membershipId?: string;
  roleKey: string;
  permissions: ReadonlySet<string>;
  /** Enabled optional modules of the organization (CORE is always on). */
  modules: ReadonlySet<string>;
  isPlatformOrg: boolean;
  /** For CLIENT users: the contacts whose data they may see (row-level scope). */
  contactIds?: readonly string[];
  ip?: string;
  userAgent?: string;
}

export interface Identity {
  userId?: string;
  apiKeyId?: string;
  /** Org baked into the access token / API key. */
  orgId: string | null;
  scopes?: readonly string[];
}

export type AppRequest = Request & {
  identity?: Identity;
  ctx?: AuthContext;
  rawBody?: Buffer;
};

export const clientIp = (req: Request): string | undefined => req.ip ?? req.socket?.remoteAddress ?? undefined;
