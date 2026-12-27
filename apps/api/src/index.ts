import { serve } from '@hono/node-server'
import { createApp } from './app.js'
import { loadConfig } from './config.js'
import { openDatabase } from './db/client.js'
import { startResident } from './compute/resident.js'
const config = loadConfig()
const database = await openDatabase(config)
const resident = config.computeHome ? await startResident(database, config.computeHome).catch(() => {
  console.error('compute.start_failed')
  return undefined
}) : undefined
const app = createApp(database, config, fetch, resident?.admin)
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
  const stopped = Promise.allSettled([activeSweep, resident?.stop()])
  server.close(() => { void stopped.then(() => database.close()) })
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
