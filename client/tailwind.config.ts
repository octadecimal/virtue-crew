import type { Config } from 'tailwindcss';

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        background: '#101010',
        foreground: '#f0f0f0',
        card: '#1c1c1c',
        secondary: '#262626',
        muted: '#b8b8b8',
        border: '#3b3b3b',
        input: '#808080',
        primary: '#e9a45f',
        'primary-foreground': '#211509',
        ring: '#f3b97a',
        success: '#8fd7a3',
        error: '#ffab9f',
      },
    },
  },
} satisfies Config;
