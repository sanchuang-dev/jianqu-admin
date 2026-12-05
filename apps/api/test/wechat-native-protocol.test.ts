import { createCipheriv, generateKeyPairSync, randomBytes, randomUUID, sign, verify } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { loadConfig } from '../src/config.js'
import { databaseFor, openDatabase } from '../src/db/client.js'
import { bootstrapAdmin } from '../src/auth/bootstrap.js'
import { createApp } from '../src/app.js'
import { prepareOrder, latestIntent } from '../src/rental/service.js'
import { submitNativeOrder, reconcileNativeOrder, acceptNativeNotification } from '../src/rental/native-payment.js'
import { devicePairingSchema, deviceEnrollSchema, sessionSchema, rentalOrderSchema, deviceAdmissionSchema } from '@starter/contracts'
import { NativeProtocol, stableNativeTradeNo, type NativeCredentials } from '../src/wechat-pay/native-protocol.js'

const now = Date.parse('2026-12-05T08:00:00Z')
const merchant = generateKeyPairSync('rsa', { modulusLength: 2048 })
const platform = generateKeyPairSync('rsa', { modulusLength: 2048 })
const c: NativeCredentials = {
  appId: 'wxfixture123', mchid: '1900000001', merchantSerial: 'AABB01',
  merchantPrivateKey: merchant.privateKey,
  trust: new Map([['PUB_KEY_ID_FIXTURE', platform.publicKey]]),
  apiV3Key: randomBytes(32), notifyUrl: 'https://merchant.example.com/api/payments/wechat/notify',
}
const order = { outTradeNo: stableNativeTradeNo(randomUUID()), amountCents: 18000 }
const transaction = {
  appid: c.appId, mchid: c.mchid, out_trade_no: order.outTradeNo,
  transaction_id: '42000000000000000001', trade_type: 'NATIVE', trade_state: 'SUCCESS',
  success_time: '2026-12-05T16:00:00+08:00', amount: { total: order.amountCents, currency: 'CNY' },
}
function headers(raw: string, timestamp = String(now / 1000), serial = 'PUB_KEY_ID_FIXTURE') {
  const nonce = 'test-nonce'
  return new Headers({
    'Wechatpay-Timestamp': timestamp, 'Wechatpay-Nonce': nonce, 'Wechatpay-Serial': serial,
    'Wechatpay-Signature': sign('sha256', Buffer.from(timestamp + '\n' + nonce + '\n' + raw + '\n'), platform.privateKey).toString('base64'),
  })
}
function response(payload: unknown, status = 200, clock = now) {
  const raw = JSON.stringify(payload)
  return new Response(raw, { status, headers: headers(raw, String(Math.floor(clock / 1000))) })
}
function notification(payload: unknown, key = c.apiV3Key) {
  const nonce = '0123456789ab'
  const aad = 'transaction'
  const cipher = createCipheriv('aes-256-gcm', key, Buffer.from(nonce))
  cipher.setAAD(Buffer.from(aad))
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload)), cipher.final(), cipher.getAuthTag()]).toString('base64')
  return JSON.stringify({ id: 'EV-fixture', event_type: 'TRANSACTION.SUCCESS', resource_type: 'encrypt-resource',
    resource: { algorithm: 'AEAD_AES_256_GCM', original_type: 'transaction', nonce, associated_data: aad, ciphertext } })
}
const neverFetch: typeof fetch = async () => { throw new Error('unexpected network request') }

