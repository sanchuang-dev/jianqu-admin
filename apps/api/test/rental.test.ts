import { describe, expect, it, vi } from 'vitest'
import { randomBytes, randomUUID, generateKeyPairSync, createHash } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { serve } from '@hono/node-server'
import { jwtVerify } from 'jose'
import {
  deviceLicenseSchema, deviceLicenseClaimsSchema, deviceAdmissionSchema, deviceEnrollSchema, devicePairingSchema, rentalLeaseListSchema,
  rentalOrderListSchema, rentalOrderSchema, rentalPlanPublicListSchema, sessionSchema,
} from '@starter/contracts'
import { loadConfig } from '../src/config.js'
import { openDatabase, databaseFor } from '../src/db/client.js'
import { bootstrapAdmin } from '../src/auth/bootstrap.js'
import { createApp } from '../src/app.js'

type Session = { origin: string; cookie: string; 'x-csrf-token': string }

describe('RENT-01 real HTTP rental lifecycle', () => {
  it('prices server-side, creates idempotent orders, settles once, renews, expires and survives restart', async () => {
    if (!process.env.STARTER_TEST_DIR) throw new Error('Use isolated test runner')
    const dir = mkdtempSync(join(process.env.STARTER_TEST_DIR, 'rental-'))
    const path = join(dir, 'rental.sqlite')
    const keyFile = join(dir, 'license-key.pem')
    const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    writeFileSync(keyFile, keys.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 })
    const env = { NODE_ENV: 'production', TRUSTED_ORIGINS: 'https://admin.example.com', RENTAL_TEST_SIMULATED: '1', DATABASE_PATH: path, DEVICE_API_ENV: 'TEST', DEVICE_DB_ID: randomUUID(), DEVICE_PAIRING_KEY: randomBytes(32).toString('hex') }
    const config = loadConfig({ ...env, DEVICE_LICENSE_PRIVATE_KEY_FILE: keyFile })
    let db = await openDatabase(config)
    let server: ReturnType<typeof serve> | undefined
    let origin = ''
    async function start() {
      const app = createApp(db, config)
      server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
      if (!server.listening) await new Promise<void>(resolve => server!.once('listening', resolve))
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('HTTP listener missing')
      origin = 'http://127.0.0.1:' + address.port
    }
    async function stop() {
      if (server) await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve()))
      server = undefined
      db.close()
    }
    const trusted = config.trustedOrigins[0]!
    const request = (p: string, method = 'GET', headers: Record<string, string> = {}, body?: unknown) =>
      fetch(origin + p, { method, headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), redirect: 'manual' })
    const test = { 'X-Jianqu-Environment': 'TEST' }
    let admin: Session
    const installationId = randomUUID()
    let token = ''
    let deviceId = ''
    const auth = (): Record<string, string> => ({ origin: admin.origin, cookie: admin.cookie, 'x-csrf-token': admin['x-csrf-token'] })
    const deviceAuth = (): Record<string, string> => ({ ...test, Authorization: 'Bearer ' + token })
    let orderId = ''
    let firstLeaseEnd = 0
    const licensePath = '/device/v1/lease-license'
    const askLicense = (headers = deviceAuth(), nonce = randomUUID()) => request(licensePath, 'GET', { ...headers, 'X-Jianqu-License-Nonce': nonce })
    async function verifyLicense(response: Response, nonce: string, publicKey = keys.publicKey) {
      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toBe('no-store')
      const envelope = deviceLicenseSchema.parse(await response.json())
      expect(envelope.nonce).toBe(nonce)
      expect(envelope.license).not.toBeNull()
      const { payload, protectedHeader } = await jwtVerify(envelope.license!, publicKey, { algorithms: ['ES256'], issuer: 'jianqu-bcm', audience: 'jianqu-home', typ: 'jianqu-lease+jwt', currentDate: new Date(envelope.admission.serverTime) })
      expect(protectedHeader).toEqual({ alg:'ES256', typ:'jianqu-lease+jwt', kid:createHash('sha256').update(publicKey.export({type:'spki',format:'der'})).digest('base64url') })
      const claims = deviceLicenseClaimsSchema.parse(payload)
      expect(claims).toMatchObject({ sub: deviceId, installationId, environment:'TEST', nonce, credentialBinding:createHash('sha256').update('jianqu-lease-v1:'+token).digest('hex'), revision:envelope.admission.revision, serverTime:envelope.admission.serverTime, leaseExpiresAt:envelope.admission.leaseExpiresAt })
      expect(claims.exp * 1000).toBeLessThanOrEqual(claims.serverTime+86400000)
      expect(claims.exp * 1000).toBeLessThanOrEqual(claims.leaseExpiresAt)
      return { envelope, claims }
    }
    try {
      const password = 'test-only-' + randomUUID()
      await bootstrapAdmin(databaseFor(db), { username: 'rental-admin', password })
      await start()
      const login = await request('/auth/login', 'POST', { origin: trusted }, { username: 'rental-admin', password })
      expect(login.status).toBe(200)
      admin = { origin: trusted, cookie: login.headers.get('set-cookie')!.split(';')[0]!, 'x-csrf-token': sessionSchema.parse(await login.json()).csrfToken }

      const device = await request('/devices', 'POST', auth(), { assetCode: 'RENT-01', displayName: '租赁测试设备' })
      expect(device.status).toBe(201)
      deviceId = (await device.json() as { deviceId: string }).deviceId
      const pairing = devicePairingSchema.parse(await (await request('/devices/' + deviceId + '/pairing-code', 'POST', auth())).json())
      const enrollment = await request('/device/v1/enroll', 'POST', { ...test, 'content-type': 'application/json' }, { pairingCode: pairing.pairingCode, installationId })
      expect(enrollment.status).toBe(201)
      token = deviceEnrollSchema.parse(await enrollment.json()).deviceToken

      expect((await askLicense()).status).toBe(200)
      expect(deviceLicenseSchema.parse(await (await askLicense()).json())).toMatchObject({admission:{accessState:'NOT_RENTED'},license:null})
      expect((await askLicense({...test,Authorization:'Bearer '+randomBytes(32).toString('base64url')})).status).toBe(401)
      expect((await askLicense({...deviceAuth(),'X-Jianqu-Environment':'PROD'})).status).toBe(409)
      expect((await request(licensePath,'GET',deviceAuth())).status).toBe(400)
      const draft = await request('/rental/plans', 'POST', auth(), { code: 'TEST-MONTH', name: '测试月租', termMonths: 1, amountCents: 18000 })
      expect(draft.status).toBe(201)
      const plan = await (draft.json() as Promise<{ planId: string; status: string; version: number; testOnly: boolean }>)
      expect(plan).toMatchObject({ status: 'draft', version: 1, testOnly: true })
      expect((await (await request('/device/v1/rental-plans', 'GET', deviceAuth())).json() as { plans: unknown[] }).plans).toHaveLength(0)
      expect((await request('/rental/plans/' + plan.planId + '/status', 'PUT', auth(), { status: 'published' })).status).toBe(200)
      expect(rentalPlanPublicListSchema.parse(await (await request('/device/v1/rental-plans', 'GET', deviceAuth())).json()).plans[0]).toMatchObject({ planId: plan.planId, amountCents: 18000, testOnly: true })

      const key = randomUUID()
      const created = await request('/device/v1/rental-orders', 'POST', deviceAuth(), { planId: plan.planId, idempotencyKey: key })
      expect(created.status).toBe(201)
      const order = rentalOrderSchema.parse(await created.json())
      orderId = order.orderId
      expect(order).toMatchObject({ amountCents: 18000, currency: 'CNY', orderState: 'open', paymentState: 'pending', fulfillmentState: 'pending', planVersion: 1, deviceId })
      expect(order.payment).toMatchObject({ channel: 'simulated_test', simulated: true, state: 'pending', codeUrl: null })
      // A second legitimately enrolled TEST device must not discover or mutate A's order.
      const otherDevice = await request('/devices', 'POST', auth(), { assetCode: 'RENT-OTHER', displayName: '跨设备隔离测试' })
      expect(otherDevice.status).toBe(201)
      const otherId = (await otherDevice.json() as { deviceId: string }).deviceId
      const otherPairing = devicePairingSchema.parse(await (await request('/devices/' + otherId + '/pairing-code', 'POST', auth())).json())
      const otherEnrollment = await request('/device/v1/enroll', 'POST', test, { pairingCode: otherPairing.pairingCode, installationId: randomUUID() })
      expect(otherEnrollment.status).toBe(201)
      const otherAuth = { ...test, Authorization: 'Bearer ' + deviceEnrollSchema.parse(await otherEnrollment.json()).deviceToken }
      expect(deviceAdmissionSchema.parse(await (await request('/device/v1/admission', 'GET', otherAuth)).json())).toMatchObject({ deviceId: otherId, accessState: 'NOT_RENTED' })
      for (const [path, method] of [
        ['/device/v1/rental-orders/' + orderId, 'GET'],
        ['/device/v1/rental-orders/' + orderId + '/cancel', 'POST'],
        ['/device/v1/payment-intents/' + order.payment!.intentId + '/simulate', 'POST'],
      ] as const) {
        const denied = await request(path, method, otherAuth)
        expect(denied.status).toBe(404)
        expect((await denied.json()).error.code).toBe('not_found')
      }
      const unaffected = rentalOrderSchema.parse(await (await request('/device/v1/rental-orders/' + orderId, 'GET', deviceAuth())).json())
      expect(unaffected).toMatchObject({ orderId, deviceId, orderState: 'open', paymentState: 'pending', fulfillmentState: 'pending', lease: null })
      expect((await db.execute('SELECT count(*) AS n FROM rental_leases')).rows[0]?.n).toBe(0)
      expect((await db.execute('SELECT count(*) AS n FROM lease_grants')).rows[0]?.n).toBe(0)
      expect(deviceAdmissionSchema.parse(await (await request('/device/v1/admission', 'GET', otherAuth)).json())).toMatchObject({ deviceId: otherId, accessState: 'NOT_RENTED' })

      const disabledApp = createApp(db, loadConfig({ ...env, RENTAL_TEST_SIMULATED: '0' }))
      const disabledCreate = await disabledApp.request('/device/v1/rental-orders', {
        method: 'POST', headers: { ...deviceAuth(), 'content-type': 'application/json' },
        body: JSON.stringify({ planId: plan.planId, idempotencyKey: randomUUID() }),
      })
      expect(disabledCreate.status).toBe(404)
      expect((await disabledCreate.json()).error.code).toBe('payment_channel_disabled')
      const disabledConfirm = await disabledApp.request('/device/v1/payment-intents/' + order.payment!.intentId + '/simulate', { method: 'POST', headers: deviceAuth() })
      expect(disabledConfirm.status).toBe(404)
      expect((await disabledConfirm.json()).error.code).toBe('payment_channel_disabled')
      expect((await request('/device/v1/payment-intents/' + order.payment!.intentId + '/simulate', 'POST', { ...deviceAuth(), 'X-Jianqu-Environment': 'PROD' })).status).toBe(409)
      const repeated = await request('/device/v1/rental-orders', 'POST', deviceAuth(), { planId: plan.planId, idempotencyKey: key })
      expect(repeated.status).toBe(200)
      expect(rentalOrderSchema.parse(await repeated.json()).orderId).toBe(orderId)
      const mismatchedKey = await request('/device/v1/rental-orders', 'POST', deviceAuth(), { planId: randomUUID(), idempotencyKey: key })
      expect(mismatchedKey.status).toBe(409)
      expect(rentalOrderListSchema.parse(await (await request('/rental/orders?search=RENT-01', 'GET', auth())).json()).total).toBe(1)
      expect((await request('/rental/plans', 'POST', auth(), { code: 'TEST-MONTH', name: '重复', termMonths: 1, amountCents: 1 })).status).toBe(409)

      const paid = await request('/device/v1/payment-intents/' + order.payment!.intentId + '/simulate', 'POST', deviceAuth())
      expect(paid.status).toBe(200)
      const fulfilled = rentalOrderSchema.parse(await paid.json())
      expect(fulfilled).toMatchObject({ orderState: 'closed', paymentState: 'paid', fulfillmentState: 'fulfilled' })
      expect(fulfilled.lease!.endsAt - fulfilled.lease!.startsAt).toBe(30 * 24 * 60 * 60 * 1000)
      firstLeaseEnd = fulfilled.lease!.endsAt
      const admission = deviceAdmissionSchema.parse(await (await request('/device/v1/admission', 'GET', deviceAuth())).json())
      expect(admission).toMatchObject({ accessState: 'ACTIVE', leaseExpiresAt: firstLeaseEnd })
      expect(deviceAdmissionSchema.parse(await (await request('/device/v1/admission', 'GET', deviceAuth())).json()).revision).toBeGreaterThan(1)

      const firstNonce=randomUUID()
      const firstLicense=await verifyLicense(await askLicense(deviceAuth(),firstNonce),firstNonce)
      expect(firstLicense.claims.leaseExpiresAt).toBe(firstLeaseEnd)
      const nonce2=randomUUID()
      const nextLicense=await verifyLicense(await askLicense(deviceAuth(),nonce2),nonce2)
      expect(nextLicense.claims.serverTime).toBeGreaterThanOrEqual(firstLicense.claims.serverTime)
      expect(nextLicense.envelope.license).not.toBe(firstLicense.envelope.license)
      expect(deviceLicenseSchema.parse(await (await askLicense(otherAuth)).json())).toMatchObject({admission:{deviceId:otherId,accessState:'NOT_RENTED'},license:null})
      const noKeyApp=createApp(db,loadConfig(env))
      expect((await noKeyApp.request(licensePath,{headers:{...deviceAuth(),'X-Jianqu-License-Nonce':randomUUID()}})).status).toBe(503)
      expect(deviceAdmissionSchema.parse(await (await noKeyApp.request('/device/v1/admission',{headers:deviceAuth()})).json()).accessState).toBe('ACTIVE')
      const rotate=generateKeyPairSync('ec',{namedCurve:'prime256v1'}), rotationFile=join(dir,'rotation.pem')
      writeFileSync(rotationFile,rotate.privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600})
      const rotatedApp=createApp(db,loadConfig({...env,DEVICE_LICENSE_PRIVATE_KEY_FILE:rotationFile}))
      const rotationNonce=randomUUID()
      const rotated=await verifyLicense(await rotatedApp.request(licensePath,{headers:{...deviceAuth(),'X-Jianqu-License-Nonce':rotationNonce}}),rotationNonce,rotate.publicKey)
      await expect(jwtVerify(rotated.envelope.license!,keys.publicKey,{algorithms:['ES256']})).rejects.toThrow()
      const duplicate = await request('/device/v1/payment-intents/' + order.payment!.intentId + '/simulate', 'POST', deviceAuth())
      expect(duplicate.status).toBe(200)
      expect((await db.execute('SELECT count(*) AS n FROM rental_leases')).rows[0]?.n).toBe(1)
      expect((await db.execute('SELECT count(*) AS n FROM lease_grants')).rows[0]?.n).toBe(1)

      const renewal = rentalOrderSchema.parse(await (await request('/device/v1/rental-orders', 'POST', deviceAuth(), { planId: plan.planId, idempotencyKey: randomUUID() })).json())
      const renewed = rentalOrderSchema.parse(await (await request('/device/v1/payment-intents/' + renewal.payment!.intentId + '/simulate', 'POST', deviceAuth())).json())
      expect(renewed.lease!.startsAt).toBe(firstLeaseEnd)
      expect(renewed.lease!.endsAt).toBe(firstLeaseEnd + 30 * 24 * 60 * 60 * 1000)

      const renewalNonce=randomUUID()
      const renewalLicense=await verifyLicense(await askLicense(deviceAuth(),renewalNonce),renewalNonce)
      expect(renewalLicense.claims.leaseExpiresAt).toBe(renewed.lease!.endsAt)
      expect(renewalLicense.claims.revision).toBeGreaterThan(firstLicense.claims.revision)
      const cancelled = rentalOrderSchema.parse(await (await request('/device/v1/rental-orders', 'POST', deviceAuth(), { planId: plan.planId, idempotencyKey: randomUUID() })).json())
      expect((await request('/device/v1/rental-orders/' + cancelled.orderId + '/cancel', 'POST', deviceAuth())).status).toBe(200)
      const late = rentalOrderSchema.parse(await (await request('/device/v1/payment-intents/' + cancelled.payment!.intentId + '/simulate', 'POST', deviceAuth())).json())
      expect(late).toMatchObject({ orderState: 'cancelled', paymentState: 'paid', fulfillmentState: 'failed' })
      expect(late.lease).toBeNull()
      expect((await db.execute('SELECT count(*) AS n FROM rental_leases')).rows[0]?.n).toBe(2)

      const toClose = rentalOrderSchema.parse(await (await request('/device/v1/rental-orders', 'POST', deviceAuth(), { planId: plan.planId, idempotencyKey: randomUUID() })).json())
      const closed = await request('/rental/orders/' + toClose.orderId + '/close', 'POST', auth())
      expect(closed.status).toBe(200)
      expect(rentalOrderSchema.parse(await closed.json())).toMatchObject({ orderState: 'closed', paymentState: 'pending' })
      expect(rentalOrderSchema.parse(await (await request('/device/v1/payment-intents/' + toClose.payment!.intentId + '/simulate', 'POST', deviceAuth())).json())).toMatchObject({ paymentState: 'paid', fulfillmentState: 'failed' })

      const edit = await request('/rental/plans/' + plan.planId, 'PUT', auth(), { name: '测试月租', termMonths: 1, amountCents: 20000 })
      expect(edit.status).toBe(200)
      expect((await edit.json() as { version: number }).version).toBe(2)
      const snapshotted = rentalOrderSchema.parse(await (await request('/device/v1/rental-orders/' + orderId, 'GET', deviceAuth())).json())
      expect(snapshotted.amountCents).toBe(18000)
      const priced = rentalOrderSchema.parse(await (await request('/device/v1/rental-orders', 'POST', deviceAuth(), { planId: plan.planId, idempotencyKey: randomUUID() })).json())
      expect(priced.amountCents).toBe(20000)

      const concurrentOrder = rentalOrderSchema.parse(await (await request('/device/v1/rental-orders', 'POST', deviceAuth(), { planId: plan.planId, idempotencyKey: randomUUID() })).json())
      const results = await Promise.all([1, 2].map(() => request('/device/v1/payment-intents/' + concurrentOrder.payment!.intentId + '/simulate', 'POST', deviceAuth())))
      expect(results.map(result => result.status)).toEqual([200, 200])
      expect((await db.execute({ sql: 'SELECT count(*) AS n FROM rental_leases WHERE order_id=?', args: [concurrentOrder.orderId] })).rows[0]?.n).toBe(1)
      expect((await db.execute({ sql: 'SELECT count(*) AS n FROM lease_grants WHERE order_id=?', args: [concurrentOrder.orderId] })).rows[0]?.n).toBe(1)

      const expiring = rentalOrderSchema.parse(await (await request('/device/v1/rental-orders', 'POST', deviceAuth(), { planId: plan.planId, idempotencyKey: randomUUID() })).json())
      const clock = vi.spyOn(Date, 'now').mockReturnValue(expiring.expiresAt)
      try {
        const reads = await Promise.all([
          request('/device/v1/rental-orders/' + expiring.orderId, 'GET', deviceAuth()),
          request('/device/v1/rental-orders/' + expiring.orderId, 'GET', deviceAuth()),
          request('/device/v1/admission', 'GET', deviceAuth()),
        ])
        expect(reads.map(r => r.status)).toEqual([200, 200, 200])
        for (const response of reads.slice(0, 2)) {
          expect(rentalOrderSchema.parse(await response.json())).toMatchObject({ orderState: 'closed', paymentState: 'pending', payment: { state: 'cancelled' } })
        }
      } finally { clock.mockRestore() }

      await db.execute('DROP TRIGGER rental_lease_immutable')
      const shortEnd=Date.now()+60_000
      await db.execute({ sql:'UPDATE rental_leases SET starts_at=?, ends_at=?', args:[shortEnd-120000,shortEnd] })
      const shortNonce=randomUUID()
      const short=await verifyLicense(await askLicense(deviceAuth(),shortNonce),shortNonce)
      expect(short.claims.exp*1000).toBe(Math.floor(shortEnd/1000)*1000)
      const expiredNow = Date.now()
      await db.execute({ sql: 'UPDATE rental_leases SET starts_at=?, ends_at=?', args: [expiredNow - 2000, expiredNow - 1000] })
      const expired = deviceAdmissionSchema.parse(await (await request('/device/v1/admission', 'GET', deviceAuth())).json())
      expect(expired.accessState).toBe('EXPIRED')
      expect(deviceLicenseSchema.parse(await (await askLicense()).json())).toMatchObject({admission:{accessState:'EXPIRED'},license:null})
      const afterExpiry = rentalOrderSchema.parse(await (await request('/device/v1/rental-orders', 'POST', deviceAuth(), { planId: plan.planId, idempotencyKey: randomUUID() })).json())
      const before = Date.now()
      const fresh = rentalOrderSchema.parse(await (await request('/device/v1/payment-intents/' + afterExpiry.payment!.intentId + '/simulate', 'POST', deviceAuth())).json())
      expect(fresh.lease!.startsAt).toBeGreaterThanOrEqual(before)
      expect((await request('/device/v1/admission', 'GET', deviceAuth())).status).toBe(200)

      const leases = rentalLeaseListSchema.parse(await (await request('/rental/leases?search=RENT-01', 'GET', auth())).json())
      expect(leases.total).toBeGreaterThanOrEqual(4)
      expect(leases.rows[0]).toHaveProperty('state')

      await stop()
      db = await openDatabase(config)
      await start()
      const persisted = deviceAdmissionSchema.parse(await (await request('/device/v1/admission', 'GET', deviceAuth())).json())
      expect(persisted).toMatchObject({ accessState: 'ACTIVE', deviceId })
      const restartNonce=randomUUID()
      await verifyLicense(await askLicense(deviceAuth(),restartNonce),restartNonce)
      expect((await request('/device/v1/rental-orders/' + orderId, 'GET', deviceAuth())).status).toBe(200)
      const revoked=await request('/devices/'+deviceId+'/revoke','POST',auth())
      expect(revoked.status).toBe(204)
      expect((await askLicense()).status).toBe(403)
      expect((await request('/devices/'+deviceId+'/status','PUT',auth(),{status:'disabled'})).status).toBe(200)
      expect((await (await askLicense()).json()).error.code).toBe('device_disabled')
    } finally {
      await stop().catch(() => undefined)
    }
  }, 60000)

  it('refuses the simulated channel in PROD and operator plan writes', async () => {
    if (!process.env.STARTER_TEST_DIR) throw new Error('Use isolated test runner')
    const dir = mkdtempSync(join(process.env.STARTER_TEST_DIR, 'rental-prod-'))
    const path = join(dir, 'prod.sqlite')
    const config = loadConfig({ NODE_ENV: 'production', DATABASE_PATH: path, TRUSTED_ORIGINS: 'https://admin.example.com', DEVICE_API_ENV: 'PROD', DEVICE_DB_ID: randomUUID(), DEVICE_PAIRING_KEY: randomBytes(32).toString('hex') })
    expect(() => loadConfig({ NODE_ENV: 'production', DATABASE_PATH: path, TRUSTED_ORIGINS: 'https://admin.example.com', DEVICE_API_ENV: 'PROD', DEVICE_DB_ID: randomUUID(), RENTAL_TEST_SIMULATED: '1' })).toThrow(/isolated TEST/)
    const db = await openDatabase(config)
    const app = createApp(db, config)
    const origin = 'https://admin.example.com'
    const test = { 'X-Jianqu-Environment': 'PROD' }
    try {
      const password = 'test-only-' + randomUUID()
      await bootstrapAdmin(databaseFor(db), { username: 'prod-admin', password })
      const login = await app.request('/auth/login', { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ username: 'prod-admin', password }) })
      const admin = { origin, cookie: login.headers.get('set-cookie')!.split(';')[0]!, 'x-csrf-token': sessionSchema.parse(await login.json()).csrfToken }
      const operatorPassword = 'test-only-' + randomUUID()
      const account = await app.request('/accounts', { method: 'POST', headers: { ...admin, 'content-type': 'application/json' }, body: JSON.stringify({ username: 'prod-operator', password: operatorPassword, role: 'operator', nickname: null, avatarUrl: null }) })
      expect(account.status).toBe(201)
      const operatorLogin = await app.request('/auth/login', { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ username: 'prod-operator', password: operatorPassword }) })
      const operator = { origin, cookie: operatorLogin.headers.get('set-cookie')!.split(';')[0]!, 'x-csrf-token': sessionSchema.parse(await operatorLogin.json()).csrfToken }
      const denied = await app.request('/rental/plans', { method: 'POST', headers: { ...operator, 'content-type': 'application/json' }, body: JSON.stringify({ code: 'OP-DENIED', name: '越权', termMonths: 1, amountCents: 1 }) })
      expect(denied.status).toBe(403)
      const device = await app.request('/devices', { method: 'POST', headers: { ...admin, 'content-type': 'application/json' }, body: JSON.stringify({ assetCode: 'PROD-01', displayName: 'Prod' }) })
      const deviceId = (await device.json() as { deviceId: string }).deviceId
      const pairing = devicePairingSchema.parse(await (await app.request('/devices/' + deviceId + '/pairing-code', { method: 'POST', headers: admin })).json())
      const enrollment = await app.request('/device/v1/enroll', { method: 'POST', headers: { ...test, 'content-type': 'application/json' }, body: JSON.stringify({ pairingCode: pairing.pairingCode, installationId: randomUUID() }) })
      const token = deviceEnrollSchema.parse(await enrollment.json()).deviceToken
      const plan = await app.request('/rental/plans', { method: 'POST', headers: { ...admin, 'content-type': 'application/json' }, body: JSON.stringify({ code: 'PROD-MONTH', name: '生产月租', termMonths: 1, amountCents: 18000 }) })
      const planId = (await plan.json() as { planId: string }).planId
      await app.request('/rental/plans/' + planId + '/status', { method: 'PUT', headers: { ...admin, 'content-type': 'application/json' }, body: JSON.stringify({ status: 'published' }) })
      const result = await app.request('/device/v1/rental-orders', { method: 'POST', headers: { ...test, Authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify({ planId, idempotencyKey: randomUUID() }) })
      expect(result.status).toBe(404)
      expect((await result.json()).error.code).toBe('payment_channel_disabled')
      const simulated = await app.request('/device/v1/payment-intents/' + randomUUID() + '/simulate', { method: 'POST', headers: { ...test, Authorization: 'Bearer ' + token } })
      expect(simulated.status).toBe(404)
      expect((await simulated.json()).error.code).toBe('payment_channel_disabled')
    } finally { db.close() }
  }, 30000)
})
