/**
 * Browser HTTP client for the 670Biz API.
 *
 * - Same-origin: the browser calls `/api/...`; Next.js (dev) or nginx (prod) proxies it to
 *   the API, so cookies work without CORS gymnastics.
 * - The short-lived access token lives only in memory (never localStorage, so XSS cannot
 *   exfiltrate a long-lived credential). The long-lived refresh token is an httpOnly
 *   cookie set by the API, sent automatically with `credentials: 'include'`.
 * - On a 401 the client refreshes once (single-flight, so parallel requests share one
 *   refresh) and retries; refresh-token reuse detection on the server signs the user out.
 */

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

let accessToken: string | null = null;
let refreshInFlight: Promise<boolean> | null = null;
const listeners = new Set<(signedIn: boolean) => void>();

export const getAccessToken = () => accessToken;
export function setAccessToken(token: string | null) {
  const changed = (token === null) !== (accessToken === null);
  accessToken = token;
  if (changed) listeners.forEach((l) => l(token !== null));
}
export const onAuthChange = (fn: (signedIn: boolean) => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

async function parse(res: Response): Promise<unknown> {
  if (res.status === 204) return null;
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function toError(res: Response, body: unknown): ApiError {
  const b = (body && typeof body === 'object' ? body : {}) as { code?: string; message?: string; details?: unknown };
  return new ApiError(res.status, b.code ?? `HTTP_${res.status}`, b.message ?? res.statusText, b.details);
}

/**
 * Exchange the refresh cookie for a new access token. Resolves false only when the server says the
 * session is gone (401/403). A transient failure (network down, 429, 5xx during a deploy) REJECTS with an
 * ApiError instead: the cookie is still valid, so the caller must not treat it as "signed out".
 */
export function refreshSession(): Promise<boolean> {
  refreshInFlight ??= (async () => {
    try {
      let res: Response;
      try {
        res = await fetch('/api/auth/refresh', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      } catch {
        throw new ApiError(0, 'NETWORK_ERROR', 'Network error');
      }
      if (res.status === 401 || res.status === 403) {
        setAccessToken(null);
        return false;
      }
      if (!res.ok) throw new ApiError(res.status, `HTTP_${res.status}`, res.statusText);
      const body = (await res.json()) as { accessToken: string };
      setAccessToken(body.accessToken);
      return true;
    } finally {
      setTimeout(() => (refreshInFlight = null), 0);
    }
  })();
  return refreshInFlight;
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  /** Attach the bearer token and refresh on 401. Default true. Public endpoints pass false. */
  auth?: boolean;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

export async function api<T = unknown>(path: string, opts: RequestOptions = {}): Promise<T> {
  const { method = 'GET', body, auth = true, headers = {}, signal } = opts;
  const send = () =>
    fetch(`/api${path}`, {
      method,
      credentials: 'include',
      signal,
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(auth && accessToken ? { Authorization: `Bearer ${accessToken}` } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

  let res: Response;
  try {
    res = await send();
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Network error');
  }
  if (res.status === 401 && auth && (await refreshSession())) {
    try {
      res = await send();
    } catch {
      throw new ApiError(0, 'NETWORK_ERROR', 'Network error');
    }
  }
  const data = await parse(res);
  if (!res.ok) throw toError(res, data);
  return data as T;
}

/** Message key (under `errors` in the active namespace) for common API failures. */
export function errorKind(e: unknown): 'invalidCredentials' | 'locked' | 'emailTaken' | 'validation' | 'rateLimited' | 'network' | 'generic' {
  if (!(e instanceof ApiError)) return 'generic';
  if (e.code === 'INVALID_CREDENTIALS') return 'invalidCredentials';
  if (e.code === 'ACCOUNT_LOCKED') return 'locked';
  if (e.code === 'EMAIL_TAKEN') return 'emailTaken';
  if (e.code === 'VALIDATION_ERROR') return 'validation';
  if (e.status === 429) return 'rateLimited';
  if (e.code === 'NETWORK_ERROR') return 'network';
  return 'generic';
}
