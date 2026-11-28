'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useParams } from 'next/navigation';
import { Check, Globe } from 'lucide-react';
import { LOCALES, LOCALE_LABELS, type Locale } from '@670biz/shared';
import { usePathname, useRouter } from '@/i18n/navigation';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

/**
 * Persistent language switcher (public navbar and dashboard header). next-intl
 * stores the choice in a cookie, so it survives navigation and return visits.
 */
export function LanguageSwitcher({ compact = false }: { compact?: boolean }) {
  const t = useTranslations('nav');
  const locale = useLocale() as Locale;
  const router = useRouter();
  const pathname = usePathname();
  const params = useParams();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size={compact ? 'icon' : 'sm'} aria-label={`${t('language')}: ${LOCALE_LABELS[locale].native}`}>
          <Globe className="h-[18px] w-[18px]" aria-hidden="true" />
          {!compact ? <span className="uppercase">{locale}</span> : null}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>{t('language')}</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={locale}
          onValueChange={(next) => {
            // Keep the query string: /checkout?plan=... and /pay/<token>?paid=1 are meaningless without it.
            const query = Object.fromEntries(new URLSearchParams(window.location.search));
            // @ts-expect-error pathname and params are always valid together for the current route
            router.replace({ pathname, params, query }, { locale: next });
          }}
        >
          {LOCALES.map((l) => (
            <DropdownMenuRadioItem key={l} value={l} lang={l}>
              <span className="flex-1">{LOCALE_LABELS[l].native}</span>
              {l === locale ? <Check className="sr-only" aria-hidden="true" /> : null}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
