'use client';

import * as React from 'react';
import { useLocale } from 'next-intl';
import { Select } from './form';

/** Countries most relevant to 670Biz customers first, then the rest alphabetically by localized name. */
const PRIORITY = ['TL', 'ID', 'PT', 'AU', 'SG'];
const OTHERS = ['AO', 'BR', 'CN', 'CV', 'DE', 'ES', 'FR', 'GB', 'GW', 'IN', 'JP', 'KR', 'MO', 'MY', 'MZ', 'NZ', 'PH', 'ST', 'TH', 'US', 'VN'];

type Props = Omit<React.SelectHTMLAttributes<HTMLSelectElement>, 'children'> & { placeholder?: string };

/** Value is an ISO 3166-1 alpha-2 code (what the API requires); labels follow the UI language. */
export const CountrySelect = React.forwardRef<HTMLSelectElement, Props>(({ placeholder, ...props }, ref) => {
  const locale = useLocale();
  const options = React.useMemo(() => {
    let names: Intl.DisplayNames;
    try {
      // Tetum has no CLDR region names; Timor-Leste Portuguese is the closest fallback.
      names = new Intl.DisplayNames([locale === 'tet' ? 'pt-TL' : locale], { type: 'region' });
    } catch {
      names = new Intl.DisplayNames(['en'], { type: 'region' });
    }
    const label = (c: string) => names.of(c) ?? c;
    const sorted = [...OTHERS].sort((a, b) => label(a).localeCompare(label(b), locale === 'tet' ? 'pt' : locale));
    return [...PRIORITY, ...sorted].map((c) => ({ code: c, name: label(c) }));
  }, [locale]);

  return (
    <Select ref={ref} {...props}>
      {placeholder !== undefined ? <option value="">{placeholder}</option> : null}
      {options.map((o) => (
        <option key={o.code} value={o.code}>{o.name}</option>
      ))}
    </Select>
  );
});
CountrySelect.displayName = 'CountrySelect';
