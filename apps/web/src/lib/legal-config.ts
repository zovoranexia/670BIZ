/**
 * Details the public legal pages (/terms and /privacy) print. Edit this file, then rebuild the web image.
 *
 * The texts in `content/legal.ts` are a TEMPLATE written from how the product behaves; they are not legal
 * advice and have not been reviewed by counsel. While `draft` is true every legal page shows a notice saying
 * so. Set it to false only after a lawyer has reviewed the text and every `[bracketed]` placeholder is resolved.
 */
export const LEGAL = {
  draft: true,
  /** Date the texts were last changed (ISO yyyy-mm-dd). Update it whenever you edit `content/legal.ts`. */
  lastUpdated: '2026-11-29',
  /** The legal entity that sells the licenses and hosting. */
  companyName: '670Biz',
  /** Where customers send legal and privacy requests. REPLACE before publishing. */
  contactEmail: '[contact e-mail]',
  /** Country whose law governs the terms. REPLACE after legal review. */
  governingCountry: '[governing country]',
} as const;
