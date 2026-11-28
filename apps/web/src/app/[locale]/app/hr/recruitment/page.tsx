import { setRequestLocale } from 'next-intl/server';
import { RecruitmentView } from '@/components/bo/hr/recruitment-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <RecruitmentView />;
}
