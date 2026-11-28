import { DEFAULT_CURRENCY, DEFAULT_CURRENCY_FORMAT_LOCALE, DEFAULT_TIMEZONE, type Locale } from '@670biz/shared';

/** Intl locale per UI locale. Tetum falls back to Timor-Leste Portuguese conventions. */
const INTL_LOCALE: Record<Locale, string> = {
  en: 'en-GB',
  pt: 'pt-PT',
  tet: 'pt-TL',
  id: 'id-ID',
};
export const intlLocale = (locale: string) => INTL_LOCALE[locale as Locale] ?? 'en-GB';

const usd = new Intl.NumberFormat(DEFAULT_CURRENCY_FORMAT_LOCALE, {
  style: 'currency',
  currency: DEFAULT_CURRENCY,
});
const usdWhole = new Intl.NumberFormat(DEFAULT_CURRENCY_FORMAT_LOCALE, {
  style: 'currency',
  currency: DEFAULT_CURRENCY,
  maximumFractionDigits: 0,
});

/**
 * Money is carried as integer cents. Display only: the single division by 100
 * happens here, at the edge, never in calculations. Default currency is USD with
 * en-US formatting regardless of UI language.
 */
export function formatCents(cents: number, opts: { whole?: boolean } = {}): string {
  const fmt = opts.whole && cents % 100 === 0 ? usdWhole : usd;
  return fmt.format(cents / 100);
}

/**
 * Money from the API arrives as an exact decimal string. Display only: the string is handed to
 * Intl once at the edge and never used in arithmetic. Same en-US convention as formatCents.
 */
export function formatMoney(amount: string | number, currency: string): string {
  return new Intl.NumberFormat(DEFAULT_CURRENCY_FORMAT_LOCALE, { style: 'currency', currency }).format(Number(amount));
}

/** Dates render in the organization timezone (default Asia/Dili, UTC+9). */
export function formatDate(
  value: string | number | Date,
  locale: string,
  opts: Intl.DateTimeFormatOptions = { day: '2-digit', month: 'short', year: 'numeric' },
): string {
  return new Intl.DateTimeFormat(intlLocale(locale), { timeZone: DEFAULT_TIMEZONE, ...opts }).format(new Date(value));
}

export function formatDateTime(value: string | number | Date, locale: string): string {
  return formatDate(value, locale, { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}