describe('PAY-01 Native protocol without external money or secrets', () => {
  it('signs the exact Native request and returns only a verified payment code', async () => {
    const fetcher: typeof fetch = async (input, init) => {
      expect(String(input)).toBe('https://api.mch.weixin.qq.com/v3/pay/transactions/native')
      expect(init?.method).toBe('POST')
      expect(init?.redirect).toBe('error')
      const raw = String(init?.body)
      expect(JSON.parse(raw)).toEqual({ appid: c.appId, mchid: c.mchid, description: '设备月租',
        out_trade_no: order.outTradeNo, time_expire: '2026-12-05T16:15:00+08:00',
        notify_url: c.notifyUrl, amount: { total: 18000, currency: 'CNY' } })
      const auth = new Headers(init?.headers).get('Authorization')!
      expect(auth.startsWith('WECHATPAY2-SHA256-RSA2048 ')).toBe(true)
      const value = (key: string) => new RegExp(key + '="([^"]+)"').exec(auth)![1]!
      expect(value('mchid')).toBe(c.mchid)
      expect(value('serial_no')).toBe(c.merchantSerial)
      const message = ['POST', '/v3/pay/transactions/native', value('timestamp'), value('nonce_str'), raw, ''].join('\n')
      expect(verify('sha256', Buffer.from(message), merchant.publicKey, Buffer.from(value('signature'), 'base64'))).toBe(true)
      return response({ code_url: 'weixin://wxpay/bizpayurl?pr=fixture' })
    }
    expect(await new NativeProtocol(c, fetcher, () => now).create({ ...order, description: '设备月租', expiresAt: now + 900_000 }))
      .toEqual({ kind: 'code', codeUrl: 'weixin://wxpay/bizpayurl?pr=fixture' })
  })

  it('does not accept unsigned, invalid or ambiguous prepay results', async () => {
    const payload = { ...order, description: '设备月租', expiresAt: now + 900_000 }
    const raw = JSON.stringify({ code_url: 'weixin://wxpay/bizpayurl?pr=fixture' })
    const cases: (typeof fetch)[] = [
      async () => new Response(raw),
      async () => new Response(raw, { headers: headers(raw, String(now / 1000 - 301)) }),
      async () => new Response(raw, { headers: headers(raw, String(now / 1000), 'UNKNOWN') }),
      async () => new Response(raw + ' ', { headers: headers(raw) }),
      async () => response({ code_url: 'https://example.com/fake' }),
      async () => response({ code: 'OUT_TRADE_NO_USED' }, 403),
      neverFetch,
    ]
    for (const fetcher of cases) expect(await new NativeProtocol(c, fetcher, () => now).create(payload)).toEqual({ kind: 'uncertain' })
  })

  it('queries the same merchant order; only matching Native SUCCESS yields payment evidence', async () => {
    const fetcher: typeof fetch = async (input, init) => {
      expect(String(input)).toBe('https://api.mch.weixin.qq.com/v3/pay/transactions/out-trade-no/' + order.outTradeNo + '?mchid=' + c.mchid)
      expect(init?.method).toBe('GET')
      expect(init?.body).toBeUndefined()
      return response(transaction)
    }
    const expected = { outTradeNo: order.outTradeNo, transactionId: transaction.transaction_id, amountCents: 18000, paidAt: now }
    expect(await new NativeProtocol(c, fetcher, () => now).query(order)).toEqual({ kind: 'paid', evidence: expected })
    for (const data of [{ ...transaction, mchid: '1900000002' }, { ...transaction, appid: 'wxother' },
      { ...transaction, out_trade_no: stableNativeTradeNo(randomUUID()) }, { ...transaction, trade_type: 'JSAPI' },
      { ...transaction, amount: { total: 1, currency: 'CNY' } }]) {
      expect(await new NativeProtocol(c, async () => response(data), () => now).query(order)).toEqual({ kind: 'uncertain' })
    }
    expect(await new NativeProtocol(c, async () => response({ ...transaction, trade_state: 'NOTPAY' }), () => now).query(order)).toEqual({ kind: 'pending', state: 'NOTPAY' })
  })

  it('verifies original callback bytes then decrypts and binds payment to the stored order', () => {
    const protocol = new NativeProtocol(c, neverFetch, () => now)
    const raw = notification(transaction)
    expect(protocol.notification(Buffer.from(raw), headers(raw), order)).toEqual({
      eventId: 'EV-fixture', evidence: { outTradeNo: order.outTradeNo, transactionId: transaction.transaction_id, amountCents: 18000, paidAt: now },
    })
    expect(protocol.notification(Buffer.from(raw + ' '), headers(raw), order)).toBeNull()
    expect(protocol.notification(Buffer.from(raw), headers(raw), { ...order, amountCents: 1 })).toBeNull()
    expect(protocol.notification(Buffer.from(raw), headers(raw, String(now / 1000 - 301)), order)).toBeNull()
    expect(protocol.notification(Buffer.from(raw), headers(raw, String(now / 1000), 'UNKNOWN'), order)).toBeNull()
    const wrongKey = notification(transaction, randomBytes(32))
    expect(protocol.notification(Buffer.from(wrongKey), headers(wrongKey), order)).toBeNull()
    const wrongMerchant = notification({ ...transaction, mchid: '1900000002' })
    expect(protocol.notification(Buffer.from(wrongMerchant), headers(wrongMerchant), order)).toBeNull()
  })
})

