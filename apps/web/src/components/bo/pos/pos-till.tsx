'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { Banknote, ChevronLeft, ChevronRight, Hand, Minus, PauseCircle, Plus, RotateCcw, ScanBarcode, Trash2, WifiOff, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input, Label } from '@/components/ui/form';
import { api } from '@/lib/http';
import { boKey, ErrorState, Skeleton, useApiMutation, useCan, useConfirm, useErrorMessage, useList, useListState, useToast } from '@/components/bo';
import { cn } from '@/lib/utils';
import { formatMoney } from '@/lib/format';
import { parseScaled, scaledOrZero, scaledToString } from '../sales/money';
import { ContactPicker, type ContactLite } from '../sales/sales-shared';
import { CashMovementSheet, CloseShiftSheet, ZReportDialog } from './shift-parts';
import { PayDialog, type PayAccount, type TenderInput } from './pay-dialog';
import { PosDialog, safeStorage, useOnline } from './pos-ui';
import { ReceiptDialog } from './receipt-dialog';
import { ReturnsDialog, type ReturnResult } from './returns-dialog';
import { cartTotals, emptyCart, newSaleKey, nextKey, trim4, type Cart, type CartLine, type CatalogProduct, type Category, type Register, type Session } from './pos-shared';

interface SaleResult {
  id: string;
  number: string;
  total: string;
  changeDue: string;
  currencyCode: string;
  replayed: boolean;
}
interface Hold {
  id: string;
  label: string;
  createdAt: string;
  createdByName: string | null;
  cart: Cart | null;
}

const POS_RES = ['pos-sessions', 'pos-session', 'pos-registers', 'pos-catalog', 'pos-sales', 'pos-holds', 'invoices', 'sales-stats', 'payments'];

