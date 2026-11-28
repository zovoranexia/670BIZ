import { setRequestLocale } from 'next-intl/server';
import { KbArticleView } from '@/components/bo/support/kb-article-view';

export default async function Page({ params }: { params: Promise<{ locale: string; id: string }> }) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  return <KbArticleView key={id} id={id} />;
}
