import { useTranslations } from 'next-intl';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { Section, SectionHeader } from './section';

export function Faq() {
  const t = useTranslations('faq');
  const items = t.raw('items') as { q: string; a: string }[];
  return (
    <Section id="faq" aria-labelledby="faq-title">
      <SectionHeader id="faq-title" eyebrow={t('eyebrow')} title={t('title')} />
      <Accordion type="single" collapsible className="mx-auto mt-12 max-w-3xl">
        {items.map((it, i) => (
          <AccordionItem key={i} value={`q${i}`}>
            <AccordionTrigger>{it.q}</AccordionTrigger>
            <AccordionContent>{it.a}</AccordionContent>
          </AccordionItem>
        ))}
      </Accordion>
    </Section>
  );
}
