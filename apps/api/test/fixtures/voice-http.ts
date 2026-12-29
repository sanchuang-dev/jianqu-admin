import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { once } from 'node:events'
import { serve } from '@hono/node-server'
import { deviceEnrollSchema, devicePairingSchema, rentalOrderSchema, sessionSchema } from '@starter/contracts'
import { bootstrapAdmin } from '../../src/auth/bootstrap.js'
import { openDatabase, databaseFor } from '../../src/db/client.js'
import { loadConfig, type Config } from '../../src/config.js'
import type { MiniVoice } from '../../src/voice/mini.js'
import { createApp } from '../../src/app.js'

export async function voiceFixture(root: string, voice: Config['voice'], llmKey?: Buffer, mini?: MiniVoice) {
  const config = loadConfig({
    NODE_ENV: 'test', DEVICE_API_ENV: 'TEST', DEVICE_DB_ID: randomUUID(),
    DEVICE_PAIRING_KEY: randomBytes(32).toString('hex'), RENTAL_TEST_SIMULATED: '1',
    DATABASE_PATH: join(mkdtempSync(join(root, 'voice-')), 'isolated.sqlite'),
  })
  const db = await openDatabase(config)
  const app = createApp(db, { ...config, voice, llmKey }, fetch, undefined, mini)
  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
  async function close() {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
    db.close()
  }
  try {
    if (!server.listening) await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing HTTP port')
    const base = 'http://127.0.0.1:' + address.port
    const post = async (path: string, headers: Record<string, string>, body?: object, method: 'POST' | 'PUT' = 'POST') => {
      const res = await fetch(base + path, {
        method, redirect: 'error', headers: { ...headers, 'content-type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
      if (!res.ok) throw new Error('Fixture request failed: ' + path + ' ' + res.status)
      return res
    }
    const login = { username: 'voice-test', password: 'test-only-' + randomUUID() }
    await bootstrapAdmin(databaseFor(db), login)
    const origin = config.trustedOrigins[0]!
    const session = await post('/auth/login', { origin }, login)
    const admin = { origin, cookie: session.headers.get('set-cookie')!.split(';')[0]!,
      'x-csrf-token': sessionSchema.parse(await session.json()).csrfToken }
    const device = await post('/devices', admin, { assetCode: randomUUID(), displayName: '语音测试设备' })
    const { deviceId } = await device.json() as { deviceId: string }
    const path = '/devices/' + deviceId
    const { pairingCode } = devicePairingSchema.parse(await (await post(path + '/pairing-code', admin)).json())
    const env = { 'X-Jianqu-Environment': 'TEST' }
    const enrollment = await post('/device/v1/enroll', env, { pairingCode, installationId: randomUUID() })
    const identity = deviceEnrollSchema.parse(await enrollment.json())
    const headers = { ...env, Authorization: 'Bearer ' + identity.deviceToken }
    async function rent(beforeOrder?: () => void) {
      const response = await post('/rental/plans', admin, { code: 'VOICE-MONTH', name: '仅隔离联调', termMonths: 1, amountCents: 18000 })
      const { planId } = await response.json() as { planId: string }
      await post('/rental/plans/' + planId + '/status', admin, { status: 'published' }, 'PUT')
      beforeOrder?.()
      const order = await post('/device/v1/rental-orders', headers, { planId, idempotencyKey: randomUUID() })
      const { payment } = rentalOrderSchema.parse(await order.json())
      if (!payment?.simulated) throw new Error('Expected isolated simulation')
      await post('/device/v1/payment-intents/' + payment.intentId + '/simulate', headers)
    }
    const turn = (body: object, extra = {}, signal?: AbortSignal) => fetch(base + '/device/v1/voice/turn', {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json', accept: 'application/x-ndjson', ...extra },
      body: JSON.stringify(body), signal, redirect: 'error',
    })
    return { db, close, identity, rent, turn, base,
      revoke: () => post(path + '/revoke', admin),
      disable: () => post(path + '/status', admin, { status: 'disabled' }, 'PUT'),
      staff: admin,
    }
  } catch (error) {
    await close()
    throw error
  }
}
