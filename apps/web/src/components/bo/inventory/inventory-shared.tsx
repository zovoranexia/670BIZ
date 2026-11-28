'use client';

import { useQuery } from '@tanstack/react-query';
import { boKey } from '@/components/bo';
import { ApiError, api, getAccessToken, refreshSession } from '@/lib/http';

export interface Category {
  id: string;
  name: string;
  parentId: string | null;
  isActive: boolean;
  productCount?: number;
}
export interface Product {
  id: string;
  type: 'PRODUCT' | 'SERVICE';
  sku: string;
  barcode: string | null;
  name: string;
  description: string | null;
  categoryId: string | null;
  category?: { id: string; name: string } | null;
  unit: string;
  salePrice: string;
  costPrice: string;
  taxRateId: string | null;
  trackInventory: boolean;
  reorderLevel: string | null;
  reorderQuantity: string | null;
  incomeAccountId: string | null;
  expenseAccountId: string | null;
  inventoryAccountId: string | null;
  isSellable: boolean;
  isPurchasable: boolean;
  isActive: boolean;
  imageUrl: string | null;
  translations: Partial<Record<'en' | 'pt' | 'tet' | 'id', { name?: string; description?: string }>> | null;
  deletedAt: string | null;
  onHand?: string;
  lowStock?: boolean;
}
export interface Warehouse {
  id: string;
  name: string;
  code: string;
  address: string | null;
  isDefault: boolean;
  isActive: boolean;
  stock: { products: number; units: string; value: string };
}
export interface InventoryLookups {
  currency: string;
  categories: { id: string; name: string; parentId: string | null }[];
  taxRates: { id: string; name: string; ratePercent: string; isDefault: boolean }[];
  accounts: { id: string; code: string; name: string; type: 'REVENUE' | 'EXPENSE' | 'ASSET'; subtype: string | null; systemKey: string | null }[];
  warehouses: { id: string; name: string; code: string; isDefault: boolean }[];
}

export const MOVEMENT_TYPES = ['OPENING', 'PURCHASE_RECEIPT', 'SALE', 'POS_SALE', 'SALE_RETURN', 'PURCHASE_RETURN', 'ADJUSTMENT_IN', 'ADJUSTMENT_OUT', 'TRANSFER_IN', 'TRANSFER_OUT', 'DAMAGE'] as const;

/** Product/tax/account/warehouse pickers for the inventory forms (needs only product:read). */
export function useInventoryLookups(enabled = true) {
  return useQuery({ queryKey: boKey('inventory-lookups'), queryFn: () => api<InventoryLookups>('/inventory/lookups'), enabled, staleTime: 60_000 });
}

/** Field-level messages from a 400 VALIDATION_ERROR (`details: [{ path, message }]`). */
export function fieldErrors(e: unknown): Record<string, string> {
  if (!(e instanceof ApiError) || e.code !== 'VALIDATION_ERROR' || !Array.isArray(e.details)) return {};
  const out: Record<string, string> = {};
  for (const d of e.details as { path?: string; message?: string }[]) if (d.path && d.message && !out[d.path]) out[d.path] = d.message;
  return out;
}

export const emptyToNull = (v: string): string | null => (v.trim() === '' ? null : v.trim());

/** Quantities come as 4-decimal strings; show them without trailing zeros. */
export function formatQty(v: string | null | undefined): string {
  if (v === null || v === undefined || v === '') return '-';
  const n = Number(v);
  return Number.isFinite(n) ? new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 }).format(n) : v;
}

/** Display-only money without a currency symbol, for tables that already name the currency. */
export const MONEY_CLASS = 'tabular text-right';

/** Downloads a CSV endpoint (the shared `api()` helper parses JSON, which a CSV body is not). Retries once after a token refresh. */
export async function downloadCsv(path: string, filename: string): Promise<void> {
  const send = () => fetch(`/api${path}`, { credentials: 'include', headers: getAccessToken() ? { Authorization: `Bearer ${getAccessToken()}` } : {} });
  let res = await send();
  if (res.status === 401 && (await refreshSession())) res = await send();
  if (!res.ok) throw new Error('download failed');
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
