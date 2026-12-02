import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// The backend (port 8000) has open CORS, so the dashboard talks to it directly.
// Override with VITE_API_URL, e.g. VITE_API_URL=http://192.168.1.20:8000 for a shared LAN server.
export default defineConfig({
  plugins: [react()],
  server: { port: 5173 },
})
