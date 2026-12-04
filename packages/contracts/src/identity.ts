import { z } from 'zod'
export const roleSchema = z.enum(['admin', 'operator'])
export const usernameSchema = z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9_.-]{2,63}$/)
export const passwordSchema = z.string().min(12).max(128)
export const loginSchema = z.object({ username: usernameSchema, password: z.string().min(1).max(128) }).strict()
/** Browser image location only; no data/blob URLs, credentials or protocol-relative paths. */
export const avatarUrlSchema = z.string().max(2048).refine(value => {
  if (!value || /[\\\s]/.test(value) || Array.from(value).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) return false
  try {
    if (value.startsWith('/') && !value.startsWith('//')) {
      return new URL(value, 'https://avatar.invalid').origin === 'https://avatar.invalid'
    }
    if (!/^https:\/\//i.test(value)) return false
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password
  } catch { return false }
})
export const profileSchema = z.object({
  nickname: z.string().trim().min(1).max(80).nullable(),
  avatarUrl: avatarUrlSchema.nullable(),
}).strict()
export const identitySchema = z.object({
  id: z.uuid(), username: usernameSchema, role: roleSchema,
  avatarUrl: profileSchema.shape.avatarUrl.default(null),
  nickname: profileSchema.shape.nickname.default(null),
})
export const sessionSchema = z.object({ user: identitySchema, csrfToken: z.string().length(64) })
export const roleLabels = { admin: '超级管理员', operator: '运营员' } as const
export const accountSchema = identitySchema.extend({ enabled: z.boolean(), createdAt: z.number().int().nonnegative().nullable(), lastLoginAt: z.number().int().nonnegative().nullable() })
export const accountListSchema = z.object({ rows: z.array(accountSchema), total: z.number().int().nonnegative() })
export const accountListQuerySchema = z.object({ page: z.coerce.number().int().min(1).max(100000).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(20), search: z.string().trim().max(80).optional(), role: roleSchema.optional(), status: z.enum(['enabled', 'disabled']).optional() }).strict()
export const accountCreateSchema = profileSchema.extend({ username: usernameSchema, password: passwordSchema, role: roleSchema })
export const accountEditSchema = profileSchema.extend({ role: roleSchema })
export const accountStatusSchema = z.object({ enabled: z.boolean() }).strict()
export const passwordResetSchema = z.object({ password: passwordSchema }).strict()
export const passwordChangeSchema = passwordResetSchema.extend({ currentPassword: z.string().min(1).max(128) })
export type Identity = z.infer<typeof identitySchema>
export type Session = z.infer<typeof sessionSchema>
export type Account = z.infer<typeof accountSchema>
export type AccountListQuery = z.infer<typeof accountListQuerySchema>
export type AccountCreate = z.infer<typeof accountCreateSchema>
export type AccountEdit = z.infer<typeof accountEditSchema>
export type Profile = z.infer<typeof profileSchema>
export type PasswordChange = z.infer<typeof passwordChangeSchema>
