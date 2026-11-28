# 670Biz Design System

Source of truth: the official logo files in `Brand/670biz/` (copied to
`apps/web/public/brand/`). Tokens live in
[`apps/web/src/styles/globals.css`](../apps/web/src/styles/globals.css) and are
exposed to Tailwind in [`apps/web/tailwind.config.ts`](../apps/web/tailwind.config.ts).

## 1. Colors extracted from the logo

| Token | Hex | Where it appears in the logo |
|---|---|---|
| `brand-primary` | `#0B4F5C` | "670" wordmark, icon tile (deep teal) |
| `brand-accent` | `#E6511A` | "Biz" wordmark, growth arrow (vivid orange) |
| `brand-secondary` | `#2E5058` | Tagline "Your Business, All in One" (slate teal) |
| `light surface` | `#F8FAFC` | Chart bars, reversed icon tile |
| `accent on dark` | `#FF7A45` | "Biz" in the reversed logo |

The icon tile uses a 28/120 corner radius (≈ 23%); the UI radius token
(`--radius: 0.625rem`) keeps controls in the same rounded, friendly family as the
rounded-stroke wordmark.

## 2. Accessibility findings (WCAG AA)

| Pair | Ratio | Verdict |
|---|---|---|
| `#0B4F5C` on white | 9.18:1 | AAA, use for text and buttons |
| white on `#0B4F5C` | 9.18:1 | AAA |
| `#E6511A` on white | **3.78:1** | Fails 4.5:1 for body text; passes 3:1 for graphics and large text |
| white on `#E6511A` | **3.78:1** | **Do not** put small white text on the raw brand orange |
| white on `#C14315` (`accent-strong`) | 5.15:1 | AA, used for orange buttons and links |
| `#FF7A45` on dark bg `#081518` | 7.18:1 | AA/AAA, used as accent in dark mode |
| `#4B6670` (muted) on white | 6.12:1 | AA |
| `#8FA9AF` (muted, dark) on `#081518` | 7.48:1 | AAA |

Rule of thumb: the raw logo orange is for fills, icons, chart series, and large
display text. Anything with small text on orange uses `brand-accent-strong`.

## 3. Token reference

### Semantic tokens (flip with theme)
`background`, `foreground`, `surface`, `surface-raised`, `surface-sunken`,
`border`, `border-strong`, `muted-foreground`, `ring`,
`brand-primary(-hover/-fg)`, `brand-secondary(-fg)`, `brand-accent(-strong/-fg)`,
`brand-tint`, `success|warning|danger|info` (+ `-soft`), `chart-1..6`.

| | Light | Dark |
|---|---|---|
| background | `#F8FAFC` | `#081518` |
| surface | `#FFFFFF` | `#0D1E22` |
| surface-raised | `#FFFFFF` | `#13292E` |
| border | `#D5E0E3` | `#1F3A40` |
| foreground | `#0B1F24` | `#E8F1F3` |
| brand-primary | `#0B4F5C` | `#59BCCF` |
| brand-accent | `#E6511A` | `#FF7A45` |
| success / warning / danger / info | `#15803D / #B45309 / #B91C1C / #0369A1` | `#4ADE80 / #FBBF24 / #F87171 / #38BDF8` |

### Raw brand scales (theme-independent)
`teal-50…950` (800 = logo teal) and `orange-50…950` (500 = logo orange).

## 4. Theming mechanics

- Tokens are RGB channels, so `bg-brand-primary/10` works.
- Dark mode is applied by `<html data-theme="dark">`. `ThemeProvider` (Phase 2)
  always writes this attribute (resolving "system" from `prefers-color-scheme`).
  A CSS-only `prefers-color-scheme` fallback exists for no-JS renders.
- `prefers-reduced-motion` disables CSS animation globally; Framer Motion code
  must also gate parallax with `useReducedMotion()`.
- Money and ledger cells use tabular numerals (`.tabular`).

## 5. White-label rebranding (client portal and licensed installs)

Organizations can override `--brand-primary` / `--brand-accent` at runtime from
`Organization.brandPrimaryHex` / `brandAccentHex`. The web app converts hex to
RGB channels and injects them on the portal root. A contrast guard (Phase 2)
rejects values whose text/background pair falls under 4.5:1.

## 6. Logo usage

| File | Use |
|---|---|
| `logo.svg` | Marketing header/footer on light backgrounds (with tagline) |
| `logo-reversed.svg` | Same, on dark backgrounds |
| `logo-compact.svg` | Navbar, dashboard header, invoices and PDFs |
| `logo-compact-reversed.svg` | Dark navbar and footer |
| `logo-icon.svg` | Favicon, app icon, collapsed sidebar, `<BrandLoader />` base shape |
| `logo-icon-reversed.svg` | Icon on teal or dark surfaces |

The loader animation (Phase 2) draws the icon's two stroke groups: bars rise in
sequence, then the orange arrow path draws along its length (`stroke-dashoffset`),
followed by a short pulse and fade-out.

## 7. Typography

The wordmark is a rounded geometric sans. UI font: **Inter** (`--font-sans`);
display headings: **Nunito** or **Quicksand** (`--font-display`), the closest free
match. Mono: **JetBrains Mono**. Loaded via `next/font` in Phase 2. Swap in
the one-line `next/font` call if you have a licensed brand typeface.

## 8. `<BrandLoader />` (built)

`apps/web/src/components/brand/brand-loader.tsx`. Variants: `inline`, `overlay` (covers a `relative` parent, used while quote/checkout forms submit and PDFs/archives prepare) and `fullscreen` (first-load `AppSplash`, once per session, and route `loading.tsx`). Uses the logo's own geometry; tile/bar colors come from `--logo-tile` / `--logo-bars` so it flips to the reversed logo in dark mode.
