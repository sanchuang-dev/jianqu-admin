import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import type { Client } from '@libsql/client'
import { healthSchema, maxTranscriptionBytes } from '@starter/contracts'
import { databaseFor } from './db/client.js'
import { connectionGate } from './db/connection-gate.js'
import { authRoutes } from './auth/routes.js'
import { sosAdminRoutes } from './sos/admin-routes.js'
import { drillAdminRoutes, drillDeviceRoutes } from './sos/drill-routes.js'
import { sosRoutes } from './sos/routes.js'
import { recordRoutes } from './records/routes.js'
import { systemRoutes } from './system/routes.js'
import { deviceIdentityRoutes, deviceEnvironmentGuard } from './devices/identity-routes.js'
import { deviceRoutes } from './devices/routes.js'
import { appOpsRoutes } from './app-ops/routes.js'
import {taskAdminRoutes} from './app-ops/task-admin-routes.js'
import {taskDeviceRoutes} from './app-ops/task-device-routes.js'
import { voiceUsageRoutes } from './voice/usage-routes.js'
import { llmRoutes } from './llm/routes.js'
import { voiceGrantRoutes } from './voice/grant-routes.js'
import { voiceSettingsRoutes } from './voice/settings-routes.js'
import type { MiniVoice } from './voice/mini.js'
import { voiceRoutes, xiaonuanRoutes } from './voice/routes.js'
import { rentalAdminRoutes } from './rental/routes.js'
import { rentalDeviceRoutes } from './rental/device-routes.js'
import { accountRoutes } from './accounts/routes.js'
import { loadConfig, type Config } from './config.js'
import { fail, type Env } from './http.js'
import { diagnosisRoutes } from './wechat-pay/diagnosis-routes.js'
import { paymentChannelRoutes } from './wechat-pay/candidate-routes.js'
import { channelRuntime } from './wechat-pay/channel-runtime.js'
import { runtimeRoutes } from './wechat-pay/runtime-routes.js'
import { nativeAdminRoutes } from './rental/native-admin.js'
import { nativeCoordinator } from './rental/native-coordinator.js'
import { acceptNativeNotification } from './rental/native-payment.js'
import { computeAdminRoutes, type AdminPool } from './compute/admin.js'

