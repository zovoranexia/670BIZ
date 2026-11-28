/**
 * Message template rendering for campaigns and test sends.
 *
 * Templates are PLAIN TEXT with `{{variable}}` placeholders (`{{contact.name}}`, `{{org.name}}`, ...).
 *  - `renderText` substitutes raw values (used for SMS and the text/plain part of e-mail).
 *  - `renderHtml` HTML-escapes the template text AND every substituted value, turns line breaks into <br>
 *    and links bare http(s) URLs, so a contact named `<script>` can never inject markup into the HTML part.
 * Unknown variables render empty and never throw. Only own properties are resolved (no prototype access).
 */

const PLACEHOLDER = /\{\{\s*([\w.]+)\s*\}\}/g;

export interface TemplateVariable {
  key: string;
  sample: string;
}

/** The variables a template author may use, with the sample value shown in previews. */
export const TEMPLATE_VARIABLES: TemplateVariable[] = [
  { key: 'contact.name', sample: 'Maria da Silva' },
  { key: 'contact.firstName', sample: 'Maria' },
  { key: 'contact.lastName', sample: 'da Silva' },
  { key: 'contact.email', sample: 'maria@example.com' },
  { key: 'contact.phone', sample: '+670 7700 0000' },
  { key: 'contact.company', sample: 'Timor Trading Lda' },
  { key: 'org.name', sample: 'Your Company' },
  { key: 'unsubscribe_url', sample: 'https://example.com/unsubscribe' },
];

export type Vars = Record<string, unknown>;

export function sampleVars(orgName = 'Your Company'): Vars {
  const v: Vars = {};
  for (const { key, sample } of TEMPLATE_VARIABLES) setPath(v, key, key === 'org.name' ? orgName : sample);
  return v;
}

function setPath(target: Vars, path: string, value: unknown) {
  const parts = path.split('.');
  let cur = target;
  for (const p of parts.slice(0, -1)) cur = (cur[p] ??= {}) as Vars;
  cur[parts[parts.length - 1]!] = value;
}

function lookup(vars: Vars, path: string): string {
  let cur: unknown = vars;
  for (const k of path.split('.')) {
    if (cur && typeof cur === 'object' && Object.hasOwn(cur, k)) cur = (cur as Record<string, unknown>)[k];
    else return '';
  }
  return cur === undefined || cur === null ? '' : String(cur);
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** Raw substitution (text/plain and SMS). */
export function renderText(template: string, vars: Vars): string {
  return template.replace(PLACEHOLDER, (_, path: string) => lookup(vars, path));
}

/** Fully escaped HTML fragment: literal text and values are both escaped; newlines become <br>; URLs become links. */
export function renderHtml(template: string, vars: Vars): string {
  let out = '';
  let last = 0;
  for (const m of template.matchAll(PLACEHOLDER)) {
    out += escapeHtml(template.slice(last, m.index));
    out += escapeHtml(lookup(vars, m[1]!));
    last = m.index + m[0].length;
  }
  out += escapeHtml(template.slice(last));
  // Input is already escaped, so no quote/angle bracket can appear inside the matched URL.
  out = out.replace(/(https?:\/\/[^\s<>"']+)/g, '<a href="$1">$1</a>');
  return out.replace(/\r?\n/g, '<br>\n');
}

/** Variable paths referenced by a template (for validation hints in the UI). */
export function usedVariables(template: string): string[] {
  return [...new Set([...template.matchAll(PLACEHOLDER)].map((m) => m[1]!))];
}
