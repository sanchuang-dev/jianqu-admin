import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto'
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { loadConfig } from '../src/config.js'

it('loads only explicit protected Native credentials and refuses simulated coexistence', () => {
  if (!process.env.STARTER_TEST_DIR) throw new Error('Use isolated test runner')
  const dir = mkdtempSync(join(process.env.STARTER_TEST_DIR, 'native-credentials-'))
  const merchant = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const platform = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const privateKey = join(dir, 'merchant.pem')
  const publicKey = join(dir, 'platform.pem')
  const apiKey = join(dir, 'api-key')
  const manifest = join(dir, 'credentials.json')
  writeFileSync(privateKey, merchant.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 })
  writeFileSync(publicKey, platform.publicKey.export({ type: 'spki', format: 'pem' }), { mode: 0o600 })
  writeFileSync(apiKey, randomBytes(32), { mode: 0o600 })
  const descriptor = { appId: 'wxfixture123', mchid: '1900000001', merchantSerial: 'AABB01',
    merchantPrivateKeyPath: privateKey, apiV3KeyPath: apiKey,
    trust: [{ serial: 'PUB_KEY_ID_FIXTURE', publicKeyPath: publicKey }],
    notifyUrl: 'https://merchant.example.com/api/payments/wechat/notify' }
  const save = (data: unknown) => writeFileSync(manifest, JSON.stringify(data), { mode: 0o600 })
  save(descriptor)
  const env = { NODE_ENV: 'production', TRUSTED_ORIGINS: 'https://admin.example.com',
    DATABASE_PATH: join(dir, 'db.sqlite'), DEVICE_API_ENV: 'TEST', DEVICE_DB_ID: randomUUID(),
    DEVICE_PAIRING_KEY: randomBytes(32).toString('hex') }
  expect(loadConfig(env).nativeCredentials).toBeNull()
  expect(loadConfig(env).nativeEnabled).toBe(false)
  expect(() => loadConfig({ ...env, RENTAL_WECHAT_NATIVE_ENABLED: '1' })).toThrow(/requires merchant credentials/)
  const configured = { ...env, RENTAL_WECHAT_NATIVE_CONFIG_FILE: manifest }
  expect(loadConfig(configured).nativeCredentials?.mchid).toBe(descriptor.mchid)
  expect(loadConfig(configured).nativeEnabled).toBe(false)
  expect(loadConfig({ ...configured, RENTAL_WECHAT_NATIVE_ENABLED: '1' }).nativeEnabled).toBe(true)
  expect(() => loadConfig({ ...configured, RENTAL_TEST_SIMULATED: '1' })).toThrow(/non-simulated/)
  expect(() => loadConfig({ ...configured, DEVICE_API_ENV: undefined, DEVICE_DB_ID: undefined, DEVICE_PAIRING_KEY: undefined })).toThrow(/dedicated/)
  expect(() => loadConfig({ ...configured, RENTAL_WECHAT_NATIVE_CONFIG_FILE: 'relative.json' })).toThrow(/Invalid WeChat Native credential configuration/)
  save({ ...descriptor, notifyUrl: 'http://merchant.example.com/api/payments/wechat/notify' })
  expect(() => loadConfig(configured)).toThrow(/Invalid WeChat Native credential configuration/)
  save({ ...descriptor, trust: [descriptor.trust[0], descriptor.trust[0]] })
  expect(() => loadConfig(configured)).toThrow(/Invalid WeChat Native credential configuration/)
  save(descriptor)
  if (process.platform !== 'win32') {
    chmodSync(privateKey, 0o644)
    expect(() => loadConfig(configured)).toThrow(/Invalid WeChat Native credential configuration/)
    chmodSync(privateKey, 0o600)
  }
  writeFileSync(apiKey, randomBytes(31))
  expect(() => loadConfig(configured)).toThrow(/Invalid WeChat Native credential configuration/)
}, 15000)
