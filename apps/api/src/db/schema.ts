import { sqliteTable, text, integer, index, uniqueIndex } from 'drizzle-orm/sqlite-core'
import { sql } from 'drizzle-orm'

export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  username: text('username').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  avatarUrl: text('avatar_url'),
  role: text('role', { enum: ['admin', 'operator'] }).notNull(),
  nickname: text('nickname'),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  createdAt: integer('created_at'),
  lastLoginAt: integer('last_login_at'),
})
export const sessions = sqliteTable('sessions', {
  tokenHash: text('token_hash').primaryKey(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  expiresAt: integer('expires_at').notNull(),
}, table => [index('sessions_expiry').on(table.expiresAt)])
export const loginLimits = sqliteTable('login_limits', {
  key: text('key').primaryKey(),
  window: integer('window').notNull(),
  attempts: integer('attempts').notNull(),
})
export const records = sqliteTable('records', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  description: text('description').notNull(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
})

export const devices = sqliteTable('devices', {
  id: text('id').primaryKey(),
  assetCode: text('asset_code').notNull().unique(),
  displayName: text('display_name').notNull(),
  status: text('status', { enum: ['enabled', 'disabled'] }).notNull().default('enabled'),
  revision: integer('revision').notNull().default(1),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
}, table => [index('devices_status_created').on(table.status, table.createdAt, table.id)])

export const deviceDatabaseBinding = sqliteTable('device_database_binding', {
  singleton: integer('singleton').primaryKey(),
  environment: text('environment', { enum: ['TEST','PROD'] }).notNull(),
  deploymentId: text('deployment_id').notNull(),
})
export const devicePairingCodes = sqliteTable('device_pairing_codes', {
  id: text('id').primaryKey(),
  deviceId: text('device_id').notNull().references(() => devices.id),
  codeHash: text('code_hash').notNull().unique(),
  issuedAt: integer('issued_at').notNull(),
  expiresAt: integer('expires_at').notNull(),
  consumedAt: integer('consumed_at'),
  invalidatedAt: integer('invalidated_at'),
  invalidationReason: text('invalidation_reason', { enum: ['replaced','revoked','disabled','restore'] }),
}, table => [
  uniqueIndex('device_pairing_pending').on(table.deviceId).where(sql`${table.consumedAt} is null and ${table.invalidatedAt} is null`),
  index('device_pairing_history').on(table.deviceId, table.issuedAt),
])
export const deviceCredentials = sqliteTable('device_credentials', {
  tokenHash: text('token_hash').primaryKey(),
  deviceId: text('device_id').notNull().references(() => devices.id),
  pairingCodeId: text('pairing_code_id').notNull().unique().references(() => devicePairingCodes.id),
  installationId: text('installation_id').notNull(),
  issuedAt: integer('issued_at').notNull(),
  revokedAt: integer('revoked_at'),
  revocationReason: text('revocation_reason', { enum: ['revoked','disabled','restore'] }),
}, table => [
  uniqueIndex('device_credentials_active').on(table.deviceId).where(sql`${table.revokedAt} is null`),
  index('device_credentials_history').on(table.deviceId, table.issuedAt),
])
export const deviceEnrollLimits = sqliteTable('device_enroll_limits', {
  key: text('key').primaryKey(),
  window: integer('window').notNull(),
  attempts: integer('attempts').notNull(),
})

export const auditEvents = sqliteTable('audit_events', {
  id: text('id').primaryKey(),
  occurredAt: integer('occurred_at').notNull(),
  actorId: text('actor_id'),
  actorUsername: text('actor_username'),
  actorRole: text('actor_role', { enum: ['admin', 'operator'] }),
  action: text('action').notNull(),
  resourceType: text('resource_type', { enum: ['account', 'record', 'device'] }).notNull(),
  resourceId: text('resource_id'),
  outcome: text('outcome', { enum: ['success', 'denied', 'failed'] }).notNull(),
  errorCode: text('error_code'),
  requestId: text('request_id').notNull(),
  details: text('details').notNull().default('{}'),
}, table => [
  index('audit_events_time').on(table.occurredAt, table.id),
  index('audit_events_actor').on(table.actorUsername, table.occurredAt, table.id),
  index('audit_events_action').on(table.action, table.occurredAt, table.id),
  index('audit_events_outcome').on(table.outcome, table.occurredAt, table.id),
  index('audit_events_resource').on(table.resourceId, table.occurredAt, table.id),
  index('audit_events_request').on(table.requestId),
])
