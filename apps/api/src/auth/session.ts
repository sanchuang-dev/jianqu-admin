import type { Context } from 'hono'
import { getCookie } from 'hono/cookie'
import { and, eq, gt, sql } from 'drizzle-orm'
import type { Database } from '../db/client.js'
import type { Config } from '../config.js'
import type { Identity } from '@starter/contracts'
import type { Env } from '../http.js'
import { sessions, users } from '../db/schema.js'
import { csrfFor, equalToken, hashToken } from './security.js'
import { brand } from '../brand.generated.js'
import { identity, identityFields } from './identity.js'

export const COOKIE = brand.appId + '_session'
export async function readSession(c: Context<Env>, db: Database) {
  const token = getCookie(c, COOKIE)
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null
  const row = await db.select(identityFields).from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id)).where(and(eq(sessions.tokenHash, hashToken(token)), gt(sessions.expiresAt, Date.now()), eq(users.enabled, true))).limit(1)
  return row[0] ? { token, user: identity(row[0]) } : null
}
export function validWrite(c: Context<Env>, config: Config, token: string) {
  return config.trustedOrigins.includes(c.req.header('origin') ?? '') && equalToken(c.req.header('x-csrf-token') ?? '', csrfFor(token))
}

export type VerifiedSession = { token: string; user: Identity }

export function actorGuard(actor: VerifiedSession) {
  return sql`exists (select 1 from sessions s join users a on a.id=s.user_id where s.token_hash=${hashToken(actor.token)} and s.expires_at>${Date.now()} and a.id=${actor.user.id} and a.role=${actor.user.role} and a.enabled=1)`
}