const gates = new WeakMap<Client, ReturnType<typeof connectionGate>>()
export function gateFor(database: Client) {
  const run = gates.get(database) ?? connectionGate()
  gates.set(database, run)
  return run
}
export function createApp(database: Client, config: Config = loadConfig({}), nativeFetch: typeof fetch = fetch, compute?: AdminPool, mini?: MiniVoice) {
  const db = databaseFor(database)
  const app = new Hono<Env>()
  const runtime = channelRuntime(db, config, nativeFetch)
  const run = gateFor(database)
  const coordinator = runtime.mode !== 'disabled' ? nativeCoordinator(db, runtime, run) : null
  app.use('*', async (c, next) => {
    c.set('requestId', randomUUID())
    c.header('X-Request-Id', c.get('requestId'))
    await next()
  })
  app.use('/device/v1/*', deviceEnvironmentGuard(config))
  const jsonBodyLimit = bodyLimit({ maxSize: 16384, onError: c => fail(c, 'body_too_large') })
  app.use('*', async (c, next) => {
    // APK uploads enforce their own streaming bound after authentication.
    if (c.req.method === 'POST' && /^\/app-ops\/apps\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/versions$/.test(c.req.path)) return next()
    if (c.req.method === 'POST' && c.req.path === '/device/v1/app-ops/poll') return bodyLimit({maxSize:65536,onError:c=>fail(c,'body_too_large')})(c,next)
    if (c.req.method === 'POST' && c.req.path === '/device/v1/voice/transcribe') {
      return bodyLimit({ maxSize: maxTranscriptionBytes, onError: ctx => {
        // The HTTP/1 adapter can reject the declared length before consuming the upload.
        ctx.header('Connection', 'close')
        return fail(ctx, 'body_too_large')
      } })(c, next)
    }
    return jsonBodyLimit(c, next)
  })
  app.use('*',async(c,next)=>{
    // A voice turn releases the shared DB connection before streaming from the upstreams.
    if (c.req.path === '/device/v1/voice/turn' || c.req.path === '/device/v1/voice/transcribe') return next()
    if (c.req.path === '/llms' || c.req.path.startsWith('/llms/')) return next()
    if (c.req.path === '/voice/settings' || c.req.path.startsWith('/voice/settings/')) return next()
    // Native routes gate each database phase themselves, never the external I/O.
    if (c.req.path.startsWith('/app-ops/') || c.req.path.startsWith('/device/v1/app-ops/') || /^\/devices\/[^/]+\/app-ops(?:\/distribution)?$/.test(c.req.path) || c.req.path === '/rental/payment-channel/runtime' || c.req.path === '/rental/payment-channel/diagnosis' || c.req.path === '/device/v1/rental-orders' || c.req.path.startsWith('/device/v1/rental-orders/') || c.req.path === '/payments/wechat/notify' || /^\/rental\/orders\/[^/]+\/reconcile$/.test(c.req.path)) return next()
    const devicePairing = /^\/devices\/[^/]+\/(?:pairing-code|mini-pairing(?:\/status)?|revoke)$/.test(c.req.path)
    const exclusive = c.req.method === 'POST' && (c.req.path.startsWith('/compute/') || c.req.path === '/device/v1/sos' ||
      c.req.path === '/device/v1/sos/mini-drill' || c.req.path === '/device/v1/enroll' ||
      devicePairing ||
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
  if (config.deviceBinding?.environment === 'TEST' && config.computeHome) {
    app.route('/device/v1', drillDeviceRoutes(db, config))
    app.route('/sos/drill', drillAdminRoutes(db, config))
  }
  app.route('/device/v1', sosRoutes(db, config))
  app.route('/sos', sosAdminRoutes(db, config))
  app.route('/records', recordRoutes(db, config))
  app.route('/system', systemRoutes(db, config))
  app.route('/accounts', accountRoutes(db, config))
  app.route('/device/v1', deviceIdentityRoutes(db,config))
  app.route('/llms', llmRoutes(db, config, run))
  app.route('/voice/settings', voiceSettingsRoutes(db, config, run))
  app.route('/voice', voiceUsageRoutes(db))
  app.route('/device/v1/voice', voiceRoutes(db, config, run, mini))
  app.route('/device/v1/xiaonuan', xiaonuanRoutes(db, config, mini))
  app.route('/device/v1', rentalDeviceRoutes(db,config,run,coordinator,runtime))
  // Hono dispatches HEAD as GET; the request method still distinguishes the safe probe.
  app.get('/payments/wechat/notify', c => {
    c.header('Cache-Control', 'no-store')
    if (c.req.method !== 'HEAD' || !config.deviceBinding) return fail(c, 'not_found')
    c.header('X-Jianqu-Notify-Probe', 'v1-' + config.deviceBinding.environment)
    return c.body(null, 204)
  })
  app.post('/payments/wechat/notify', async c => {
    c.header('Cache-Control', 'no-store')
    const protocols = await run(false, () => runtime.notificationProtocols(c.req.header('Wechatpay-Serial')??''))
    if (!protocols.length) return fail(c, 'not_found')
    const raw = Buffer.from(await c.req.arrayBuffer())
    if (runtime.mode === 'legacy') {
      const result = await acceptNativeNotification(db, protocols[0]!, raw, c.req.raw.headers, c.get('requestId'), run)
      return result.ok ? c.body(null,204) : fail(c,result.code)
    }
    for (const protocol of protocols) {
      const decoded = protocol.decodeNotification(raw,c.req.raw.headers)
      if (!decoded) continue
      const result = await acceptNativeNotification(db, protocol, raw, c.req.raw.headers, c.get('requestId'), run)
      if (result.ok) return c.body(null, 204)
    }
    return fail(c, 'payment_mismatch')
  })
  const taskAdmin=taskAdminRoutes(db,config,run)
  app.route('/',taskAdmin)
  app.route('/device/v1/app-ops',taskDeviceRoutes(db,config,run))
  app.route('/app-ops', appOpsRoutes(db, config, run))
  app.route('/compute', computeAdminRoutes(db, config, config.environment === 'test' || config.computeHome ? compute : undefined))
  app.route('/devices', voiceGrantRoutes(db, config, mini))
  app.route('/devices', deviceRoutes(db, config))
  app.route('/rental/payment-channel/diagnosis', diagnosisRoutes(db, config, run, nativeFetch))
  app.route('/rental/payment-channel/runtime', runtimeRoutes(db, config, run, runtime))
  app.route('/rental/payment-channel', paymentChannelRoutes(db, config, runtime))
  app.route('/rental', nativeAdminRoutes(db,config,run,coordinator))
  app.route('/rental', rentalAdminRoutes(db, config))
  return Object.assign(app, { reconcileNativePayments: () => coordinator?.sweep() ?? Promise.resolve(), stopNativeReconciliation: () => coordinator?.stop() })
}
