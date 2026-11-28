import type { Config } from 'tailwindcss';

/**
 * 670Biz Tailwind theme.
 *
 * Semantic colors read CSS variables defined in `src/styles/globals.css`
 * (RGB channels, so `/opacity` modifiers work). Raw brand scales are exposed
 * as `teal-*` and `orange-*` for charts, illustrations and marketing art; the
 * 800 (teal) and 500 (orange) stops are the exact logo colors.
 */
const withAlpha = (variable: string) => `rgb(var(${variable}) / <alpha-value>)`;

const config: Config = {
  darkMode: ['selector', '[data-theme="dark"]'],
  content: [
    './src/**/*.{ts,tsx,mdx}',
    '../../packages/ui/src/**/*.{ts,tsx}',
  ],
  theme: {
    container: {
      center: true,
      padding: { DEFAULT: '1rem', sm: '1.5rem', lg: '2rem' },
      screens: { '2xl': '1280px' },
    },
    extend: {
      colors: {
        brand: {
          primary: {
            DEFAULT: withAlpha('--brand-primary'),
            hover: withAlpha('--brand-primary-hover'),
            fg: withAlpha('--brand-primary-fg'),
          },
          secondary: {
            DEFAULT: withAlpha('--brand-secondary'),
            fg: withAlpha('--brand-secondary-fg'),
          },
          accent: {
            DEFAULT: withAlpha('--brand-accent'),
            strong: withAlpha('--brand-accent-strong'),
            'strong-hover': withAlpha('--brand-accent-strong-hover'),
            fg: withAlpha('--brand-accent-fg'),
          },
          tint: withAlpha('--brand-tint'),
        },
        background: withAlpha('--background'),
        foreground: withAlpha('--foreground'),
        surface: {
          DEFAULT: withAlpha('--surface'),
          raised: withAlpha('--surface-raised'),
          sunken: withAlpha('--surface-sunken'),
        },
        border: {
          DEFAULT: withAlpha('--border'),
          strong: withAlpha('--border-strong'),
        },
        muted: { foreground: withAlpha('--muted-foreground') },
        ring: withAlpha('--ring'),
        success: { DEFAULT: withAlpha('--success'), soft: withAlpha('--success-soft') },
        warning: { DEFAULT: withAlpha('--warning'), soft: withAlpha('--warning-soft') },
        danger: { DEFAULT: withAlpha('--danger'), soft: withAlpha('--danger-soft') },
        info: { DEFAULT: withAlpha('--info'), soft: withAlpha('--info-soft') },
        chart: {
          1: withAlpha('--chart-1'),
          2: withAlpha('--chart-2'),
          3: withAlpha('--chart-3'),
          4: withAlpha('--chart-4'),
          5: withAlpha('--chart-5'),
          6: withAlpha('--chart-6'),
        },
        // Raw brand scales (static; theme-independent). 800 / 500 = logo colors.
        teal: {
          50: '#EFF9FB',
          100: '#DBF1F6',
          200: '#ADEAF5',
          300: '#76DBEF',
          400: '#40CDE8',
          500: '#19B4D2',
          600: '#148DA4',
          700: '#0F6E80',
          800: '#0B4F5C',
          900: '#083740',
          950: '#041F24',
        },
        orange: {
          50: '#FCF5F3',
          100: '#F8E8E2',
          200: '#F8CEBF',
          300: '#F3AF95',
          400: '#ED855E',
          500: '#E6511A',
          600: '#C14315',
          700: '#A13812',
          800: '#812D0E',
          900: '#61220B',
          950: '#371306',
        },
      },
      borderRadius: {
        lg: 'var(--radius)',
        md: 'calc(var(--radius) - 2px)',
        sm: 'calc(var(--radius) - 4px)',
        xl: 'calc(var(--radius) + 4px)',
        '2xl': 'calc(var(--radius) + 10px)',
      },
      boxShadow: {
        sm: 'var(--shadow-sm)',
        md: 'var(--shadow-md)',
        lg: 'var(--shadow-lg)',
      },
      fontFamily: {
        sans: ['var(--font-sans)', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        mono: ['var(--font-mono)', 'ui-monospace', 'SFMono-Regular', 'monospace'],
        // Logo wordmark is a rounded geometric sans; Nunito/Quicksand are closest on Google Fonts.
        display: ['var(--font-display)', 'var(--font-sans)', 'sans-serif'],
      },
      transitionTimingFunction: {
        brand: 'var(--ease-brand)',
      },
      keyframes: {
        'accordion-down': {
          from: { height: '0' },
          to: { height: 'var(--radix-accordion-content-height)' },
        },
        'accordion-up': {
          from: { height: 'var(--radix-accordion-content-height)' },
          to: { height: '0' },
        },
        'fade-up': {
          from: { opacity: '0', transform: 'translateY(8px)' },
          to: { opacity: '1', transform: 'translateY(0)' },
        },
      },
      animation: {
        'accordion-down': 'accordion-down 0.2s ease-out',
        'accordion-up': 'accordion-up 0.2s ease-out',
        'fade-up': 'fade-up 0.4s var(--ease-brand) both',
        'brand-pulse': 'brand-pulse 1.6s ease-in-out infinite',
      },
    },
  },
  plugins: [],
};

export default config;
