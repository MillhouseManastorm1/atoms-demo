import type { Config } from 'tailwindcss';

/**
 * M0 only wires the design tokens that later milestones (M1+) reuse:
 * warm paper background #F7F7F5, pure white cards, electric indigo #4F6BFF.
 * No workspace UI is built in M0.
 */
const config: Config = {
  content: ['./src/**/*.{ts,tsx,mdx}'],
  theme: {
    extend: {
      colors: {
        paper: '#F7F7F5',
        indigo: {
          500: '#4F6BFF',
          50: '#EBF0FF',
        },
      },
      fontFamily: {
        serif: ['Georgia', 'Source Serif 4', 'ui-serif', 'serif'],
        sans: ['ui-sans-serif', 'system-ui', 'Inter', 'sans-serif'],
        mono: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
      },
    },
  },
  plugins: [],
};

export default config;