describe('PAY-01 persisted Native lifecycle (isolated database and signed provider fixtures)', () => {
  it('reserves a stable merchant number, survives ambiguous submit, verifies close and records paid facts and grants the approved fixed month exactly once', async () => {
    if (!process.env.STARTER_TEST_DIR) throw new Error('Use isolated test runner')
    const dir = mkdtempSync(join(process.env.STARTER_TEST_DIR, 'native-'))
    const config = loadConfig({ NODE_ENV: 'production', TRUSTED_ORIGINS: 'https://admin.example.com',
      DATABASE_PATH: join(dir, 'native.sqlite'), DEVICE_API_ENV: 'TEST', DEVICE_DB_ID: randomUUID(),
      DEVICE_PAIRING_KEY: randomBytes(32).toString('hex'), RENTAL_TEST_SIMULATED: '1' })
    let client = await openDatabase(config)
    let db = databaseFor(client)
    let app = createApp(client, config)
    try {
      const origin = config.trustedOrigins[0]!
      const password = 'native-fixture-' + randomUUID()
      await bootstrapAdmin(db, { username: 'native-admin', password })
      const login = await app.request('/auth/login', { method: 'POST', headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'native-admin', password }) })
      expect(login.status).toBe(200)
      const auth = { origin, cookie: login.headers.get('set-cookie')!.split(';')[0]!,
        'x-csrf-token': sessionSchema.parse(await login.json()).csrfToken }
      const request = (path: string, method: string, headers: Record<string, string>, body?: unknown) =>
        app.request(path, { method, headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
      const device = await request('/devices', 'POST', auth, { assetCode: 'NATIVE-FIXTURE', displayName: '隔离协议测试' })
      expect(device.status).toBe(201)
      const deviceId = (await device.json() as { deviceId: string }).deviceId
      const pairing = devicePairingSchema.parse(await (await request('/devices/' + deviceId + '/pairing-code', 'POST', auth)).json())
      const enrollment = await request('/device/v1/enroll', 'POST', { 'X-Jianqu-Environment': 'TEST' },
        { pairingCode: pairing.pairingCode, installationId: randomUUID() })
      expect(enrollment.status).toBe(201)
      const deviceAuth = { 'X-Jianqu-Environment': 'TEST', Authorization: 'Bearer ' + deviceEnrollSchema.parse(await enrollment.json()).deviceToken }
      const plan = await request('/rental/plans', 'POST', auth, { code: 'NATIVE-MONTH', name: '设备月租', termMonths: 1, amountCents: 18000 })
      expect(plan.status).toBe(201)
      const planId = (await plan.json() as { planId: string }).planId
      expect((await request('/rental/plans/' + planId + '/status', 'PUT', auth, { status: 'published' })).status).toBe(200)
      const channel = { channel: 'wechat_native' as const, appId: c.appId, mchid: c.mchid }
      const key = randomUUID()
      const prepare = (idempotencyKey = key) => prepareOrder(db, config, deviceId, { planId, idempotencyKey }, randomUUID(), channel)
      const created = await prepare()
      if (!created.ok) throw new Error('prepare failed')
      const orderId = created.value.orderId
      const intent = (await latestIntent(db, orderId))!
      expect(intent).toMatchObject({ channel: 'wechat_native', providerState: 'prepared', codeUrl: null, outTradeNo: stableNativeTradeNo(intent.id) })
      expect(await prepare()).toEqual({ ok: true, value: { orderId, created: false } })
      expect(await prepare(randomUUID())).toMatchObject({ ok: false, code: 'order_not_payable' })
      expect((await request('/device/v1/payment-intents/' + intent.id + '/simulate', 'POST', deviceAuth)).status).toBe(404)
      expect((await request('/device/v1/rental-orders/' + orderId + '/cancel', 'POST', deviceAuth)).status).toBe(409)
      expect((await request('/rental/orders/' + orderId + '/close', 'POST', auth)).status).toBe(409)

      let creates = 0
      const timeout = new NativeProtocol(c, async () => { creates++; throw new Error('transport lost') })
      expect((await submitNativeOrder(db, timeout, intent.id)).ok).toBe(true)
      expect(await latestIntent(db, orderId)).toMatchObject({ providerState: 'uncertain', codeUrl: null })
      client.close()
      client = await openDatabase(config)
      db = databaseFor(client)
      app = createApp(client, config)
      expect(await latestIntent(db, orderId)).toMatchObject({ id: intent.id, outTradeNo: intent.outTradeNo, providerState: 'uncertain' })
      expect((await submitNativeOrder(db, timeout, intent.id)).ok).toBe(false)
      expect(creates).toBe(1)
      const base = { ...transaction, out_trade_no: intent.outTradeNo!, success_time: new Date().toISOString() }
      let closes = 0
      const pending = new NativeProtocol(c, async (_, init) => {
        if (init?.method === 'POST') { closes++; return new Response(null, { status: 204 }) }
        return response({ ...base, trade_state: 'NOTPAY' }, 200, Date.now())
      })
      expect((await reconcileNativeOrder(db, pending, intent.id, randomUUID(), true)).ok).toBe(true)
      expect(closes).toBe(1)
      expect(await latestIntent(db, orderId)).toMatchObject({ state: 'pending', providerState: 'uncertain' })
      const closed = new NativeProtocol(c, async () => response({ ...base, trade_state: 'CLOSED' }, 200, Date.now()))
      expect((await reconcileNativeOrder(db, closed, intent.id, randomUUID())).ok).toBe(true)
      expect(await latestIntent(db, orderId)).toMatchObject({ state: 'cancelled', providerState: 'closed' })
      expect(rentalOrderSchema.parse(await (await request('/device/v1/rental-orders/' + orderId, 'GET', deviceAuth)).json())).toMatchObject({ orderState: 'closed', paymentState: 'pending' })

      const second = await prepare(randomUUID())
      if (!second.ok) throw new Error('second prepare failed')
      const secondId = second.value.orderId
      const secondIntent = (await latestIntent(db, secondId))!
      const verifiedCode = new NativeProtocol(c, async () => response({ code_url: 'weixin://wxpay/bizpayurl?pr=fixture' }, 200, Date.now()))
      expect((await submitNativeOrder(db, verifiedCode, secondIntent.id)).ok).toBe(true)
      expect(rentalOrderSchema.parse(await (await request('/device/v1/rental-orders/' + secondId, 'GET', deviceAuth)).json())).toMatchObject({
        payment: { channel: 'wechat_native', simulated: false, providerState: 'payable', codeUrl: 'weixin://wxpay/bizpayurl?pr=fixture' },
      })
      const success = { ...base, out_trade_no: secondIntent.outTradeNo!, success_time: new Date().toISOString() }
      const provider = new NativeProtocol(c, async () => response(success, 200, Date.now()))
      const raw = notification(success)
      const signed = headers(raw, String(Math.floor(Date.now() / 1000)))
      expect((await acceptNativeNotification(db, provider, Buffer.from(raw + ' '), signed, randomUUID())).ok).toBe(false)
      expect((await acceptNativeNotification(db, provider, Buffer.from(raw), signed, randomUUID())).ok).toBe(true)
      expect((await reconcileNativeOrder(db, provider, secondIntent.id, randomUUID())).ok).toBe(true)
      expect((await acceptNativeNotification(db, provider, Buffer.from(raw), signed, randomUUID())).ok).toBe(true)
      expect(rentalOrderSchema.parse(await (await request('/device/v1/rental-orders/' + secondId, 'GET', deviceAuth)).json())).toMatchObject({
        paymentState: 'paid', fulfillmentState: 'fulfilled', lease: { termPolicy: 'fixed_30_day_month' },
        payment: { channel: 'wechat_native', providerState: 'paid', state: 'succeeded', codeUrl: null },
      })
      expect((await client.execute({ sql: 'SELECT count(*) AS n FROM payment_events WHERE intent_id=?', args: [secondIntent.id] })).rows[0]?.n).toBe(1)
      expect((await client.execute('SELECT count(*) AS n FROM rental_leases')).rows[0]?.n).toBe(1)
      expect((await client.execute('SELECT count(*) AS n FROM lease_grants')).rows[0]?.n).toBe(1)
      const first = rentalOrderSchema.parse(await (await request('/device/v1/rental-orders/' + secondId, 'GET', deviceAuth)).json())
      expect(first.lease!.endsAt - first.lease!.startsAt).toBe(30 * 86400000)

      // Real public device route and raw callback with the provider isolated at
      // the signed HTTP boundary. Credentials are generated fixtures only.
      let submits = 0
      let nativeTrade = ''
      let paid = false
      let holdQuery: Promise<void> | undefined
      let queryEntered: (() => void) | undefined
      const nativeFetch: typeof fetch = async (input, init) => {
        const path = new URL(String(input)).pathname
        if (init?.method === 'POST' && path === '/v3/pay/transactions/native') {
          submits++
          const body = JSON.parse(String(init.body)) as { out_trade_no: string; amount: { total: number } }
          nativeTrade = body.out_trade_no
          expect(body.amount.total).toBe(18000)
          return response({ code_url: 'weixin://wxpay/bizpayurl?pr=runtime-fixture' }, 200, Date.now())
        }
        expect(path).toBe('/v3/pay/transactions/out-trade-no/' + nativeTrade)
        queryEntered?.()
        if (holdQuery) await holdQuery
        return response({ ...base, out_trade_no: nativeTrade, transaction_id: '42000000000000000002',
          trade_state: paid ? 'SUCCESS' : 'NOTPAY', success_time: new Date().toISOString() }, 200, Date.now())
      }
      const nativeConfig = { ...config, rentalTestSimulated: false, nativeCredentials: c, nativeEnabled: true }
      app = createApp(client, { ...nativeConfig, nativeEnabled: false }, nativeFetch)
      const disabled = await request('/device/v1/rental-orders', 'POST', deviceAuth, { planId, idempotencyKey: randomUUID() })
      expect(disabled.status).toBe(404)
      expect(submits).toBe(0)
      app = createApp(client, nativeConfig, nativeFetch)
      const nativeKey = randomUUID()
      const createdViaHttp = await request('/device/v1/rental-orders', 'POST', deviceAuth, { planId, idempotencyKey: nativeKey })
      expect(createdViaHttp.status).toBe(201)
      const third = rentalOrderSchema.parse(await createdViaHttp.json())
      expect(third.payment).toMatchObject({ channel: 'wechat_native', providerState: 'payable', codeUrl: 'weixin://wxpay/bizpayurl?pr=runtime-fixture' })
      const repeated = await request('/device/v1/rental-orders', 'POST', deviceAuth, { planId, idempotencyKey: nativeKey })
      expect(repeated.status).toBe(200)
      expect(rentalOrderSchema.parse(await repeated.json()).orderId).toBe(third.orderId)
      expect(submits).toBe(1)

      // A slow provider query cannot hold the shared DB gate and block health/admission.
      let releaseQuery!: () => void
      holdQuery = new Promise<void>(resolve => { releaseQuery = resolve })
      const entered = new Promise<void>(resolve => { queryEntered = resolve })
      const poll = request('/device/v1/rental-orders/' + third.orderId, 'GET', deviceAuth)
      await entered
      try {
        const health = await Promise.race([app.request('/healthz'), new Promise<never>((_, reject) => setTimeout(() => reject(new Error('provider held database gate')), 2000))])
        expect(health.status).toBe(200)
      } finally { releaseQuery() }
      expect((await poll).status).toBe(200)
      holdQuery = undefined
      queryEntered = undefined

      const thirdSuccess = { ...base, out_trade_no: nativeTrade, transaction_id: '42000000000000000002', success_time: new Date().toISOString() }
      const thirdRaw = notification(thirdSuccess)
      const thirdHeaders = headers(thirdRaw, String(Math.floor(Date.now() / 1000)))
      const notify = (body: string) => app.request('/payments/wechat/notify', { method: 'POST', headers: thirdHeaders, body })
      expect((await notify(thirdRaw + ' ')).status).toBe(409)
      paid = true
      const [callback, query] = await Promise.all([notify(thirdRaw), request('/device/v1/rental-orders/' + third.orderId, 'GET', deviceAuth)])
      expect(callback.status).toBe(204)
      expect(query.status).toBe(200)
      expect((await notify(thirdRaw)).status).toBe(204)
      const renewed = rentalOrderSchema.parse(await (await request('/device/v1/rental-orders/' + third.orderId, 'GET', deviceAuth)).json())
      expect(renewed).toMatchObject({ paymentState: 'paid', fulfillmentState: 'fulfilled', lease: { termPolicy: 'fixed_30_day_month', startsAt: first.lease!.endsAt } })
      expect(renewed.lease!.endsAt - renewed.lease!.startsAt).toBe(30 * 86400000)
      expect((await client.execute('SELECT count(*) AS n FROM rental_leases')).rows[0]?.n).toBe(2)
      expect((await client.execute('SELECT count(*) AS n FROM lease_grants')).rows[0]?.n).toBe(2)
      const admission = deviceAdmissionSchema.parse(await (await request('/device/v1/admission', 'GET', deviceAuth)).json())
      expect(admission).toMatchObject({ accessState: 'ACTIVE', leaseExpiresAt: renewed.lease!.endsAt })
      // Recover an existing reserved submission using only a signed 404.
      let attempt = 0
      let trade = ''
      let originalBody = ''
      let channelState: 'missing' | 'pending' | 'paid' = 'missing'
      const recoveryFetch: typeof fetch = async (input, init) => {
        const path = new URL(String(input)).pathname
        if (init?.method === 'POST' && path === '/v3/pay/transactions/native') {
          attempt++
          const body = String(init.body)
          if (attempt === 1) {
            originalBody = body
            trade = (JSON.parse(body) as { out_trade_no: string }).out_trade_no
            throw new Error('lost initial submit')
          }
          expect(body).toBe(originalBody)
          if (attempt === 2) throw new Error('lost recovery submit')
          channelState = 'pending'
          return response({ code_url: 'weixin://wxpay/bizpayurl?pr=recovered' }, 200, Date.now())
        }
        expect(path).toBe('/v3/pay/transactions/out-trade-no/' + trade)
        if (channelState === 'missing') return response({ code: 'ORDER_NOT_EXIST' }, 404, Date.now())
        return response({ ...base, out_trade_no: trade, transaction_id: '42000000000000000003',
          trade_state: channelState === 'paid' ? 'SUCCESS' : 'NOTPAY', success_time: new Date().toISOString() }, 200, Date.now())
      }
      app = createApp(client, nativeConfig, recoveryFetch)
      const fourthResponse = await request('/device/v1/rental-orders', 'POST', deviceAuth, { planId, idempotencyKey: randomUUID() })
      expect(fourthResponse.status).toBe(201)
      const fourth = rentalOrderSchema.parse(await fourthResponse.json())
      expect(fourth.payment).toMatchObject({ providerState: 'uncertain', codeUrl: null })
      expect(attempt).toBe(1)
      client.close()
      client = await openDatabase(config)
      db = databaseFor(client)
      app = createApp(client, { ...nativeConfig, nativeEnabled: false }, recoveryFetch)
      await app.reconcileNativePayments()
      expect(attempt).toBe(1)
      app = createApp(client, nativeConfig, recoveryFetch)
      await app.reconcileNativePayments()
      expect(attempt).toBe(2)
      expect(await latestIntent(db, fourth.orderId)).toMatchObject({ submitAttempts: 2, providerState: 'uncertain', outTradeNo: trade })
      const reconcilePath = '/rental/orders/' + fourth.orderId + '/reconcile'
      expect((await request(reconcilePath, 'POST', {}, { close: false })).status).toBe(401)
      expect((await request(reconcilePath, 'POST', { origin, cookie: auth.cookie }, { close: false })).status).toBe(403)
      expect(attempt).toBe(2)
      const checked = await request(reconcilePath, 'POST', auth, { close: false })
      expect(checked.status).toBe(200)
      expect(rentalOrderSchema.parse(await checked.json()).payment).toMatchObject({ providerState: 'payable', codeUrl: 'weixin://wxpay/bizpayurl?pr=recovered' })
      expect(await latestIntent(db, fourth.orderId)).toMatchObject({ submitAttempts: 3, outTradeNo: trade })
      expect(attempt).toBe(3)
      expect((await client.execute({ sql: "SELECT count(*) AS n FROM audit_events WHERE resource_id=? AND action='rental_order.reconcile' AND actor_role='admin'", args: [fourth.orderId] })).rows[0]?.n).toBe(1)
      // Payment arrives while no device is polling and no callback was delivered.
      channelState = 'paid'
      await app.reconcileNativePayments()
      expect(await latestIntent(db, fourth.orderId)).toMatchObject({ state: 'succeeded', providerTransactionId: '42000000000000000003' })
      expect((await client.execute('SELECT count(*) AS n FROM lease_grants')).rows[0]?.n).toBe(3)
      await app.reconcileNativePayments()
      expect((await client.execute('SELECT count(*) AS n FROM lease_grants')).rows[0]?.n).toBe(3)
      // Exhaustion and persistent cancellation cannot mint another payable order.
      let lostAttempts = 0
      let lostBody = ''
      const lostFetch: typeof fetch = async (_, init) => {
        if (init?.method === 'POST') {
          lostAttempts++
          if (lostAttempts === 1) lostBody = String(init.body)
          else expect(String(init.body)).toBe(lostBody)
          throw new Error('lost submit')
        }
        return response({ code: 'ORDER_NOT_EXIST' }, 404, Date.now())
      }
      app = createApp(client, nativeConfig, lostFetch)
      const fifthResponse = await request('/device/v1/rental-orders', 'POST', deviceAuth, { planId, idempotencyKey: randomUUID() })
      expect(fifthResponse.status).toBe(201)
      const fifth = rentalOrderSchema.parse(await fifthResponse.json())
      for (let i = 0; i < 4; i++) await app.reconcileNativePayments()
      expect(lostAttempts).toBe(3)
      const fifthPath = '/rental/orders/' + fifth.orderId + '/reconcile'
      expect((await request(fifthPath, 'POST', auth, { close: true })).status).toBe(503)
      expect(await latestIntent(db, fifth.orderId)).toMatchObject({ state: 'pending', providerState: 'uncertain', submitAttempts: 3, codeUrl: null, closeRequestedAt: expect.any(Number) })
      expect((await request('/device/v1/rental-orders', 'POST', deviceAuth, { planId, idempotencyKey: randomUUID() })).status).toBe(409)
      await app.reconcileNativePayments()
      expect(lostAttempts).toBe(3)
      expect((await client.execute({ sql: "SELECT count(*) AS n FROM audit_events WHERE resource_id=? AND action='rental_order.channel_close_request' AND actor_role='admin'", args: [fifth.orderId] })).rows[0]?.n).toBe(1)
      expect((await client.execute('PRAGMA foreign_key_check')).rows).toEqual([])
    } finally { client.close() }
  }, 60000)
})
