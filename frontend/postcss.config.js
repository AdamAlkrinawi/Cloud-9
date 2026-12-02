import { fileURLToPath } from 'node:url'

// Tailwind is for the dashboard page (dashboard.html). The config path is explicit so it is found
// whichever folder the dev server is started from.
export default {
  plugins: {
    tailwindcss: { config: fileURLToPath(new URL('./tailwind.config.js', import.meta.url)) },
    autoprefixer: {},
  },
}
