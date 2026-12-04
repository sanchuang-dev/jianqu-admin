import { Hono } from 'hono'
import { readSession } from '../auth/session.js'
import { fail, type Env } from '../http.js'
import type { Database } from '../db/client.js'
import type { Config } from '../config.js'
import { createRuntimeSampler } from './runtime.js'
import { auditRoutes } from '../audit/routes.js'

export function systemRoutes(db: Database, config: Config) {
  const routes = new Hono<Env>()
  const sample = createRuntimeSampler(db, config)
  routes.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    const session = await readSession(c, db)
    if (!session) return fail(c, 'unauthenticated')
    if (session.user.role !== 'admin') return fail(c, 'forbidden')
    await next()
  })
  routes.get('/runtime', async c => c.json(await sample()))
  routes.route('/audit', auditRoutes(db))
  return routes
}
