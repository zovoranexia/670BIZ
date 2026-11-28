/**
 * White-label colour handling for the client portal.
 *
 * The organization supplies a primary and an accent colour (#RRGGBB, validated by the API; the primary is already
 * checked for AA contrast with white text). Here they are turned into the design-token overrides used by the shared UI
 * kit (`--brand-primary`, `--brand-primary-hover`, `--brand-primary-fg`, `--brand-accent-strong`, ...), as space separated
 * RGB channels. Light and dark themes get separate values so text and buttons stay WCAG AA (4.5:1) in both.
 */
type Rgb = [number, number, number];

const HEX = /^#[0-9a-fA-F]{6}$/;

export const isHex = (v: string | null | undefined): v is string => !!v && HEX.test(v);

export function hexToRgb(hex: string): Rgb {
  return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
}

const channel = (v: number) => {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
export const luminance = ([r, g, b]: Rgb) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
export function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const WHITE: Rgb = [255, 255, 255];
const BLACK: Rgb = [0, 0, 0];
/** Dark-theme page and card backgrounds from globals.css (#081518, #0D1E22). */
const DARK_BG: Rgb = [8, 21, 24];
const DARK_SURFACE: Rgb = [13, 30, 34];
const LIGHT_SURFACE: Rgb = [255, 255, 255];

/** Linear mix: t = 0 returns a, t = 1 returns b. */
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [0, 1, 2].map((i) => Math.round(a[i]! + (b[i]! - a[i]!) * t)) as Rgb;
const css = (c: Rgb) => c.join(' ');

/** Black or white, whichever reads better on `bg`. */
export const readableOn = (bg: Rgb): Rgb => (contrast(bg, WHITE) >= contrast(bg, BLACK) ? WHITE : BLACK);

/** Moves `base` towards `toward` in 5% steps until it reaches `min`:1 against every background in `against`. */
function adjust(base: Rgb, toward: Rgb, against: Rgb[], min = 4.5): Rgb {
  for (let i = 0; i <= 20; i++) {
    const c = mix(base, toward, i / 20);
    if (against.every((bg) => contrast(c, bg) >= min)) return c;
  }
  return toward;
}

interface TokenSet {
  primary: Rgb;
  hover: Rgb;
  fg: Rgb;
  accent: Rgb;
  accentStrong: Rgb;
  accentStrongHover: Rgb;
  accentFg: Rgb;
  tint: Rgb;
}

function lightTokens(primaryHex: string | null, accentHex: string | null): Partial<TokenSet> {
  const out: Partial<TokenSet> = {};
  if (isHex(primaryHex)) {
    // Text and fills must read on the white card: darken until AA against white, then pick the label colour.
    const primary = adjust(hexToRgb(primaryHex), BLACK, [LIGHT_SURFACE]);
    out.primary = primary;
    out.hover = mix(primary, BLACK, 0.15);
    out.fg = readableOn(primary);
    out.tint = mix(primary, WHITE, 0.92);
  }
  if (isHex(accentHex)) {
    const accent = hexToRgb(accentHex);
    const strong = adjust(accent, BLACK, [WHITE]);
    out.accent = accent;
    out.accentStrong = strong;
    out.accentStrongHover = mix(strong, BLACK, 0.15);
    out.accentFg = readableOn(strong);
  }
  return out;
}

function darkTokens(primaryHex: string | null, accentHex: string | null): Partial<TokenSet> {
  const out: Partial<TokenSet> = {};
  if (isHex(primaryHex)) {
    // Lighten until the colour is readable as text on the dark surfaces; the label on top is then black or white.
    const primary = adjust(hexToRgb(primaryHex), WHITE, [DARK_BG, DARK_SURFACE]);
    out.primary = primary;
    out.hover = mix(primary, WHITE, 0.15);
    out.fg = readableOn(primary);
    out.tint = mix(primary, DARK_SURFACE, 0.82);
  }
  if (isHex(accentHex)) {
    const strong = adjust(hexToRgb(accentHex), WHITE, [DARK_BG, DARK_SURFACE]);
    out.accent = strong;
    out.accentStrong = strong;
    out.accentStrongHover = mix(strong, WHITE, 0.15);
    out.accentFg = readableOn(strong);
  }
  return out;
}

function decls(t: Partial<TokenSet>): string {
  const rows: [string, Rgb | undefined][] = [
    ['--brand-primary', t.primary],
    ['--brand-primary-hover', t.hover],
    ['--brand-primary-fg', t.fg],
    ['--brand-accent', t.accent],
    ['--brand-accent-strong', t.accentStrong],
    ['--brand-accent-strong-hover', t.accentStrongHover],
    ['--brand-accent-fg', t.accentFg],
    ['--brand-tint', t.tint],
  ];
  return rows.filter((r): r is [string, Rgb] => !!r[1]).map(([k, v]) => `${k}:${css(v)};`).join('');
}

/**
 * Scoped stylesheet text for `.portal-root` (never leaks to other pages). Only values derived from validated hex
 * digits are interpolated, so the result cannot carry markup or foreign CSS. Returns '' when the org has no brand colours.
 */
export function brandCss(primaryHex: string | null | undefined, accentHex: string | null | undefined): string {
  const p = isHex(primaryHex) ? primaryHex : null;
  const a = isHex(accentHex) ? accentHex : null;
  if (!p && !a) return '';
  const light = decls(lightTokens(p, a));
  const dark = decls(darkTokens(p, a));
  // `body:has(.portal-root)` also covers dialogs, which Radix renders in a portal under <body> (outside .portal-root).
  const scope = (prefix: string) => `${prefix}.portal-root,${prefix}body:has(.portal-root)`;
  const darkSel = [":root[data-theme='dark'] ", ':root.dark '].map(scope).join(',');
  return `${scope('')}{${light}}${darkSel}{${dark}}`;
}
