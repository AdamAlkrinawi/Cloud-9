/** @type {import('tailwindcss').Config} */
export default {
  content: { relative: true, files: ['./dashboard.html', './src/**/*.{ts,tsx}'] },
  theme: {
    extend: {
      colors: {
        ops: {
          bg: '#070b14',
          panel: '#0d1424',
          panel2: '#111a2e',
          border: '#1e2a44',
          muted: '#7f8ba7',
        },
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', 'Segoe UI', 'sans-serif'],
        mono: ['JetBrains Mono', 'Consolas', 'monospace'],
      },
    },
  },
  plugins: [],
}
