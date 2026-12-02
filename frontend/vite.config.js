import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const page = (name) => fileURLToPath(new URL(name, import.meta.url))

// Three pages, all talking to the one team server (backend/, port 8000, open CORS):
//   index.html      the command console (src/main.jsx)
//   dashboard.html  the COP dashboard and the live cyber monitor (src/main.tsx)
//   simulator.html  the 3D simulator of the city (three.js); it sends its reports with POST /events
// Another server: VITE_API_URL=http://<ip>:8000 npm run dev
const input = { main: page('index.html') }
for (const name of ['dashboard', 'simulator']) {
  if (existsSync(page(`${name}.html`))) input[name] = page(`${name}.html`)
}

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, host: true },
  // three.js alone is ~700 kB (the simulator page only; the console bundle stays ~290 kB)
  build: { rollupOptions: { input }, chunkSizeWarningLimit: 900 },
})
