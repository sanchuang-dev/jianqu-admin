import { describe, it, expect } from 'vitest'
import { createClient } from '@libsql/client'
import { mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { databaseFor, migrateDatabase, openDatabase, rejectSeedAccounts } from '../src/db/client.js'
import { users, records } from '../src/db/schema.js'
import { hashPassword } from '../src/auth/security.js'
import { seedAccounts, seedConfig, seedDevelopment } from '../scripts/seed.js'
import { createApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'

describe('development seed', () => {
  it('refuses a seeded file through the production database startup path', async () => {
    const root = process.env.STARTER_TEST_DIR
    if (!root) throw new Error('Run tests via pnpm test')
    const dir = await mkdtemp(join(root, 'seed-production-'))
    const path = join(dir, 'seed.sqlite')
    const client = await openDatabase(loadConfig({ NODE_ENV: 'test', DATABASE_PATH: path }))
    try {
      await seedDevelopment(databaseFor(client))
    } finally {
      client.close()
    }
    const production = loadConfig({
      NODE_ENV: 'production',
      DATABASE_PATH: path,
      TRUSTED_ORIGINS: 'https://example.com',
    })
    await expect(openDatabase(production)).rejects.toThrow('Production refuses development seed accounts')
  })
  it('rejects production and arbitrary database paths before opening them', () => {
    expect(() => seedConfig({ NODE_ENV: 'production' })).toThrow()
    expect(() => seedConfig({ NODE_ENV: 'test' })).toThrow()
    expect(() => seedConfig({ DATABASE_PATH: loadConfig({}).databasePath + '.other' })).toThrow()
  })
  it('initializes real accounts and 24 rows, keeps edits and blocks production use', async () => {
    const client = createClient({ url: 'file::memory:' })
    try {
      await migrateDatabase(client)
      const db = databaseFor(client)
      expect(await seedDevelopment(db)).toEqual([{ username: 'admin', ready: true }, { username: 'viewer', ready: true }])
      expect(await db.select().from(records)).toHaveLength(24)
      const app = createApp(client)
      const origin = loadConfig({}).trustedOrigins[0]!
      for (const account of seedAccounts) {
        const login = await app.request('/auth/login', { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ username: account.username, password: account.password }) })
        expect(login.status).toBe(200)
        const session = await login.json() as { csrfToken: string }
        const cookie = login.headers.get('set-cookie')!.split(';')[0]!
        const response = await app.request('/records', { method: 'POST', headers: { origin, cookie, 'x-csrf-token': session.csrfToken, 'content-type': 'application/json' }, body: JSON.stringify({ title: 'user record', description: '' }) })
        expect(response.status).toBe(201)
      }
      await expect(rejectSeedAccounts(db)).rejects.toThrow()
      const [record] = await db.select().from(records)
      await db.update(records).set({ title: 'edited' }).where(eq(records.id, record!.id))
      const newHash = await hashPassword('changed-password')
      await db.update(users).set({ passwordHash: newHash }).where(eq(users.username, 'admin'))
      expect((await seedDevelopment(db))[0]?.ready).toBe(false)
      expect(await db.select().from(records)).toHaveLength(26)
      expect((await db.query.records.findFirst({ where: eq(records.id, record!.id) }))?.title).toBe('edited')
      expect((await db.query.users.findFirst({ where: eq(users.username, 'admin') }))?.passwordHash).toBe(newHash)
    } finally { client.close() }
  })
})
