import type { VoiceSettingsInput } from '@starter/contracts'
import type { Database } from '../db/client.js'
import { voiceSettings } from '../db/schema.js'

/** No saved row uses the original file configuration. A saved null disables that service. */
export async function readSelection(db: Database): Promise<VoiceSettingsInput | null> {
  const { revision, chatId, speechId } = voiceSettings
  const [row] = await db.select({ revision, chatId, speechId }).from(voiceSettings).limit(1)
  return row ?? null
}
