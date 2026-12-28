import { compactDecrypt, CompactEncrypt } from 'jose'
import { eq, isNotNull } from 'drizzle-orm'
import type { LlmCreate, VoiceSettingsInput } from '@starter/contracts'
import type { Config } from '../config.js'
import type { Database } from '../db/client.js'
import { llmModels } from '../db/schema.js'
import { resolveVoice } from '../voice/catalog.js'
import { isManagedChat, type VoiceConfig } from '../voice/config.js'

type Row = typeof llmModels.$inferSelect
const prefix = 'llm-'
export function serviceId(id: string) { return prefix + id }
export function selectedIds(selection: VoiceSettingsInput | null) {
  return new Set([selection?.chatId, ...Object.values(selection?.overrides ?? {}).map(v => v?.chatId)])
}

function binding(config: Config, row: Pick<Row, 'id' | 'model' | 'baseUrl'>) {
  return JSON.stringify([config.deviceBinding?.deploymentId, row.id, row.model, row.baseUrl])
}

export async function seal(config: Config, id: string, input: LlmCreate) {
  return new CompactEncrypt(Buffer.from(input.apiKey)).setProtectedHeader({
    alg: 'dir', enc: 'A256GCM', kid: binding(config, { id, ...input }),
  }).encrypt(config.llmKey!)
}

export async function credentials(config: Config, row: Row) {
  const { plaintext, protectedHeader } = await compactDecrypt(row.sealedKey, config.llmKey!, {
    keyManagementAlgorithms: ['dir'], contentEncryptionAlgorithms: ['A256GCM'],
  })
  if (protectedHeader.kid !== binding(config, row)) throw new Error('Model binding mismatch')
  return { url: row.baseUrl, key: Buffer.from(plaintext).toString() }
}

export async function verifiedChats(db: Database, config: Config) {
  if (!config.llmKey) return []
  const rows = await db.select({ id: llmModels.id, label: llmModels.label, model: llmModels.model })
    .from(llmModels).where(isNotNull(llmModels.verifiedAt))
  return rows.map(row => ({ ...row, id: serviceId(row.id), provider: 'openai-compatible' as const }))
}

export async function resolveChat(db: Database, config: Config, selection: VoiceSettingsInput | null): Promise<VoiceConfig | null> {
  const id = selection?.chatId
  if (!id || !isManagedChat(id)) {
    return resolveVoice(config.voice, selection)
  }
  if (!config.llmKey) return null
  const [row] = await db.select().from(llmModels).where(eq(llmModels.id, id.slice(prefix.length)))
  if (!row?.verifiedAt) return null
  const base = resolveVoice(config.voice, { chatId: 'default', speechId: selection!.speechId })
  try {
    return { provider: 'openai-compatible', model: row.model, chat: await credentials(config, row), speech: base?.speech }
  } catch {
    // A missing or mismatched key must not route the device elsewhere.
    return null
  }
}
