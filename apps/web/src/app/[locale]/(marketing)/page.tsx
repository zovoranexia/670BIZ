import { setRequestLocale } from 'next-intl/server';
import { CtaBand } from '@/components/marketing/cta-band';
import { Estimator } from '@/components/marketing/estimator';
import { Faq } from '@/components/marketing/faq';
import { Hero } from '@/components/marketing/hero';
import { ModulesShowcase } from '@/components/marketing/modules-showcase';
import { ParallaxShowcase } from '@/components/marketing/parallax-showcase';
import { PricingSection } from '@/components/marketing/pricing-section';
import { TrustStrip } from '@/components/marketing/trust-strip';
import { WhySection } from '@/components/marketing/why-section';

export default async function LandingPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return (
    <>
      <Hero />
      <TrustStrip />
      <ModulesShowcase />
      <ParallaxShowcase />
      <WhySection />
      <PricingSection />
      <Estimator />
      <Faq />
      <CtaBand />
    </>
  );
}
