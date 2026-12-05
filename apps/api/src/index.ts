import { serve } from '@hono/node-server'
import { createApp } from './app.js'
import { loadConfig } from './config.js'
import { openDatabase } from './db/client.js'
const config = loadConfig()
const database = await openDatabase(config)
const app = createApp(database, config)
let closing = false
let timer: ReturnType<typeof setTimeout> | undefined
let activeSweep: Promise<void> = Promise.resolve()
function scheduleSweep() {
  if (closing || !config.nativeCredentials) return
  timer = setTimeout(() => {
    activeSweep = app.reconcileNativePayments().catch(() => {
      process.stderr.write(JSON.stringify({ event: 'native.sweep.failed' }) + '\n')
    }).finally(scheduleSweep)
  }, 30_000)
  timer.unref()
}
const server = serve({ fetch: app.fetch, hostname: config.host, port: config.port })
process.stdout.write(JSON.stringify({ event: 'server.started', host: config.host, port: config.port }) + '\n')
scheduleSweep()
function shutdown() {
  if (closing) return
  closing = true
  if (timer) clearTimeout(timer)
  app.stopNativeReconciliation()
  server.close(() => { void activeSweep.finally(() => database.close()) })
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
