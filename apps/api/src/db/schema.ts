import { sqliteTable, text, integer, index, uniqueIndex, primaryKey, type AnySQLiteColumn } from 'drizzle-orm/sqlite-core'
import { sql } from 'drizzle-orm'
import type { DrillProgressAction } from '@starter/contracts'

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
  appOpsEnabled: integer('app_ops_enabled',{mode:'boolean'}).notNull().default(false),
  appOpsRevision: integer('app_ops_revision').notNull().default(1),
  assetCode: text('asset_code').notNull().unique(),
  terminalType: text('terminal_type', { enum: ['esp32', 'android'] }),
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
  resourceType: text('resource_type', { enum: ['account', 'record', 'device', 'rental_plan', 'rental_order', 'lease', 'payment_channel', 'app', 'sos', 'voice_settings', 'compute_node'] }).notNull(),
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

export const rentalPlans = sqliteTable('rental_plans', {
  id: text('id').primaryKey(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  termMonths: integer('term_months').notNull(),
  amountCents: integer('amount_cents').notNull(),
  currency: text('currency', { enum: ['CNY'] }).notNull().default('CNY'),
  status: text('status', { enum: ['draft','published','retired'] }).notNull().default('draft'),
  version: integer('version').notNull().default(1),
  testOnly: integer('test_only', { mode: 'boolean' }).notNull().default(true),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
}, table => [index('rental_plans_status_created').on(table.status, table.createdAt, table.id)])

export const rentalOrders = sqliteTable('rental_orders', {
  id: text('id').primaryKey(),
  deviceId: text('device_id').notNull().references(() => devices.id),
  planId: text('plan_id').notNull().references(() => rentalPlans.id),
  planVersion: integer('plan_version').notNull(),
  planName: text('plan_name').notNull(),
  termMonths: integer('term_months').notNull(),
  amountCents: integer('amount_cents').notNull(),
  currency: text('currency', { enum: ['CNY'] }).notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  orderState: text('order_state', { enum: ['open','cancelled','closed'] }).notNull(),
  paymentState: text('payment_state', { enum: ['pending','paid'] }).notNull(),
  fulfillmentState: text('fulfillment_state', { enum: ['pending','fulfilled','failed'] }).notNull(),
  expiresAt: integer('expires_at').notNull(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  paidAt: integer('paid_at'),
  fulfilledAt: integer('fulfilled_at'),
  closedAt: integer('closed_at'),
}, table => [
  uniqueIndex('rental_orders_idempotency').on(table.deviceId, table.idempotencyKey),
  index('rental_orders_device_created').on(table.deviceId, table.createdAt, table.id),
  index('rental_orders_state_created').on(table.orderState, table.createdAt, table.id),
  index('rental_orders_payment_created').on(table.paymentState, table.createdAt, table.id),
])

export const paymentIntents = sqliteTable('payment_intents', {
  id: text('id').primaryKey(),
  orderId: text('order_id').notNull().references(() => rentalOrders.id),
  channel: text('channel', { enum: ['simulated_test','wechat_native'] }).notNull(),
  amountCents: integer('amount_cents').notNull(),
  currency: text('currency', { enum: ['CNY'] }).notNull(),
  state: text('state', { enum: ['pending','succeeded','cancelled'] }).notNull(),
  codeUrl: text('code_url'),
  createdAt: integer('created_at').notNull(),
  expiresAt: integer('expires_at').notNull(),
  succeededAt: integer('succeeded_at'),
  merchantAppId: text('merchant_app_id'),
  merchantId: text('merchant_id'),
  outTradeNo: text('out_trade_no').unique(),
  providerTransactionId: text('provider_transaction_id').unique(),
  providerState: text('provider_state', { enum: ['prepared','uncertain','payable','closed','paid'] }),
  submitNotifyUrl: text('submit_notify_url'),
  submitAttempts: integer('submit_attempts').notNull().default(0),
  closeRequestedAt: integer('close_requested_at'),
  credentialVersion: text('credential_version').references(() => paymentCandidates.version),
}, table => [
  uniqueIndex('payment_intents_payable').on(table.orderId).where(sql`${table.state} = 'pending'`),
  index('payment_intents_order_created').on(table.orderId, table.createdAt, table.id),
])

export const paymentEvents = sqliteTable('payment_events', {
  id: text('id').primaryKey(),
  intentId: text('intent_id').notNull().references(() => paymentIntents.id),
  eventKey: text('event_key').notNull(),
  amountCents: integer('amount_cents').notNull(),
  outcome: text('outcome', { enum: ['confirmed','duplicate','late','mismatch'] }).notNull(),
  createdAt: integer('created_at').notNull(),
}, table => [uniqueIndex('payment_events_key').on(table.intentId, table.eventKey)])

export const rentalLeases = sqliteTable('rental_leases', {
  id: text('id').primaryKey(),
  deviceId: text('device_id').notNull().references(() => devices.id),
  orderId: text('order_id').notNull().unique().references(() => rentalOrders.id),
  startsAt: integer('starts_at').notNull(),
  endsAt: integer('ends_at').notNull(),
  termMonths: integer('term_months').notNull(),
  termPolicy: text('term_policy', { enum: ['test_30_day_month','fixed_30_day_month'] }).notNull(),
  createdAt: integer('created_at').notNull(),
}, table => [index('rental_leases_device_end').on(table.deviceId, table.endsAt, table.id)])

export const leaseGrants = sqliteTable('lease_grants', {
  id: text('id').primaryKey(),
  leaseId: text('lease_id').notNull().unique().references(() => rentalLeases.id),
  orderId: text('order_id').notNull().unique().references(() => rentalOrders.id),
  deviceId: text('device_id').notNull().references(() => devices.id),
  createdAt: integer('created_at').notNull(),
})

export const paymentCandidates = sqliteTable('payment_candidates', {
  sequence: integer('sequence').primaryKey({ autoIncrement: true }),
  version: text('version').notNull().unique(),
  envelope: text('envelope').notNull(),
  createdAt: integer('created_at').notNull(),
})

export const paymentDiagnosis = sqliteTable('payment_diagnosis', {
  singleton: integer('singleton').primaryKey(),
  version: text('version').notNull().references(() => paymentCandidates.version),
  attemptId: text('attempt_id').notNull(),
  startedAt: integer('started_at').notNull(),
  result: text('result'),
})

export const paymentRuntime = sqliteTable('payment_runtime', {
  singleton: integer('singleton').primaryKey(),
  version: text('version').notNull().references(() => paymentCandidates.version),
  accepting: integer('accepting', { mode:'boolean' }).notNull(),
  revision: integer('revision').notNull(),
  changedAt: integer('changed_at').notNull(),
})

export const appOpsFunctionalCategories = sqliteTable('app_ops_functional_categories', {
  id:text('id').primaryKey(), name:text('name').notNull().unique(),
  column:text('column',{enum:['CONTENT_AV','CONTENT_NEWS','STOREFRONT','SERVICES','CONTENT_HEALTH']}),
  sortOrder:integer('sort_order').notNull().default(0),
})

export const appOpsApps = sqliteTable('app_ops_apps', {
  id: text('id').primaryKey(),
  packageName: text('package_name').notNull().unique(),
  kind: text('kind', { enum: ['LAUNCHER', 'THIRD_PARTY'] }).notNull(),
  displayName: text('display_name').notNull(),
  iconUrl: text('icon_url'),
  description: text('description').notNull().default(''),
  category: text('category', { enum: ['LIFE_BENEFITS'] }),
  functionalCategoryId:text('functional_category_id').references(()=>appOpsFunctionalCategories.id),
  sortOrder: integer('sort_order').notNull().default(0),
  source: text('source').notNull(),
  distributionAuthorization: text('distribution_authorization').notNull(),
  listed: integer('listed', { mode: 'boolean' }).notNull().default(false),
  currentVersionId: text('current_version_id').references((): AnySQLiteColumn => appOpsVersions.id),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
}, table => [index('app_ops_apps_created').on(table.createdAt, table.id),index('app_ops_apps_functional_category').on(table.functionalCategoryId)])

export const appOpsVersions = sqliteTable('app_ops_versions', {
  id: text('id').primaryKey(),
  appId: text('app_id').notNull().references(() => appOpsApps.id),
  packageName: text('package_name').notNull(),
  versionCode: integer('version_code').notNull(),
  versionName: text('version_name').notNull(),
  sizeBytes: integer('size_bytes').notNull(),
  sha256: text('sha256').notNull(),
  signerSha256: text('signer_sha256').notNull(),
  minSdk: integer('min_sdk').notNull(),
  abis: text('abis').notNull().default('[]'),
  status: text('status', { enum: ['STAGED', 'APPROVED', 'WITHDRAWN'] }).notNull().default('STAGED'),
  createdAt: integer('created_at').notNull(),
  approvedAt: integer('approved_at'),
}, table => [
  uniqueIndex('app_ops_versions_code').on(table.appId, table.versionCode).where(sql`${table.status} != 'WITHDRAWN' OR ${table.approvedAt} IS NOT NULL`),
  index('app_ops_versions_app_created').on(table.appId, table.createdAt, table.id),
])

export const appOpsUploadLimits = sqliteTable('app_ops_upload_limits', {
  key: text('key').primaryKey(),
  window: integer('window').notNull(),
  attempts: integer('attempts').notNull(),
})

export const appOpsTasks = sqliteTable('app_ops_tasks', {
  id: text('id').primaryKey(), deviceId: text('device_id').notNull().references(()=>devices.id),
  credentialId: text('credential_id').notNull().references(()=>devicePairingCodes.id),
  revision: integer('revision').notNull(), environment: text('environment',{enum:['TEST','PROD']}).notNull(),
  action: text('action',{enum:['INSTALL','UPDATE','UNINSTALL','SELF_UPDATE']}).notNull(),
  appId:text('app_id').notNull().references(()=>appOpsApps.id), packageName:text('package_name').notNull(),
  versionId:text('version_id').references(()=>appOpsVersions.id), target:text('target'), expectedVersion:integer('expected_version'), expectedSigner:text('expected_signer'),
  status:text('status',{enum:['QUEUED','CLAIMED','DOWNLOADING','READY','AUTHORIZED','AWAITING_USER','SUBMITTED','VERIFYING','UNKNOWN','SUCCEEDED','FAILED','CANCELLED','ABANDONED']}).notNull(),
  stopRequested:integer('stop_requested',{mode:'boolean'}).notNull().default(false),
  createdAt:integer('created_at').notNull(),updatedAt:integer('updated_at').notNull(),claimedAt:integer('claimed_at'),
  lastEventSeq:integer('last_event_seq').notNull().default(0),lastObserved:text('last_observed'),failureReason:text('failure_reason'),
  sessionId:integer('session_id'),permitId:text('permit_id'),permitExpiresAt:integer('permit_expires_at'),permitSeq:integer('permit_seq'),evidenceNote:text('evidence_note'),
},t=>[uniqueIndex('app_ops_one_active_task').on(t.deviceId).where(sql`${t.status} not in ('SUCCEEDED','FAILED','CANCELLED','ABANDONED')`),index('app_ops_task_history').on(t.deviceId,t.createdAt,t.id)])
export const appOpsEvents=sqliteTable('app_ops_events',{
  id:text('id').primaryKey(),taskId:text('task_id').notNull().references(()=>appOpsTasks.id),seq:integer('seq'),
  kind:text('kind',{enum:['RECEIPT','AUTHORIZE']}).notNull(),payload:text('payload').notNull(),receivedAt:integer('received_at').notNull(),
},t=>[uniqueIndex('app_ops_event_seq').on(t.taskId,t.seq)])
export const appOpsContacts=sqliteTable('app_ops_contacts',{
  deviceId:text('device_id').primaryKey().references(()=>devices.id),credentialId:text('credential_id').notNull().references(()=>devicePairingCodes.id),
  contactedAt:integer('contacted_at').notNull(),capabilities:text('capabilities'),observations:text('observations'),
})
export const appOpsManaged=sqliteTable('app_ops_managed',{
  deviceId:text('device_id').notNull().references(()=>devices.id),credentialId:text('credential_id').notNull().references(()=>devicePairingCodes.id),
  appId:text('app_id').notNull().references(()=>appOpsApps.id),versionCode:integer('version_code').notNull(),signerSha256:text('signer_sha256').notNull(),
},t=>[primaryKey({columns:[t.deviceId,t.credentialId,t.appId]})])

export const appOpsDistributions=sqliteTable('app_ops_distributions',{
  id:text('id').primaryKey(),deviceId:text('device_id').notNull().references(()=>devices.id),
  credentialId:text('credential_id').notNull().references(()=>devicePairingCodes.id),revision:integer('revision').notNull(),
  environment:text('environment',{enum:['TEST','PROD']}).notNull(),
  replaceId:text('replace_id').references(():AnySQLiteColumn=>appOpsDistributions.id),
  createdAt:integer('created_at').notNull(),stoppedAt:integer('stopped_at'),
},t=>[uniqueIndex('app_ops_distribution_current').on(t.deviceId).where(sql`${t.stoppedAt} is null`)])
export const appOpsDistributionItems=sqliteTable('app_ops_distribution_items',{
  distributionId:text('distribution_id').notNull().references(()=>appOpsDistributions.id),
  appId:text('app_id').notNull().references(()=>appOpsApps.id),versionId:text('version_id').notNull().references(()=>appOpsVersions.id),
  ordinal:integer('ordinal').notNull(),packageName:text('package_name').notNull(),
  taskId:text('task_id').unique().references(()=>appOpsTasks.id),reason:text('reason'),
},t=>[primaryKey({columns:[t.distributionId,t.appId]}),uniqueIndex('app_ops_distribution_order').on(t.distributionId,t.ordinal)])

export const sosEvents = sqliteTable('sos_events', {
  receiptId: text('receipt_id').primaryKey(),
  deviceId: text('device_id').notNull().references(() => devices.id),
  eventId: text('event_id').notNull(),
  source: text('source', { enum: ['screen', 'button', 'voice'] }).notNull(),
  receivedAt: integer('received_at').notNull(),
}, table => [
  uniqueIndex('sos_device_event').on(table.deviceId, table.eventId),
  index('sos_received').on(table.receivedAt, table.receiptId),
])

export const sosHandling = sqliteTable('sos_handling', {
  receiptId: text('receipt_id').primaryKey().references(() => sosEvents.receiptId),
  actorId: text('actor_id').notNull(),
  actorUsername: text('actor_username').notNull(),
  handledAt: integer('handled_at').notNull(),
})

export const miniDrillBindings = sqliteTable('mini_drill_bindings', {
  deviceId: text('device_id').primaryKey().references(() => devices.id),
  installationId: text('installation_id').notNull(), issuedAt: integer('issued_at').notNull(),
  elderId: text('elder_id', { enum: ['demo-01', 'demo-02'] }).notNull(),
  tokenHash: text('token_hash').notNull(), expiresAt: integer('expires_at').notNull(),
  bindingId: text('binding_id').notNull().unique(),
})

export const miniDrills = sqliteTable('mini_drills', {
  receiptId: text('receipt_id').primaryKey(),
  deviceId: text('device_id').notNull().references(() => devices.id),
  bindingId: text('binding_id').notNull(), eventId: text('event_id').notNull(),
  elderId: text('elder_id', { enum: ['demo-01', 'demo-02'] }).notNull(),
  receivedAt: integer('received_at').notNull(), simulatedAt: integer('simulated_at'),
  wifiAt: integer('wifi_at'), cellularAt: integer('cellular_at'),
  acceptedBy: text('accepted_by'), acceptedAt: integer('accepted_at'),
  ownerId: text('owner_id').references(() => users.id),
  handoffPending: integer('handoff_pending', { mode: 'boolean' }).notNull().default(false),
  version: integer('version').notNull().default(0),
  closedBy: text('closed_by'), closedAt: integer('closed_at'),
  outcome: text('outcome', { enum: ['confirmed', 'cancelled'] }),
}, table => [
  uniqueIndex('mini_drill_event').on(table.deviceId, table.eventId),
  index('mini_drill_received').on(table.deviceId, table.receivedAt),
])

export const miniDrillSteps = sqliteTable('mini_drill_steps', {
  receiptId: text('receipt_id').notNull().references(() => miniDrills.receiptId),
  version: integer('version').notNull(),
  action: text('action').$type<DrillProgressAction>().notNull(),
  actorId: text('actor_id').notNull().references(() => users.id),
  actorUsername: text('actor_username').notNull(),
  occurredAt: integer('occurred_at').notNull(),
}, table => [primaryKey({ columns: [table.receiptId, table.version] })])

export const llmModels = sqliteTable('llm_models', {
  id: text('id').primaryKey(),
  label: text('label').notNull().unique(),
  model: text('model').notNull(),
  baseUrl: text('base_url').notNull(),
  sealedKey: text('sealed_key').notNull(),
  verifiedAt: integer('verified_at'),
})

export const voiceUsage = sqliteTable('voice_usage', {
  requestId: text('request_id').primaryKey(),
  deviceId: text('device_id').notNull().references(() => devices.id),
  startedAt: integer('started_at').notNull(),
  outcome: text('outcome', { enum: ['completed', 'failed', 'cancelled'] }).notNull(),
  ttsCalls: integer('tts_calls').notNull(),
  ttsCompleted: integer('tts_completed').notNull(),
  ttsChars: integer('tts_chars').notNull(),
  pcmBytes: integer('pcm_bytes').notNull(),
  sttBytes: integer('stt_bytes'),
  chatId: text('chat_id'),
  inputTokens: integer('input_tokens'),
  outputTokens: integer('output_tokens'),
}, table => [
  index('voice_usage_device_started').on(table.deviceId, table.startedAt),
  index('voice_usage_started').on(table.startedAt),
])

export const voiceGrants = sqliteTable('voice_grants', {
  credentialId: text('credential_id').primaryKey().references(() => deviceCredentials.pairingCodeId),
  mode: text('mode', { enum: ['lease', 'timed', 'permanent'] }).notNull(),
  paused: integer('paused', { mode: 'boolean' }).notNull(),
  expiresAt: integer('expires_at'),
  revision: integer('revision').notNull(),
})

export const voiceSettings = sqliteTable('voice_settings', {
  singleton: integer('singleton').primaryKey(),
  revision: integer('revision').notNull(),
  chatId: text('chat_id'),
  speechId: text('speech_id'),
  transcriptionId: text('transcription_id'),
  overrides: text('overrides').notNull().default('{}'),
})
export { computeJobs, computeOutbox, computeNodes } from './compute-schema.js'
