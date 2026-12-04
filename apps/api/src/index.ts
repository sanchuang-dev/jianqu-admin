import { serve } from '@hono/node-server'
import { createApp } from './app.js'
import { loadConfig } from './config.js'
import { openDatabase } from './db/client.js'
const config = loadConfig()
const database = await openDatabase(config)
const server = serve({ fetch: createApp(database, config).fetch, hostname: config.host, port: config.port })
process.stdout.write(JSON.stringify({ event: 'server.started', host: config.host, port: config.port }) + '\n')
let closing = false
function shutdown() {
  if (closing) return
  closing = true
  server.close(() => database.close())
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
