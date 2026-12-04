import { randomUUID } from 'node:crypto'
import { usernameSchema, passwordSchema } from '@starter/contracts'
import { sql } from 'drizzle-orm'
import type { Database } from '../db/client.js'
import { hashPassword } from './security.js'
export async function bootstrapAdmin(db: Database, input: { username: string; password: string }) {
  const username = usernameSchema.parse(input.username)
  const password = passwordSchema.parse(input.password)
  const passwordHash = await hashPassword(password)
  const id = randomUUID()
  const result = await db.run(sql`INSERT INTO users (id, username, password_hash, role, created_at)
    SELECT ${id}, ${username}, ${passwordHash}, 'admin', ${Date.now()} WHERE NOT EXISTS (SELECT 1 FROM users)`)
  if (result.rowsAffected !== 1) throw new Error('Bootstrap refused: accounts already exist')
  return { id, username, role: 'admin' as const }
}
