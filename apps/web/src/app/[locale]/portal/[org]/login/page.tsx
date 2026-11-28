import { setRequestLocale } from 'next-intl/server';


export default async function Page({ params }: { params: Promise<{ locale: string; org: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return null;
}
