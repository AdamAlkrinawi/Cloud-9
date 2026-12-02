import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const page = (name) => fileURLToPath(new URL(name, import.meta.url))

// The UI talks to the one team server (backend/, port 8000). Override with VITE_API=http://<ip>:8000
// Two pages: the dashboard (index.html) and the 3D earthquake simulator (simulator.html), which
// sends its reports to the same server with POST /events.
const input = { main: page('index.html') }
if (existsSync(page('simulator.html'))) input.simulator = page('simulator.html')

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, host: true },
  // three.js alone is ~700 kB (the simulator page only; the dashboard bundle stays ~290 kB)
  build: { rollupOptions: { input }, chunkSizeWarningLimit: 900 },
})
