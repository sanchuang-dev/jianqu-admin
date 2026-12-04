import { fileURLToPath } from 'node:url'
import { dirname, basename, resolve } from 'node:path'
import { realpathSync, existsSync } from 'node:fs'
import { eq, or } from 'drizzle-orm'
import { loadConfig } from '../src/config.js'
import type { Database } from '../src/db/client.js'
import { users, records } from '../src/db/schema.js'
import { hashPassword, verifyPassword } from '../src/auth/security.js'
import { seedAdminId, seedViewerId } from '../src/db/seed-identities.js'

export const seedAccounts = [
  { id: seedAdminId, username: 'admin', password: 'Admin@123456', role: 'admin' },
  { id: seedViewerId, username: 'viewer', password: 'Viewer@123456', role: 'operator' },
] as const

export function seedConfig(env: NodeJS.ProcessEnv = process.env) {
  if (env.NODE_ENV !== undefined && env.NODE_ENV !== 'development') throw new Error('Seed requires development mode')
  const config = loadConfig({ ...env, NODE_ENV: 'development' })
  const dataDir = resolve(fileURLToPath(new URL('../../../.data/', import.meta.url)))
  const target = resolve(config.databasePath)
  if (dirname(target) !== dataDir || !/^(starter|preview-[a-f0-9]{32})\.sqlite$/.test(basename(target))) {
    throw new Error('Seed is restricted to the project local development database')
  }
  if (existsSync(dataDir) && realpathSync(dataDir) !== dataDir) throw new Error('Seed directory must not be redirected')
  if (existsSync(target) && realpathSync(target) !== target) throw new Error('Seed database must not be redirected')
  return config
}

export async function seedDevelopment(db: Database) {
  const accountRows = await Promise.all(seedAccounts.map(async ({ password, ...account }) => ({ ...account, createdAt: Date.now(), passwordHash: await hashPassword(password) })))
  const now = Date.now()
  const recordRows = Array.from({ length: 24 }, (_, i) => ({
    id: '20000000-0000-4000-8000-' + String(i + 1).padStart(12, '0'),
    title: '示例记录 ' + String(i + 1).padStart(2, '0'),
    description: '开发环境示例数据，可用于列表、分页、编辑和删除验收。',
    createdAt: now - i * 60000, updatedAt: now - i * 60000,
  }))
  await db.batch([
    db.insert(users).values(accountRows).onConflictDoNothing(),
    db.insert(records).values(recordRows).onConflictDoNothing(),
  ])
  const results = []
  for (const account of seedAccounts) {
    const actual = await db.query.users.findFirst({ where: or(eq(users.id, account.id), eq(users.username, account.username)) })
    const ready = actual?.id === account.id && actual.username === account.username && actual.role === account.role && actual.enabled && await verifyPassword(account.password, actual.passwordHash)
    results.push({ username: account.username, ready })
  }
  return results
}
