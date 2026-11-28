'use client';

import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, refreshSession, setAccessToken, getAccessToken, ApiError } from './http';

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  locale: string;
  role: string | null;
  organizationId: string | null;
  permissions: string[];
  modules: string[];
  organizations: { id: string; name: string; slug: string; role: string; isPlatformOwner: boolean }[];
}

interface AuthResponse {
  accessToken: string;
  expiresIn: number;
  organizationId: string | null;
  user: SessionUser;
}

export const SESSION_KEY = ['session'] as const;

/** Current user, restoring the session from the refresh cookie on first load. `null` = signed out. */
export function useSession() {
  const query = useQuery<SessionUser | null>({
    queryKey: SESSION_KEY,
    queryFn: async () => {
      if (!getAccessToken() && !(await refreshSession())) return null;
      try {
        return await api<SessionUser>('/auth/me');
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null;
        throw e;
      }
    },
    staleTime: 5 * 60_000,
  });

  // Keep the access token fresh: refresh a minute before the 15-minute token expires.
  useEffect(() => {
    if (!query.data) return;
    const id = setInterval(() => void refreshSession(), 13 * 60_000);
    return () => clearInterval(id);
  }, [query.data]);
  return query;
}

export function useAuthActions() {
  const qc = useQueryClient();
  const accept = (res: AuthResponse) => {
    setAccessToken(res.accessToken);
    qc.setQueryData(SESSION_KEY, res.user);
    return res.user;
  };
  return {
    login: async (email: string, password: string) => accept(await api<AuthResponse>('/auth/login', { method: 'POST', auth: false, body: { email, password } })),
    register: async (input: { name: string; company?: string; email: string; password: string; locale: string }) => accept(await api<AuthResponse>('/auth/register', { method: 'POST', auth: false, body: input })),
    /** Make another organization active: new access token + permissions, then drop all cached org data. */
    switchOrganization: async (organizationId: string) => {
      const res = await api<AuthResponse>('/auth/switch-organization', { method: 'POST', body: { organizationId } });
      setAccessToken(res.accessToken);
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'session' });
      qc.setQueryData(SESSION_KEY, res.user);
      return res.user;
    },
    logout: async () => {
      await api('/auth/logout', { method: 'POST', auth: false, body: {} }).catch(() => undefined);
      setAccessToken(null);
      qc.setQueryData(SESSION_KEY, null);
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'session' });
    },
  };
}
