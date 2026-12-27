import { eq } from 'drizzle-orm'
import { voiceOverridesSchema, type VoiceSettingsInput } from '@starter/contracts'
import type { Database } from '../db/client.js'
import { devices, voiceSettings } from '../db/schema.js'

export function selection(row: typeof voiceSettings.$inferSelect): VoiceSettingsInput {
  const { revision, chatId, speechId } = row
  const overrides = voiceOverridesSchema.parse(JSON.parse(row.overrides))
  return { revision, chatId, speechId, ...(row.transcriptionId ? { transcriptionId: row.transcriptionId } : {}),
    ...(Object.keys(overrides).length ? { overrides } : {}) }
}

export async function readSelection(db: Database) {
  const [row] = await db.select().from(voiceSettings).limit(1)
  return row ? selection(row) : null
}

// Join the registered device and the policy in one snapshot. An omitted field inherits.
// An explicit null disables the service and must never fall back to the shared provider.
export async function deviceSelection(db: Database, deviceId: string) {
  const [row] = await db.select({ settings: voiceSettings, terminalType: devices.terminalType })
    .from(devices).leftJoin(voiceSettings, eq(voiceSettings.singleton, 1)).where(eq(devices.id, deviceId)).limit(1)
  const terminalType = row?.terminalType ?? null
  if (!row?.settings) return { terminalType, selected: null }
  const { overrides, ...defaults } = selection(row.settings)
  return { terminalType, selected: { ...defaults, ...(terminalType && overrides?.[terminalType]) } }
}
