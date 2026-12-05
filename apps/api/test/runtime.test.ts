import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { type Client } from '@libsql/client'
import { runtimeSchema } from '@starter/contracts'
import { loadConfig } from '../src/config.js'
import { openDatabase, databaseFor } from '../src/db/client.js'
import { users } from '../src/db/schema.js'
import { bootstrapAdmin } from '../src/auth/bootstrap.js'
import { hashPassword } from '../src/auth/security.js'
import { createApp } from '../src/app.js'
import { cpuRates, createRuntimeSampler, reportedMemoryLimit } from '../src/system/runtime.js'

describe('runtime diagnostics', () => {
  let client: Client | undefined
  afterEach(() => { client?.close(); client = undefined })

  it('reports unknown or unlimited memory without unsafe byte counts', () => {
    expect(reportedMemoryLimit(0)).toBeNull()
    expect(reportedMemoryLimit(2 ** 64)).toBeNull()
    expect(reportedMemoryLimit(Infinity)).toBeNull()
    expect(reportedMemoryLimit(1024 ** 3)).toBe(1024 ** 3)
  })

  it('uses delta CPU counters and never manufactures a missing sample', () => {
    const previous = { time: 1000, system: { cores: 4, total: 1000, idle: 700 }, process: { user: 100, system: 0 } }
    const current = { time: 2000, system: { cores: 4, total: 5000, idle: 3700 }, process: { user: 1500100, system: 0 } }
    expect(cpuRates(previous, current)).toEqual({ system: 25, process: 150, elapsed: 1000 })
    expect(cpuRates(previous, previous).system).toBeNull()
    expect(cpuRates(previous, { ...current, system: { ...current.system, cores: 2 } }).system).toBeNull()
  })

  it('requires an administrator, samples real resources, shares concurrent work and reports probe failure', async () => {
    const root = process.env.STARTER_TEST_DIR
    if (!root) throw new Error('Run via isolated runner')
    const directory = await mkdtemp(join(root, 'runtime-'))
    const config = loadConfig({ NODE_ENV: 'test', DATABASE_PATH: join(directory, 'test.sqlite'), BUILD_ID: 'test-build' })
    client = await openDatabase(config)
    const db = databaseFor(client)
    const password = 'test-only-' + randomUUID()
    await bootstrapAdmin(db, { username: 'admin', password })
    await db.insert(users).values({ id: randomUUID(), username: 'operator', role: 'operator', passwordHash: await hashPassword(password) })
    const app = createApp(client, config)
    async function login(username: string) {
      const response = await app.request('/auth/login', { method: 'POST', headers: { origin: config.trustedOrigins[0]!, 'content-type': 'application/json' }, body: JSON.stringify({ username, password }) })
      expect(response.status).toBe(200)
      return response.headers.get('set-cookie')!.split(';')[0]!
    }
    const [admin, operator] = await Promise.all([login('admin'), login('operator')])
    expect((await app.request('/system/runtime')).status).toBe(401)
    const denied = await app.request('/system/runtime', { headers: { cookie: operator } })
    expect(denied.status).toBe(403)
    expect(denied.headers.get('cache-control')).toBe('no-store')
    async function read() {
      const response = await app.request('/system/runtime', { headers: { cookie: admin } })
      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toBe('no-store')
      const raw = await response.text()
      expect(raw).not.toContain('databasePath')
      expect(raw).not.toContain('trustedOrigins')
      expect(raw).not.toContain('passwordHash')
      return runtimeSchema.parse(JSON.parse(raw))
    }
    const [first, concurrent] = await Promise.all([read(), read()])
    expect(first).toEqual(concurrent)
    expect(first.system.cpuPercent).toBeNull()
    expect(first.process.cpuPercent).toBeNull()
    expect(first.environment).toBe('test')
    expect(first.runtime.buildId).toBe('test-build')
    expect(first.runtime.appVersion).toBe(config.appVersion)
    expect(first.deploymentEnvironment).toBeNull()
    expect(first.rentalTestSimulation).toBe('not_applicable')
    const testConfig = (simulated: '0' | '1') => loadConfig({
      NODE_ENV: 'production', DATABASE_PATH: join(directory, 'test.sqlite'),
      TRUSTED_ORIGINS: 'https://admin.example.com', DEVICE_API_ENV: 'TEST',
      DEVICE_DB_ID: randomUUID(), RENTAL_TEST_SIMULATED: simulated,
    })
    expect((await createRuntimeSampler(db, testConfig('0'))()).rentalTestSimulation).toBe('disabled')
    expect((await createRuntimeSampler(db, testConfig('1'))()).rentalTestSimulation).toBe('enabled')
    const prodConfig = loadConfig({
      NODE_ENV: 'production', DATABASE_PATH: join(directory, 'test.sqlite'),
      TRUSTED_ORIGINS: 'https://admin.example.com', DEVICE_API_ENV: 'PROD',
      DEVICE_DB_ID: randomUUID(), RENTAL_TEST_SIMULATED: '0',
    })
    expect((await createRuntimeSampler(db, prodConfig)()).rentalTestSimulation).toBe('not_applicable')
    expect(first.runtime.nodeVersion).toBe(process.version)
    expect(first.process.rssBytes).toBeGreaterThan(0)
    expect(first.system.memoryTotalBytes).toBeGreaterThan(0)
    expect(first.database.ready).toBe(true)
    expect(first.database.mainFileBytes).not.toBeNull()
    await delay(1100)
    const next = await read()
    expect(next.sampleWindowMs).toBeGreaterThanOrEqual(1000)
    expect(next.process.cpuPercent).not.toBeNull()
    expect(next.sampledAt).toBeGreaterThan(first.sampledAt)
    const sample = createRuntimeSampler(db, config)
    client.close()
    client = undefined
    expect((await sample()).database).toMatchObject({ ready: false, queryMs: null })
  })
})
