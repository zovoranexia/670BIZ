import { defineRouting } from 'next-intl/routing';
import { DEFAULT_LOCALE, LOCALES } from '@670biz/shared';

export const routing = defineRouting({
  locales: [...LOCALES],
  defaultLocale: DEFAULT_LOCALE,
  // English lives at "/", other languages at "/pt", "/tet", "/id".
  localePrefix: 'as-needed',
});
