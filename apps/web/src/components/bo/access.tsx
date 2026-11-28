'use client';

import { useMemo } from 'react';
import { moduleOfPermission, type PermissionKey } from '@670biz/shared';
import { useSession, type SessionUser } from '@/lib/session';
import { ALL_NAV_ITEMS, NAV, type NavGroup, type NavItem } from './nav-config';

/**
 * Client-side permission helpers. These only decide what to *show*; the API enforces every
 * permission and module check again (deny by default), so hiding is a convenience, never the
 * security boundary.
 */
export function can(user: Pick<SessionUser, 'permissions' | 'modules'> | null | undefined, permission: PermissionKey): boolean {
  if (!user) return false;
  const mod = moduleOfPermission(permission);
  if (mod !== 'CORE' && !user.modules.includes(mod)) return false;
  return user.permissions.includes(permission);
}

/** True when the permission exists for the role but the organization switched its module off. */
export function moduleDisabled(user: Pick<SessionUser, 'permissions' | 'modules'> | null | undefined, permission: PermissionKey): boolean {
  if (!user) return false;
  const mod = moduleOfPermission(permission);
  return mod !== 'CORE' && !user.modules.includes(mod) && user.permissions.includes(permission);
}

export function useCan(permission: PermissionKey): boolean {
  const { data } = useSession();
  return can(data, permission);
}

/** Render children only when the signed-in user holds the permission (and its module is on). */
export function Can({ permission, children, fallback = null }: { permission: PermissionKey; children: React.ReactNode; fallback?: React.ReactNode }) {
  return useCan(permission) ? <>{children}</> : <>{fallback}</>;
}

/** Navigation filtered to what the user can open. Empty groups disappear. */
export function useVisibleNav(): NavGroup[] {
  const { data } = useSession();
  return useMemo(
    () =>
      NAV.map((g) => ({ ...g, items: g.items.filter((i) => can(data, i.permission)) })).filter((g) => g.items.length > 0),
    [data],
  );
}

/** Nav entry that owns a pathname (longest href prefix wins, so /app/sales/invoices/123 matches invoices). */
export function navItemForPath(pathname: string): NavItem | null {
  let best: NavItem | null = null;
  for (const item of ALL_NAV_ITEMS) {
    const match = item.href === '/app' ? pathname === '/app' : pathname === item.href || pathname.startsWith(`${item.href}/`);
    if (match && (!best || item.href.length > best.href.length)) best = item;
  }
  return best;
}
