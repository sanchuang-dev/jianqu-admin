import { avatarUrlSchema, type Identity } from '@starter/contracts'
import { users } from '../db/schema.js'
export const identityFields = { id: users.id, username: users.username, role: users.role, avatarUrl: users.avatarUrl, nickname: users.nickname }
export const accountFields = { ...identityFields, enabled: users.enabled, createdAt: users.createdAt, lastLoginAt: users.lastLoginAt }
export function identity(user: Identity): Identity {
  const avatar = avatarUrlSchema.nullable().safeParse(user.avatarUrl)
  return { id: user.id, username: user.username, role: user.role, avatarUrl: avatar.success ? avatar.data : null, nickname: user.nickname }
}
