import { setRequestLocale } from 'next-intl/server';
import { VaultView } from '@/components/bo/work/vault-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <VaultView />;
}