/** The register: product grid + barcode on the left, cart and checkout on the right. Shortcuts: F2 search, F4 pay, F9 park cart. */
export function PosTill({ register, session, currency, onSessionChanged }: { register: Register; session: Session; currency: string; onSessionChanged: () => void }) {
  const t = useTranslations('bo.pos');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const toast = useToast();
  const confirm = useConfirm();
  const message = useErrorMessage();
  const online = useOnline();
  const canRefund = useCan('pos:refund');
  const canContacts = useCan('contact:read');
  const storeKey = `670biz:pos:cart:${register.id}`;
  const money = useCallback((v: string | bigint) => formatMoney(typeof v === 'bigint' ? scaledToString(v) : v, currency), [currency]);

  // ------------------------------------------------------------------ cart (kept in memory and mirrored to localStorage so a reload loses nothing)
  const [cart, setCart] = useState<Cart>(emptyCart);
  const [saleKey, setSaleKey] = useState(newSaleKey);
  const restored = useRef(false);
  useEffect(() => {
    const raw = safeStorage.get(storeKey);
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as { cart: Cart; saleKey: string };
        if (parsed.cart?.lines) {
          setCart(parsed.cart);
          setSaleKey(parsed.saleKey || newSaleKey());
        }
      } catch {
        safeStorage.remove(storeKey);
      }
    }
    restored.current = true;
  }, [storeKey]);
  useEffect(() => {
    if (!restored.current) return;
    if (cart.lines.length === 0 && !cart.customer) safeStorage.remove(storeKey);
    else safeStorage.set(storeKey, JSON.stringify({ cart, saleKey }));
  }, [cart, saleKey, storeKey]);

  const { per, totals } = useMemo(() => cartTotals(cart), [cart]);
  const itemCount = cart.lines.reduce((s, l) => s + scaledOrZero(l.quantity), 0n);

  const addProduct = useCallback(
    (p: CatalogProduct) => {
      setCart((c) => {
        const existing = c.lines.find((l) => l.productId === p.id);
        const nextQty = scaledOrZero(existing?.quantity ?? '0') + 10_000n;
        if (p.trackInventory && p.stock !== null && nextQty > scaledOrZero(p.stock)) {
          queueMicrotask(() => toast.error(t('cart.noStock', { name: p.name, stock: trim4(p.stock ?? '0') })));
          return c;
        }
        if (existing) return { ...c, lines: c.lines.map((l) => (l.productId === p.id ? { ...l, quantity: trim4(scaledToString(nextQty)), stock: p.stock } : l)) };
        const line: CartLine = { key: nextKey(), productId: p.id, name: p.name, sku: p.sku, unit: p.unit, unitPrice: p.salePrice, taxPercent: p.taxPercent, quantity: '1', discountPercent: '0', trackInventory: p.trackInventory, stock: p.stock };
        return { ...c, lines: [...c.lines, line] };
      });
    },
    [t, toast],
  );
  const setQty = (key: string, qty: string) => setCart((c) => ({ ...c, lines: c.lines.map((l) => (l.key === key ? { ...l, quantity: qty } : l)) }));
  const stepQty = (l: CartLine, delta: bigint) => {
    const next = scaledOrZero(l.quantity) + delta;
    if (next <= 0n) return setCart((c) => ({ ...c, lines: c.lines.filter((x) => x.key !== l.key) }));
    if (delta > 0n && l.trackInventory && l.stock !== null && next > scaledOrZero(l.stock)) return toast.error(t('cart.noStock', { name: l.name, stock: trim4(l.stock) }));
    setQty(l.key, trim4(scaledToString(next)));
  };
  const clearCart = async () => {
    if (cart.lines.length === 0 || (await confirm({ danger: true, title: t('cart.clearTitle'), body: t('cart.clearBody'), confirmLabel: t('cart.clear') }))) {
      setCart(emptyCart());
      setSaleKey(newSaleKey());
    }
  };

  // ------------------------------------------------------------------ catalogue
  const ls = useListState({ categoryId: '' }, 60);
  const catalog = useList<CatalogProduct>('pos-catalog', '/pos/catalog', { ...ls.params, registerId: register.id });
  const categories = useQuery({ queryKey: boKey('pos-categories'), queryFn: () => api<Category[]>('/pos/categories'), staleTime: 5 * 60_000 });
  const accounts = useQuery({ queryKey: boKey('pos-accounts'), queryFn: () => api<PayAccount[]>('/pos/payment-accounts'), staleTime: 5 * 60_000 });
  const searchRef = useRef<HTMLInputElement>(null);
  const [scanMsg, setScanMsg] = useState('');

  /** Enter in the search box = barcode/SKU scan: exact match goes straight into the cart. */
  const scan = async () => {
    const code = ls.search.trim();
    if (!code) return;
    try {
      const r = await api<{ items: CatalogProduct[] }>(`/pos/catalog?registerId=${register.id}&code=${encodeURIComponent(code)}&pageSize=2`);
      if (r.items.length === 1) {
        addProduct(r.items[0]!);
        ls.setSearch('');
        setScanMsg(t('scan.added', { name: r.items[0]!.name }));
      } else setScanMsg(t('scan.notFound', { code }));
    } catch (e) {
      setScanMsg(message(e));
    }
  };

  // ------------------------------------------------------------------ dialogs and checkout
  const [payOpen, setPayOpen] = useState(false);
  const [receipt, setReceipt] = useState<{ path: string; summary?: React.ReactNode; title?: string } | null>(null);
  const [holdsOpen, setHoldsOpen] = useState(false);
  const [movementOpen, setMovementOpen] = useState(false);
  const [closeOpen, setCloseOpen] = useState(false);
  const [returnsOpen, setReturnsOpen] = useState(false);
  const [z, setZ] = useState<Session | null>(null);

  const total = totals.total;
  const sale = useApiMutation<TenderInput[], SaleResult>({
    resource: POS_RES,
    silentError: true,
    mutationFn: (tenders) =>
      api<SaleResult>('/pos/sales', {
        method: 'POST',
        body: {
          sessionId: session.id,
          idempotencyKey: saleKey,
          ...(cart.customer ? { contactId: cart.customer.id } : {}),
          discountPercent: cart.discountPercent || '0',
          lines: cart.lines.map((l) => ({ productId: l.productId, quantity: l.quantity, discountPercent: l.discountPercent || '0' })),
          tenders,
        },
      }),
    onSuccess: (r) => {
      setPayOpen(false);
      setCart(emptyCart());
      setSaleKey(newSaleKey());
      setReceipt({ path: `/pos/sales/${r.id}/receipt.html`, summary: scaledOrZero(r.changeDue) > 0n ? t('receipt.changeDue', { amount: money(r.changeDue) }) : t('receipt.paid', { number: r.number }) });
      void catalog.refetch();
      searchRef.current?.focus();
    },
  });

  const openPay = useCallback(() => {
    if (cart.lines.length === 0) return;
    for (const l of cart.lines) {
      const q = parseScaled(l.quantity);
      if (q === null || q <= 0n) return toast.error(t('cart.badQty', { name: l.name }));
    }
    sale.reset();
    setPayOpen(true);
  }, [cart.lines, sale, t, toast]);

  // ------------------------------------------------------------------ parked carts
  const holds = useQuery({ queryKey: boKey('pos-holds', register.id), queryFn: () => api<Hold[]>(`/pos/holds?registerId=${register.id}`), enabled: holdsOpen });
  const park = useApiMutation<string, unknown>({
    resource: ['pos-holds'],
    mutationFn: (label) => api('/pos/holds', { method: 'POST', body: { registerId: register.id, label, cart } }),
    successMessage: t('hold.parked'),
    onSuccess: () => {
      setCart(emptyCart());
      setSaleKey(newSaleKey());
    },
  });
  const parkCart = useCallback(() => {
    // A second F9 / click before the first park finished would park the same cart twice (and it could then be sold twice).
    if (cart.lines.length === 0 || park.isPending || sale.isPending) return;
    park.mutate(cart.customer?.name ?? `${t('hold.cart')} ${new Date().toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}`);
  }, [cart, locale, park, sale.isPending, t]);
  const resume = useApiMutation<string, { cart: Cart | null }>({
    resource: ['pos-holds'],
    mutationFn: (id) => api<{ cart: Cart | null }>(`/pos/holds/${id}/resume`, { method: 'POST' }),
    onSuccess: (r) => {
      if (r.cart?.lines) {
        setCart(r.cart);
        setSaleKey(newSaleKey());
      }
      setHoldsOpen(false);
    },
  });
  const discard = useApiMutation<string, unknown>({ resource: ['pos-holds'], mutationFn: (id) => api(`/pos/holds/${id}`, { method: 'DELETE' }), successMessage: tc('toast.deleted') });
  const askResume = async (id: string) => {
    if (cart.lines.length > 0 && !(await confirm({ title: t('hold.replaceTitle'), body: t('hold.replaceBody'), confirmLabel: t('hold.resume') }))) return;
    resume.mutate(id);
  };

  // ------------------------------------------------------------------ keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'F2') {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      } else if (e.key === 'F4') {
        e.preventDefault();
        // While the pay dialog is open (or a sale is being sent) F4 must not reset the sale in flight.
        if (!payOpen && !sale.isPending) openPay();
      } else if (e.key === 'F9') {
        e.preventDefault();
        // Never park the cart from behind an open dialog: the cart would vanish from under the pay screen.
        if (!payOpen && !holdsOpen && !returnsOpen && !closeOpen && !movementOpen) parkCart();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openPay, parkCart, payOpen, holdsOpen, returnsOpen, closeOpen, movementOpen, sale.isPending]);

  const meta = catalog.data?.meta;

  return (
    <div className="flex flex-col gap-3 lg:h-[calc(100dvh-8.5rem)]">
      {!online ? (
        <div role="alert" className="flex items-center gap-2 rounded-lg border border-warning/40 bg-warning-soft px-4 py-2 text-sm font-semibold">
          <WifiOff className="h-4 w-4" aria-hidden="true" />
          {t('offline.banner')}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface px-4 py-2">
        <div className="min-w-0 text-sm">
          <span className="font-display text-base font-bold">{register.name}</span>
          <span className="ml-2 text-muted-foreground">{t('shift.since', { who: session.openedByName ?? '-', time: new Date(session.openedAt).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }) })}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => setHoldsOpen(true)}>
            <PauseCircle className="h-4 w-4" aria-hidden="true" />
            {t('hold.title')}
          </Button>
          {canRefund ? (
            <Button size="sm" variant="outline" onClick={() => setReturnsOpen(true)}>
              <RotateCcw className="h-4 w-4" aria-hidden="true" />
              {t('returns.open')}
            </Button>
          ) : null}
          <Button size="sm" variant="outline" onClick={() => setMovementOpen(true)}>
            <Banknote className="h-4 w-4" aria-hidden="true" />
            {t('shift.cashInOut')}
          </Button>
          <Button size="sm" variant="outline" onClick={() => setCloseOpen(true)}>
            {t('shift.close')}
          </Button>
        </div>
      </div>

      <div className="grid min-h-0 flex-1 gap-3 lg:grid-cols-[minmax(0,1fr)_26rem]">
        {/* ---------------------------------------------------------------- products */}
        <section aria-label={t('catalog.title')} className="flex min-h-[26rem] min-w-0 flex-col rounded-xl border border-border bg-surface p-3">
          <div className="relative mb-3">
            <ScanBarcode className="pointer-events-none absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input
              ref={searchRef}
              type="search"
              value={ls.search}
              onChange={(e) => {
                ls.setSearch(e.target.value);
                setScanMsg('');
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void scan();
                }
              }}
              placeholder={t('catalog.search')}
              aria-label={t('catalog.search')}
              aria-describedby="pos-scan-status"
              className="h-12 pl-11 text-base"
            />
            <kbd className="pointer-events-none absolute right-3 top-1/2 hidden -translate-y-1/2 rounded border border-border px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground sm:block">F2</kbd>
          </div>
          <p id="pos-scan-status" role="status" aria-live="polite" className="mb-2 min-h-[1.25rem] text-xs text-muted-foreground">
            {scanMsg}
          </p>
          {categories.data && categories.data.length > 0 ? (
            <div className="mb-3 flex gap-2 overflow-x-auto pb-1" role="group" aria-label={t('catalog.categories')}>
              <Chip active={ls.filters.categoryId === ''} onClick={() => ls.setFilters({ categoryId: '' })}>
                {tc('fields.all')}
              </Chip>
              {categories.data.map((c) => (
                <Chip key={c.id} active={ls.filters.categoryId === c.id} onClick={() => ls.setFilters({ categoryId: c.id })}>
                  {c.name}
                </Chip>
              ))}
            </div>
          ) : null}
          <div className="min-h-0 flex-1 overflow-y-auto">
            {catalog.isLoading ? (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
                {Array.from({ length: 8 }, (_, i) => (
                  <Skeleton key={i} className="h-28 w-full" />
                ))}
              </div>
            ) : catalog.isError && !catalog.data ? (
              <ErrorState error={catalog.error} onRetry={() => void catalog.refetch()} />
            ) : catalog.data && catalog.data.items.length === 0 ? (
              <p className="py-10 text-center text-sm text-muted-foreground">{t('catalog.empty')}</p>
            ) : (
              <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4" aria-label={t('catalog.title')}>
                {catalog.data?.items.map((p) => {
                  const out = p.trackInventory && p.stock !== null && scaledOrZero(p.stock) <= 0n;
                  return (
                    <li key={p.id}>
                      <button
                        type="button"
                        disabled={out}
                        onClick={() => addProduct(p)}
                        className="flex h-full min-h-[7rem] w-full flex-col justify-between rounded-xl border border-border bg-surface-raised p-3 text-left transition-colors hover:border-brand-primary hover:bg-surface-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <span className="line-clamp-2 text-sm font-semibold">{p.name}</span>
                        <span>
                          <span className="tabular block font-display text-lg font-extrabold">{money(p.salePrice)}</span>
                          <span className={cn('text-xs', out ? 'font-semibold text-danger' : 'text-muted-foreground')}>
                            {p.trackInventory && p.stock !== null ? (out ? t('catalog.outOfStock') : t('catalog.inStock', { qty: trim4(p.stock) })) : p.sku}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          {meta && meta.totalPages > 1 ? (
            <div className="mt-2 flex items-center justify-between text-sm">
              <Button size="sm" variant="outline" disabled={meta.page <= 1} onClick={() => ls.setPage(meta.page - 1)} aria-label={tc('table.previous')}>
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              </Button>
              <span className="text-muted-foreground">{tc('table.page', { page: meta.page, pages: meta.totalPages })}</span>
              <Button size="sm" variant="outline" disabled={meta.page >= meta.totalPages} onClick={() => ls.setPage(meta.page + 1)} aria-label={tc('table.next')}>
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
          ) : null}
        </section>

        {/* ---------------------------------------------------------------- cart */}
        <section aria-label={t('cart.title')} className="flex min-h-[26rem] min-w-0 flex-col rounded-xl border border-border bg-surface">
          <div className="flex items-center justify-between border-b border-border px-4 py-3">
            <h2 className="font-display text-lg font-bold">
              {t('cart.title')} <span className="text-sm font-normal text-muted-foreground">({trim4(scaledToString(itemCount))})</span>
            </h2>
            <Button size="sm" variant="ghost" className="text-danger" onClick={() => void clearCart()} disabled={cart.lines.length === 0}>
              <Trash2 className="h-4 w-4" aria-hidden="true" />
              {t('cart.clear')}
            </Button>
          </div>
          {canContacts ? (
            <div className="border-b border-border px-4 py-2">
              <Label htmlFor="pos-customer" className="mb-1 text-xs">
                {tc('fields.customer')}
              </Label>
              <ContactPicker
                id="pos-customer"
                value={cart.customer as ContactLite | null}
                onChange={(c) => setCart((s) => ({ ...s, customer: c ? { id: c.id, name: c.name } : null }))}
                placeholder={t('cart.walkIn')}
                className="[&_input]:h-11"
              />
            </div>
          ) : null}
          <ul className="min-h-0 flex-1 divide-y divide-border overflow-y-auto" aria-label={t('cart.lines')}>
            {cart.lines.length === 0 ? <li className="px-4 py-10 text-center text-sm text-muted-foreground">{t('cart.empty')}</li> : null}
            {cart.lines.map((l, i) => (
              <li key={l.key} className="px-4 py-3">
                <div className="flex items-start justify-between gap-2">
                  <p className="min-w-0 text-sm font-semibold">{l.name}</p>
                  <p className="tabular shrink-0 text-sm font-bold">{money(per[i]?.total ?? 0n)}</p>
                </div>
                <p className="text-xs text-muted-foreground">
                  {money(l.unitPrice)} {Number(l.taxPercent) > 0 ? `+ ${trim4(l.taxPercent)}%` : ''}
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <div className="flex items-center rounded-lg border border-border-strong">
                    <Button type="button" variant="ghost" size="icon" className="h-11 w-11" onClick={() => stepQty(l, -10_000n)} aria-label={t('cart.decrease', { name: l.name })}>
                      <Minus className="h-4 w-4" aria-hidden="true" />
                    </Button>
                    <Input
                      aria-label={t('cart.qtyFor', { name: l.name })}
                      inputMode="decimal"
                      value={l.quantity}
                      onChange={(e) => setQty(l.key, e.target.value)}
                      className="tabular h-11 w-16 rounded-none border-0 px-1 text-center text-base"
                      aria-invalid={parseScaled(l.quantity) === null || (parseScaled(l.quantity) ?? 0n) <= 0n}
                    />
                    <Button type="button" variant="ghost" size="icon" className="h-11 w-11" onClick={() => stepQty(l, 10_000n)} aria-label={t('cart.increase', { name: l.name })}>
                      <Plus className="h-4 w-4" aria-hidden="true" />
                    </Button>
                  </div>
                  <div className="flex items-center gap-1">
                    <Label htmlFor={`disc-${l.key}`} className="mb-0 text-xs text-muted-foreground">
                      {t('cart.discountShort')}
                    </Label>
                    <Input id={`disc-${l.key}`} inputMode="decimal" className="tabular h-11 w-16 text-right" value={l.discountPercent} onChange={(e) => setCart((c) => ({ ...c, lines: c.lines.map((x) => (x.key === l.key ? { ...x, discountPercent: e.target.value } : x)) }))} />
                  </div>
                  <Button type="button" variant="ghost" size="icon" className="ml-auto h-11 w-11 text-danger" onClick={() => setCart((c) => ({ ...c, lines: c.lines.filter((x) => x.key !== l.key) }))} aria-label={t('cart.remove', { name: l.name })}>
                    <X className="h-4 w-4" aria-hidden="true" />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
          <div className="space-y-2 border-t border-border px-4 py-3 text-sm">
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor="pos-cart-disc" className="mb-0 font-normal text-muted-foreground">
                {t('cart.cartDiscount')}
              </Label>
              <Input id="pos-cart-disc" inputMode="decimal" className="tabular h-10 w-24 text-right" value={cart.discountPercent} onChange={(e) => setCart((c) => ({ ...c, discountPercent: e.target.value }))} aria-invalid={parseScaled(cart.discountPercent || '0') === null} />
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">{t('cart.subtotal')}</span>
              <span className="tabular">{money(totals.subtotal)}</span>
            </div>
            {totals.discount > 0n ? (
              <div className="flex justify-between">
                <span className="text-muted-foreground">{tc('fields.discount')}</span>
                <span className="tabular">-{money(totals.discount)}</span>
              </div>
            ) : null}
            <div className="flex justify-between">
              <span className="text-muted-foreground">{tc('fields.tax')}</span>
              <span className="tabular">{money(totals.tax)}</span>
            </div>
            <div className="flex items-end justify-between border-t border-border pt-2" aria-live="polite">
              <span className="font-display text-lg font-bold">{tc('fields.total')}</span>
              <span className="tabular font-display text-3xl font-extrabold">{money(total)}</span>
            </div>
            <div className="grid grid-cols-[auto_1fr] gap-2 pt-1">
              <Button type="button" variant="outline" size="lg" className="h-14" onClick={parkCart} disabled={cart.lines.length === 0 || park.isPending}>
                <Hand className="h-5 w-5" aria-hidden="true" />
                {t('hold.park')}
                <kbd className="ml-1 hidden rounded border border-border px-1 text-[10px] sm:inline">F9</kbd>
              </Button>
              <Button type="button" variant="accent" size="lg" className="h-14 text-lg" onClick={openPay} disabled={cart.lines.length === 0 || total <= 0n || !online}>
                {t('cart.pay')}
                <kbd className="ml-1 hidden rounded border border-white/40 px-1 text-[10px] sm:inline">F4</kbd>
              </Button>
            </div>
          </div>
        </section>
      </div>

      <p className="text-center text-xs text-muted-foreground" id="pos-shortcuts">
        {t('shortcuts')}
      </p>

      <PayDialog open={payOpen} onOpenChange={setPayOpen} total={scaledToString(total)} currency={currency} accounts={accounts.data ?? []} pending={sale.isPending} error={sale.error} online={online} onConfirm={(tenders) => sale.mutate(tenders)} />

      <ReceiptDialog open={receipt !== null} onOpenChange={(o) => !o && setReceipt(null)} path={receipt?.path ?? null} summary={receipt?.summary} title={receipt?.title} />

      <PosDialog open={holdsOpen} onOpenChange={setHoldsOpen} title={t('hold.title')} description={t('hold.desc')} size="md">
        {holds.isLoading ? <Skeleton className="h-24 w-full" /> : null}
        {holds.isError ? <ErrorState error={holds.error} onRetry={() => void holds.refetch()} /> : null}
        {holds.data && holds.data.length === 0 ? <p className="py-6 text-center text-sm text-muted-foreground">{t('hold.none')}</p> : null}
        <ul className="divide-y divide-border">
          {holds.data?.map((h) => (
            <li key={h.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
              <div>
                <p className="font-semibold">{h.label || t('hold.cart')}</p>
                <p className="text-xs text-muted-foreground">
                  {h.cart?.lines?.length ?? 0} {t('hold.items')} - {new Date(h.createdAt).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}
                  {h.createdByName ? ` - ${h.createdByName}` : ''}
                </p>
              </div>
              <div className="flex gap-2">
                <Button size="sm" onClick={() => void askResume(h.id)} disabled={resume.isPending}>
                  {t('hold.resume')}
                </Button>
                <Button size="sm" variant="ghost" className="text-danger" onClick={() => discard.mutate(h.id)} aria-label={`${tc('actions.delete')} ${h.label}`}>
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                </Button>
              </div>
            </li>
          ))}
        </ul>
      </PosDialog>

      <CashMovementSheet open={movementOpen} onOpenChange={setMovementOpen} session={session} currency={currency} />
      <CloseShiftSheet
        open={closeOpen}
        onOpenChange={setCloseOpen}
        session={session}
        currency={currency}
        onClosed={(s) => {
          safeStorage.remove(storeKey);
          setZ(s);
          onSessionChanged();
        }}
      />
      <ZReportDialog open={z !== null} onOpenChange={(o) => !o && setZ(null)} session={z} currency={currency} locale={locale} />
      {canRefund ? (
        <ReturnsDialog
          open={returnsOpen}
          onOpenChange={setReturnsOpen}
          sessionId={session.id}
          accounts={accounts.data ?? []}
          locale={locale}
          onReturned={(r: ReturnResult) => setReceipt({ path: `/pos/returns/${r.id}/receipt.html`, title: t('returns.receiptTitle'), summary: t('returns.refunded', { amount: money(r.total), number: r.number }) })}
        />
      ) : null}
    </div>
  );
}

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn('h-11 shrink-0 rounded-full border px-4 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', active ? 'border-brand-primary bg-brand-primary text-brand-primary-fg' : 'border-border-strong bg-surface hover:bg-surface-sunken')}
    >
      {children}
    </button>
  );
}
