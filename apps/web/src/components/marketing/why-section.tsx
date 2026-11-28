import { useTranslations } from 'next-intl';
import { Languages, Palette, Plug, Scale, ShieldCheck, Wallet } from 'lucide-react';
import { Reveal } from './reveal';
import { Section, SectionHeader } from './section';

const ITEMS = [
  { key: 'ledger', icon: Scale },
  { key: 'whitelabel', icon: Palette },
  { key: 'languages', icon: Languages },
  { key: 'payments', icon: Wallet },
  { key: 'security', icon: ShieldCheck },
  { key: 'api', icon: Plug },
] as const;

export function WhySection() {
  const t = useTranslations('why');
  return (
    <Section className="bg-surface-sunken/60" aria-labelledby="why-title">
      <SectionHeader id="why-title" eyebrow={t('eyebrow')} title={t('title')} />
      <ul className="mt-14 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        {ITEMS.map(({ key, icon: Icon }, i) => (
          <Reveal as="li" key={key} delay={(i % 3) * 0.08} className="group rounded-2xl border border-border bg-surface p-6 transition-all duration-300 hover:-translate-y-1 hover:shadow-md">
            <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-brand-tint text-brand-primary transition-colors group-hover:bg-brand-primary group-hover:text-brand-primary-fg">
              <Icon className="h-6 w-6" aria-hidden="true" />
            </span>
            <h3 className="mt-5 text-lg font-bold">{t(`items.${key}.title`)}</h3>
            <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{t(`items.${key}.body`)}</p>
          </Reveal>
        ))}
      </ul>
    </Section>
  );
}
