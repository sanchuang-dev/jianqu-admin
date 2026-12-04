import { createClient, type Client } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import { migrate } from 'drizzle-orm/libsql/migrator'
import { fileURLToPath } from 'node:url'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import * as schema from './schema.js'
import { inArray } from 'drizzle-orm'
import { seedAdminId, seedViewerId } from './seed-identities.js'
import type { Config } from '../config.js'
import { acquireDatabaseGate, registerDatabaseClient } from './maintenance-gate.js'
import { initializeDeviceBinding, verifyDeviceBinding } from './device-binding.js'
export function databaseFor(client: Client) { return drizzle(client, { schema }) }
export type Database = ReturnType<typeof databaseFor>
export async function migrateDatabase(client: Client) {
  await migrate(databaseFor(client), { migrationsFolder: fileURLToPath(new URL('../../db/migrations/', import.meta.url)) })
  await client.execute('PRAGMA foreign_keys = ON')
  const check = await client.execute('PRAGMA foreign_key_check')
  if (check.rows.length) throw new Error('Foreign key integrity check failed')
}
export async function rejectSeedAccounts(db: Database) {
  const found = await db.select({ id: schema.users.id }).from(schema.users).where(inArray(schema.users.id, [seedAdminId, seedViewerId])).limit(1)
  if (found.length) throw new Error('Production refuses development seed accounts')
}
export async function openDatabase(config: Config) {
  mkdirSync(dirname(config.databasePath), { recursive: true })
  const release = acquireDatabaseGate(config.databasePath)
  try {
    const existing = existsSync(config.databasePath)
    const client = createClient({ url: config.databaseUrl, concurrency: 1 })
    try {
      // An existing unbound database must never be silently claimed by a device deployment.
      if (existing) await verifyDeviceBinding(client, config)
      await client.execute('PRAGMA foreign_keys = ON')
      const journal = await client.execute('PRAGMA journal_mode = WAL')
      if (journal.rows[0]?.journal_mode !== 'wal') throw new Error('SQLite WAL mode required')
      await client.execute('PRAGMA busy_timeout = 5000')
      await migrateDatabase(client)
      if (!existing) await initializeDeviceBinding(client, config)
      else await verifyDeviceBinding(client, config)
      if (config.secure || config.deviceBinding) await rejectSeedAccounts(databaseFor(client))
      const unregister = registerDatabaseClient(config.databasePath)
      const close = client.close.bind(client)
      let closed = false
      client.close = () => {
        if (closed) return
        close()
        unregister()
        closed = true
      }
      return client
    } catch (error) { client.close(); throw error }
  } finally { release() }
}
