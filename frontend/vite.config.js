import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// The UI talks to the one team server (backend/, port 8000). Override with VITE_API=http://<ip>:8000
export default defineConfig({
  plugins: [react()],
  server: { port: 5173, host: true },
})
