import { hasLocale } from 'next-intl';
import { getRequestConfig } from 'next-intl/server';
import { DEFAULT_TIMEZONE } from '@670biz/shared';
import { BO_MODULES } from './bo-modules';
import { routing } from './routing';

export default getRequestConfig(async ({ requestLocale }) => {
  const requested = await requestLocale;
  const locale = hasLocale(routing.locales, requested) ? requested : routing.defaultLocale;
  const base = (await import(`../../messages/${locale}.json`)).default;
  // Backoffice namespaces live in per-module files so parallel work never edits the same file.
  const bo: Record<string, unknown> = {};
  for (const m of BO_MODULES) bo[m] = (await import(`../../messages/bo/${m}/${locale}.json`)).default;
  return {
    locale,
    messages: { ...base, bo },
    // Everything renders in the organization's timezone (default Asia/Dili, UTC+9).
    timeZone: DEFAULT_TIMEZONE,
  };
});
