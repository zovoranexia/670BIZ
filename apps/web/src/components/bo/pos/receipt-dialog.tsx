'use client';

import { useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { Printer } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/http';
import { boKey, ErrorState, Skeleton } from '@/components/bo';
import { PosDialog, printHtml } from './pos-ui';

/** Shows the server-rendered 80 mm receipt (sale or return) and prints it. `path` is e.g. `/pos/sales/<id>/receipt.html`. */
export function ReceiptDialog({
  open,
  onOpenChange,
  path,
  title,
  summary,
  primaryLabel,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  path: string | null;
  title?: string;
  /** Short line shown above the receipt (for example "Change due 3.50"). */
  summary?: React.ReactNode;
  primaryLabel?: string;
}) {
  const t = useTranslations('bo.pos');
  const html = useQuery({ queryKey: boKey('pos-receipt', path), queryFn: () => api<string>(path!), enabled: open && !!path, staleTime: 5 * 60_000 });
  return (
    <PosDialog
      open={open}
      onOpenChange={onOpenChange}
      title={title ?? t('receipt.title')}
      size="md"
      footer={
        <>
          <Button variant="outline" size="lg" disabled={!html.data} onClick={() => html.data && printHtml(html.data)}>
            <Printer className="h-5 w-5" aria-hidden="true" />
            {t('receipt.print')}
          </Button>
          <Button size="lg" onClick={() => onOpenChange(false)}>
            {primaryLabel ?? t('receipt.newSale')}
          </Button>
        </>
      }
    >
      {summary ? (
        <div role="status" className="mb-3 rounded-xl bg-success-soft p-3 text-center text-lg font-bold">
          {summary}
        </div>
      ) : null}
      {html.isLoading ? (
        <Skeleton className="h-96 w-full" />
      ) : html.isError ? (
        <ErrorState error={html.error} onRetry={() => void html.refetch()} />
      ) : (
        <iframe title={t('receipt.frameTitle')} srcDoc={html.data} sandbox="allow-same-origin" className="h-[28rem] w-full rounded-lg border border-border bg-white" />
      )}
    </PosDialog>
  );
}
