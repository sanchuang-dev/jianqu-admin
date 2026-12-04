import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import type { Client } from '@libsql/client'
import { healthSchema } from '@starter/contracts'
import { databaseFor } from './db/client.js'
import { authRoutes } from './auth/routes.js'
import { recordRoutes } from './records/routes.js'
import { systemRoutes } from './system/routes.js'
import { deviceRoutes } from './devices/routes.js'
import { accountRoutes } from './accounts/routes.js'
import { loadConfig, type Config } from './config.js'
import { fail, type Env } from './http.js'
export function createApp(database: Client, config: Config = loadConfig({})) {
  const db = databaseFor(database)
  const app = new Hono<Env>()
  app.use('*', async (c, next) => {
    c.set('requestId', randomUUID())
    c.header('X-Request-Id', c.get('requestId'))
    await next()
  })
  app.use('*', bodyLimit({ maxSize: 16384, onError: c => fail(c, 'body_too_large') }))
  app.onError((_error, c) => {
    process.stderr.write(JSON.stringify({ event: 'request.failed', requestId: c.get('requestId') }) + '\n')
    return fail(c, 'internal_error')
  })
  app.notFound(c => fail(c, 'not_found'))
  app.get('/healthz', async c => {
    try {
      const result = await db.get<{ ready: number }>(sql`select 1 as ready`)
      if (result?.ready !== 1) return fail(c, 'database_unavailable')
      return c.json(healthSchema.parse({ status: 'ok', database: 'ready' }))
    } catch { return fail(c, 'database_unavailable') }
  })
  app.route('/auth', authRoutes(db, config))
  app.route('/records', recordRoutes(db, config))
  app.route('/system', systemRoutes(db, config))
  app.route('/accounts', accountRoutes(db, config))
  app.route('/devices', deviceRoutes(db, config))
  return app
}
