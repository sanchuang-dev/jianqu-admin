import { expect, it } from 'vitest'
import { randomBytes, randomUUID, generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { serve } from '@hono/node-server'
import { paymentChannelStatusSchema, sessionSchema, type MerchantCandidateInput } from '@starter/contracts'
import { loadConfig } from '../src/config.js'
import { openDatabase, databaseFor } from '../src/db/client.js'
import { bootstrapAdmin } from '../src/auth/bootstrap.js'
import { createApp } from '../src/app.js'
import { validateCandidate, encryptCandidate, decryptCandidate } from '../src/wechat-pay/candidate-credentials.js'
import { candidateFixture } from './fixtures/payment-candidate-fixture.mjs'

it('validates credentials and binds authenticated encryption to version and deployment', () => {
  const input = candidateFixture() as MerchantCandidateInput
  const id = randomUUID(), now = Date.now()
  const key = randomBytes(32), binding = { environment: 'TEST' as const, deploymentId: randomUUID() }
  const candidate = validateCandidate(input, null, id, now)
  expect(candidate.metadata.merchantSerial).toBe('012345')
  expect(candidate.metadata.merchantValidUntil).toBeGreaterThan(now)
  const cipher = encryptCandidate(key, binding, candidate)
  expect(cipher).not.toContain(input.apiV3Key)
  expect(encryptCandidate(key, binding, candidate)).not.toBe(cipher)
  expect(decryptCandidate(key, binding, id, cipher)).toEqual(candidate)
  const tampered = Buffer.from(cipher, 'base64')
  tampered[30] ^= 1
  expect(() => decryptCandidate(key, binding, id, tampered.toString('base64'))).toThrow('Payment candidate unavailable')
  expect(() => decryptCandidate(key, { ...binding, environment: 'PROD' }, id, cipher)).toThrow()
  expect(() => decryptCandidate(key, { ...binding, deploymentId: randomUUID() }, id, cipher)).toThrow()
  expect(() => decryptCandidate(key, binding, randomUUID(), cipher)).toThrow()
  expect(() => decryptCandidate(randomBytes(32), binding, id, cipher)).toThrow()
  const replacement = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({type:'pkcs8',format:'pem'}).toString()
  expect(() => validateCandidate({ ...input, merchantPrivateKey: replacement }, null, id, now)).toThrow('私钥与商户证书不匹配')
  expect(() => validateCandidate(candidateFixture({ expired: true }) as MerchantCandidateInput, null, id, now)).toThrow('证书尚未生效或已经过期')
  expect(() => validateCandidate({ ...input, merchantCertificate: input.merchantCertificate + input.merchantCertificate! }, null, id, now)).toThrow()
  expect(() => validateCandidate({ ...input, apiV3Key: 'short' }, null, id, now)).toThrow()
  expect(() => validateCandidate({ ...input, trustPem: replacement }, null, id, now)).toThrow()
  const platform = validateCandidate({ ...input, trustMode: 'platform_certificate', trustId: undefined, trustPem: input.merchantCertificate }, null, id, now)
  expect(platform.metadata.trustId).toBe(platform.metadata.merchantSerial)
  expect(platform.metadata.trustValidUntil).toBeGreaterThan(now)
}, 15000)

it('real HTTP saves encrypted candidate versions with admin/CSRF checks, no activation, restart and tamper rejection', async () => {
  if (!process.env.STARTER_TEST_DIR) throw new Error('Use isolated runner')
  const dir = mkdtempSync(join(process.env.STARTER_TEST_DIR, 'payment-candidate-'))
  const path = join(dir, 'candidate.sqlite'), keyFile = join(dir, 'master.key')
  const key = randomBytes(32)
  writeFileSync(keyFile, key, { mode: 0o600 })
  const config = loadConfig({ NODE_ENV: 'test', DEVICE_API_ENV: 'TEST', DEVICE_DB_ID: randomUUID(), DEVICE_PAIRING_KEY: randomBytes(32).toString('hex'),
    DATABASE_PATH: path, RENTAL_TEST_SIMULATED: '1', RENTAL_WECHAT_CANDIDATE_KEY_FILE: keyFile })
  let db = await openDatabase(config)
  let server: ReturnType<typeof serve> | undefined
  let origin = ''
  const start = async () => {
    server = serve({ fetch: createApp(db, config).fetch, hostname:'127.0.0.1', port:0 })
    if (!server.listening) await new Promise<void>(resolve => server!.once('listening',resolve))
    const address=server.address()
    if (!address || typeof address === 'string') throw new Error('No listener')
    origin='http://127.0.0.1:'+address.port
  }
  const stop = async () => {
    if (server) await new Promise<void>((resolve,reject)=>server!.close(e=>e?reject(e):resolve()))
    server=undefined
    db.close()
  }
  const request = (url:string, method='GET', body?:unknown, headers:Record<string,string>={}) => fetch(origin+url, { method, headers: { origin:config.trustedOrigins[0]!, ...headers, ...(body === undefined ? {} : {'content-type':'application/json'}) }, ...(body === undefined ? {} : {body:JSON.stringify(body)}) })
  const route='/rental/payment-channel'
  const input = candidateFixture() as MerchantCandidateInput
  const noSecrets = (value: string) => {
    expect(value.includes(input.apiV3Key!)).toBe(false)
    expect(value.includes('PRIVATE KEY')).toBe(false)
    expect(value.includes(input.merchantPrivateKey!.split('\n')[1]!)).toBe(false)
  }
  try {
    const password='test-only-'+randomUUID()
    await bootstrapAdmin(databaseFor(db),{username:'candidate-admin',password})
    await start()
    const login=async(username:string)=>{
      const result=await request('/auth/login','POST',{username,password})
      expect(result.status).toBe(200)
      return {cookie:result.headers.get('set-cookie')!.split(';')[0]!, 'x-csrf-token':sessionSchema.parse(await result.json()).csrfToken}
    }
    const auth=await login('candidate-admin')
    expect((await request(route)).status).toBe(401)
    expect((await request('/accounts','POST',{username:'candidate-operator',password,role:'operator',nickname:null,avatarUrl:null},auth)).status).toBe(201)
    const operator=await login('candidate-operator')
    expect((await request(route,'GET',undefined,operator)).status).toBe(403)
    expect((await request(route,'POST',input,operator)).status).toBe(403)
    expect((await request(route,'POST',input,{cookie:auth.cookie})).status).toBe(403)
    expect((await request(route,'POST',{...input,merchantCertificate:'a'.repeat(17000)},auth)).status).toBe(413)
    expect((await request(route,'POST',{...input,trustId:'invalid'},auth)).status).toBe(400)
    expect((await request(route,'POST',{...input,merchantCertificate:'not-a-PEM'},auth)).status).toBe(400)
    expect((await request(route,'POST',{...input,notifyUrl:'https://wrong.example'},auth)).status).toBe(400)
    const empty=paymentChannelStatusSchema.parse(await (await request(route,'GET',undefined,auth)).json())
    expect(empty).toMatchObject({candidate:null,storage:'ready',simulated:true,nativeConfigured:false,nativeEnabled:false})
    const saved=await request(route,'POST',input,auth)
    expect(saved.status).toBe(201)
    const raw=await saved.text()
    noSecrets(raw)
    const status=paymentChannelStatusSchema.parse(JSON.parse(raw))
    expect(status.candidate).toMatchObject({mchid:input.mchid,merchantSerial:'012345'})
    expect(status).toMatchObject({simulated:true,nativeEnabled:false})
    const version=status.candidate!.version
    expect((await request(route,'POST',input,auth)).status).toBe(409)
    const edit={baseVersion:version,mchid:input.mchid,appId:input.appId,trustMode:input.trustMode}
    const results=await Promise.all([request(route,'POST',edit,auth),request(route,'POST',edit,auth)])
    expect(results.map(r=>r.status).sort()).toEqual([201,409])
    const latest=paymentChannelStatusSchema.parse(await (await request(route,'GET',undefined,auth)).json())
    expect(latest.candidate!.version).not.toBe(version)
    expect((await db.execute('SELECT count(*) AS count FROM payment_candidates')).rows[0]?.count).toBe(2)
    const audits=await db.execute("SELECT * FROM audit_events WHERE action='payment_channel.save_candidate' AND outcome='success'")
    expect(audits.rows).toHaveLength(2)
    noSecrets(JSON.stringify(audits.rows))
    noSecrets(JSON.stringify((await db.execute('SELECT * FROM payment_candidates')).rows))
    await stop()
    noSecrets(readFileSync(path).toString())
    db=await openDatabase(config)
    await start()
    const recovered=await request(route,'GET',undefined,auth)
    expect(recovered.status).toBe(200)
    expect(paymentChannelStatusSchema.parse(await recovered.json())).toEqual(latest)
    writeFileSync(keyFile,randomBytes(32),{mode:0o600})
    expect(paymentChannelStatusSchema.parse(await (await request(route,'GET',undefined,auth)).json())).toMatchObject({storage:'unavailable',candidate:null,simulated:true})
    expect((await request(route,'POST',{...edit,baseVersion:latest.candidate!.version},auth)).status).toBe(503)
    writeFileSync(keyFile,key,{mode:0o600})
    expect((await request(route,'GET',undefined,auth)).status).toBe(200)
    await db.execute("UPDATE payment_candidates SET envelope='tampered' WHERE sequence=(SELECT max(sequence) FROM payment_candidates)")
    expect(paymentChannelStatusSchema.parse(await (await request(route,'GET',undefined,auth)).json())).toMatchObject({storage:'unavailable',candidate:null})
    expect((await request(route,'POST',{...edit,baseVersion:latest.candidate!.version},auth)).status).toBe(503)
    writeFileSync(keyFile,Buffer.alloc(1),{mode:0o600})
    expect((await request(route,'POST',input,auth)).status).toBe(503)
    expect((await db.execute('SELECT count(*) AS count FROM rental_orders')).rows[0]?.count).toBe(0)
  } finally { await stop() }
}, 30000)
