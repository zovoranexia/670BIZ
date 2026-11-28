import { setRequestLocale } from 'next-intl/server';
import { CannedRepliesView } from '@/components/bo/support/canned-replies-view';
export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <CannedRepliesView />;
}
