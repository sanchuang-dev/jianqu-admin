import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import ports from '../../dev-ports.json' with { type: 'json' }
// Isolated acceptance runs may override the loopback port and API target without
// changing the shared development ports.
const adminPort = Number(process.env.ADMIN_PORT ?? ports.admin)
const apiTarget = process.env.ADMIN_API_TARGET ?? 'http://127.0.0.1:' + ports.api
export default defineConfig({
  plugins: [react()],
  optimizeDeps: { exclude: ['@starter/contracts', '@starter/api-client'] },
  server: { host: '127.0.0.1', port: adminPort, strictPort: true, proxy: {
    '/api': { target: apiTarget, rewrite: path => path.replace(/^\/api/, '') }
  } },
})
