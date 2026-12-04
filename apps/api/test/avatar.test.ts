import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, mkdir, copyFile, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createClient, type Client } from '@libsql/client'
import { migrate } from 'drizzle-orm/libsql/migrator'
import { eq } from 'drizzle-orm'
import { avatarUrlSchema, sessionSchema } from '@starter/contracts'
import { loadConfig } from '../src/config.js'
import { databaseFor, migrateDatabase } from '../src/db/client.js'
import { users } from '../src/db/schema.js'
import { hashPassword, hashToken, randomToken } from '../src/auth/security.js'
import { createApp } from '../src/app.js'
import { brand } from '../src/brand.generated.js'

describe('user avatar compatibility', () => {
  let client: Client | undefined
  afterEach(() => { client?.close(); client = undefined })

  it('upgrades a real previous-version database without losing the existing account or session', async () => {
    const root = process.env.STARTER_TEST_DIR
    if (!root) throw new Error('Run tests via the isolated runner')
    const directory = await mkdtemp(join(root, 'avatar-'))
    const migrations = join(directory, 'old-migrations')
    await mkdir(join(migrations, 'meta'), { recursive: true })
    const source = new URL('../db/migrations/', import.meta.url)
    await copyFile(new URL('0000_foundation.sql', source), join(migrations, '0000_foundation.sql'))
    const journal = JSON.parse(await readFile(new URL('meta/_journal.json', source), 'utf8'))
    journal.entries = journal.entries.filter((entry: { idx: number }) => entry.idx === 0)
    await writeFile(join(migrations, 'meta/_journal.json'), JSON.stringify(journal))
    const config = loadConfig({ NODE_ENV: 'test', DATABASE_PATH: join(directory, 'users.sqlite') })
    client = createClient({ url: config.databaseUrl, concurrency: 1 })
    await migrate(databaseFor(client), { migrationsFolder: migrations })
    const id = randomUUID()
    const password = 'test-only-' + randomUUID()
    const passwordHash = await hashPassword(password)
    const token = randomToken()
    await client.execute({ sql: 'INSERT INTO users (id, username, password_hash, role) VALUES (?, ?, ?, ?)', args: [id, 'avatar-user', passwordHash, 'admin'] })
    await client.execute({ sql: 'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)', args: [hashToken(token), id, Date.now() + 60000] })
    const legacyId = randomUUID()
    const legacyToken = randomToken()
    await client.execute({ sql: 'INSERT INTO users (id, username, password_hash, role) VALUES (?, ?, ?, ?)', args: [legacyId, 'legacy-viewer', passwordHash, 'viewer'] })
    await client.execute({ sql: 'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)', args: [hashToken(legacyToken), legacyId, Date.now()+60000] })
    await migrateDatabase(client)
    await migrateDatabase(client)
    const db = databaseFor(client)
    const app = createApp(client, config)
    const cookie = brand.appId + '_session=' + token
    const read = async () => {
      const response = await app.request('/auth/session', { headers: { cookie } })
      expect(response.status).toBe(200)
      return sessionSchema.parse(await response.json()).user
    }
    expect(await read()).toEqual({ id, username: 'avatar-user', role: 'admin', avatarUrl: null, nickname: null })
    expect((await db.query.users.findFirst({ where: eq(users.id,id) }))?.passwordHash).toBe(passwordHash)
    expect((await db.query.users.findFirst({ where: eq(users.id,legacyId) }))?.role).toBe('operator')
    expect((await app.request('/auth/session',{headers:{cookie:brand.appId+'_session='+legacyToken}})).status).toBe(401)
    const url = 'https://example.com/avatar.png'
    await db.update(users).set({ avatarUrl: url }).where(eq(users.id, id))
    expect((await read()).avatarUrl).toBe(url)
    const login = await app.request('/auth/login', { method: 'POST', headers: { origin: config.trustedOrigins[0]!, 'content-type': 'application/json' }, body: JSON.stringify({ username: 'avatar-user', password }) })
    expect(login.status).toBe(200)
    expect(sessionSchema.parse(await login.json()).user.avatarUrl).toBe(url)
    await db.update(users).set({ avatarUrl: 'javascript:alert(1)' }).where(eq(users.id, id))
    expect((await read()).avatarUrl).toBeNull()
  })

  it('accepts absent avatars and safe image locations, rejects unsafe schemes and credentials', () => {
    const user = { id: randomUUID(), username: 'avatar-user', role: 'admin' }
    expect(sessionSchema.parse({ user, csrfToken: '0'.repeat(64) }).user.avatarUrl).toBeNull()
    for (const value of ['https://example.com/avatar.png', '/avatars/avatar.png']) expect(avatarUrlSchema.safeParse(value).success).toBe(true)
    for (const value of ['', '//example.com/a', '/\\example.com/a', 'http://example.com/a', 'https://user:password@example.com/a', 'https:example.com/a', 'data:image/png;base64,abc', 'javascript:alert(1)', '/a\nb']) expect(avatarUrlSchema.safeParse(value).success, value).toBe(false)
  })
})
