import { getTranslations } from 'next-intl/server';
import { formatDate } from '@/lib/format';
import { LEGAL } from '@/lib/legal-config';
import type { LegalDocument } from '@/content/legal';

/** Shared layout of the public legal pages (/terms, /privacy). The text lives in `content/legal.ts`. */
export async function LegalPage({ doc, locale, title }: { doc: LegalDocument; locale: string; title: string }) {
  const t = await getTranslations({ locale, namespace: 'legal' });
  return (
    <article className="container max-w-3xl py-14 sm:py-20">
      <h1 className="font-display text-3xl font-extrabold sm:text-4xl">{title}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{t('updated', { date: formatDate(LEGAL.lastUpdated, locale) })}</p>
      {LEGAL.draft ? (
        <p role="note" className="mt-6 rounded-lg bg-warning-soft px-4 py-3 text-sm font-medium text-warning">{t('draftNotice')}</p>
      ) : null}
      <p className="mt-6 leading-relaxed text-muted-foreground">{doc.intro}</p>
      {doc.sections.map((s) => (
        <section key={s.heading} className="mt-8">
          <h2 className="font-display text-xl font-extrabold">{s.heading}</h2>
          {s.paragraphs.map((p, i) => (
            <p key={i} className="mt-3 leading-relaxed text-muted-foreground">{p}</p>
          ))}
        </section>
      ))}
    </article>
  );
}
