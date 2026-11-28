/** Supported UI locales (next-intl). `en` is the default. */
export const LOCALES = ['en', 'pt', 'tet', 'id'] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = 'en';

export const LOCALE_LABELS: Record<Locale, { native: string; english: string }> = {
  en: { native: 'English', english: 'English' },
  pt: { native: 'Português', english: 'Portuguese' },
  tet: { native: 'Tetun', english: 'Tetum' },
  id: { native: 'Bahasa Indonesia', english: 'Indonesian' },
};

/** Default organization timezone (UTC+9, no DST). DB stores UTC; UI renders in org tz. */
export const DEFAULT_TIMEZONE = 'Asia/Dili';

/** Default currency. Money is ALWAYS Decimal(19,4) in the DB, never floating point. */
export const DEFAULT_CURRENCY = 'USD';
export const DEFAULT_CURRENCY_FORMAT_LOCALE = 'en-US';

/** Decimal precision used across the DB (Decimal(19, 4)). */
export const MONEY_PRECISION = 19;
export const MONEY_SCALE = 4;

/** The public shared demo: a read-only account inside the demo organization (seeded; passwordless, reachable only through POST /auth/demo). */
export const DEMO_ORG_SLUG = 'demo';
export const DEMO_VIEWER_EMAIL = 'viewer@demo.670biz.test';
export const DEMO_VIEWER_ROLE = 'DEMO_VIEWER';
