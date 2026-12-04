import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import ports from '../../dev-ports.json' with { type: 'json' }
export default defineConfig({
  plugins: [react()],
  optimizeDeps: { exclude: ['@starter/contracts', '@starter/api-client'] },
  server: { host: '127.0.0.1', port: ports.admin, strictPort: true, proxy: {
    '/api': { target: 'http://127.0.0.1:' + ports.api, rewrite: path => path.replace(/^\/api/, '') }
  } },
})
