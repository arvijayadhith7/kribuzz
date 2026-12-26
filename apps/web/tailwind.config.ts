import type { Config } from 'tailwindcss';
export default {
  content: ['./app/**/*.{ts,tsx}', './components/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        pitch: { 50: '#ecfdf5', 100: '#d1fae5', 500: '#10b981', 600: '#059669', 700: '#047857', 800: '#065f46', 900: '#064e3b', 950: '#022c22' },
        ink: { 900: '#0b1210', 800: '#111b17', 700: '#18251f', 600: '#22332b', 500: '#31453b' },
      },
    },
  },
  plugins: [],
} satisfies Config;
