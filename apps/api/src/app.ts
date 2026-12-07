import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import type { Client } from '@libsql/client'
import { healthSchema } from '@starter/contracts'
import { databaseFor } from './db/client.js'
import { connectionGate } from './db/connection-gate.js'
import { authRoutes } from './auth/routes.js'
import { recordRoutes } from './records/routes.js'
import { systemRoutes } from './system/routes.js'
import { deviceIdentityRoutes, deviceEnvironmentGuard } from './devices/identity-routes.js'
import { deviceRoutes } from './devices/routes.js'
import { rentalAdminRoutes } from './rental/routes.js'
import { rentalDeviceRoutes } from './rental/device-routes.js'
import { accountRoutes } from './accounts/routes.js'
import { loadConfig, type Config } from './config.js'
import { fail, type Env } from './http.js'
import { diagnosisRoutes } from './wechat-pay/diagnosis-routes.js'
import { paymentChannelRoutes } from './wechat-pay/candidate-routes.js'
import { NativeProtocol } from './wechat-pay/native-protocol.js'
import { nativeAdminRoutes } from './rental/native-admin.js'
import { nativeCoordinator } from './rental/native-coordinator.js'
import { acceptNativeNotification } from './rental/native-payment.js'
const gates = new WeakMap<Client, ReturnType<typeof connectionGate>>()
export function createApp(database: Client, config: Config = loadConfig({}), nativeFetch: typeof fetch = fetch) {
  const db = databaseFor(database)
  const app = new Hono<Env>()
  const native = config.nativeCredentials ? new NativeProtocol(config.nativeCredentials, nativeFetch) : null
  const run = gates.get(database) ?? connectionGate()
  gates.set(database, run)
  const coordinator = native ? nativeCoordinator(db, native, run, config.nativeEnabled) : null
  app.use('*', async (c, next) => {
    c.set('requestId', randomUUID())
    c.header('X-Request-Id', c.get('requestId'))
    await next()
  })
  app.use('/device/v1/*', deviceEnvironmentGuard(config))
  app.use('*', bodyLimit({ maxSize: 16384, onError: c => fail(c, 'body_too_large') }))
  app.use('*',async(c,next)=>{
    // Native routes gate each database phase themselves, never the external I/O.
    if (c.req.path === '/rental/payment-channel/diagnosis' || c.req.path === '/device/v1/rental-orders' || c.req.path.startsWith('/device/v1/rental-orders/') || c.req.path === '/payments/wechat/notify' || /^\/rental\/orders\/[^/]+\/reconcile$/.test(c.req.path)) return next()
    const parts = c.req.path.split('/'), action = parts[3]
    const exclusive = c.req.method === 'POST' && (c.req.path === '/device/v1/enroll' ||
      (parts.length === 4 && parts[1] === 'devices' && (action === 'pairing-code' || action === 'revoke')) ||
      c.req.path.startsWith('/device/v1/payment-intents/') || c.req.path.startsWith('/rental/orders/'))
    await run(exclusive,next)
  })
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
  app.route('/device/v1', deviceIdentityRoutes(db,config))
  app.route('/device/v1', rentalDeviceRoutes(db,config,run,coordinator))
  // Hono dispatches HEAD as GET; the request method still distinguishes the safe probe.
  app.get('/payments/wechat/notify', c => {
    c.header('Cache-Control', 'no-store')
    if (c.req.method !== 'HEAD' || !config.deviceBinding) return fail(c, 'not_found')
    c.header('X-Jianqu-Notify-Probe', 'v1-' + config.deviceBinding.environment)
    return c.body(null, 204)
  })
  app.post('/payments/wechat/notify', async c => {
    c.header('Cache-Control', 'no-store')
    if (!native) return fail(c, 'not_found')
    // Signature verification requires the original, unparsed request bytes.
    const raw = Buffer.from(await c.req.arrayBuffer())
    const result = await acceptNativeNotification(db, native, raw, c.req.raw.headers, c.get('requestId'), run)
    if (!result.ok) return fail(c, result.code)
    return c.body(null, 204)
  })
  app.route('/devices', deviceRoutes(db, config))
  app.route('/rental/payment-channel/diagnosis', diagnosisRoutes(db, config, run, nativeFetch))
  app.route('/rental/payment-channel', paymentChannelRoutes(db, config))
  app.route('/rental', nativeAdminRoutes(db,config,run,coordinator))
  app.route('/rental', rentalAdminRoutes(db, config))
  return Object.assign(app, { reconcileNativePayments: () => coordinator?.sweep() ?? Promise.resolve(), stopNativeReconciliation: () => coordinator?.stop() })
}
