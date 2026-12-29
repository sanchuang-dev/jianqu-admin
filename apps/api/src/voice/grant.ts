import type { VoiceGrantInput } from '@starter/contracts'
import type { Config } from '../config.js'
import type { Database } from '../db/client.js'
import type { voiceGrants } from '../db/schema.js'
import type { admissionSnapshot } from '../devices/identity-service.js'
import { resolveChat } from '../llm/catalog.js'
import { deviceSelection } from './selection.js'
import { transcriptionById } from './catalog.js'
import { voicePolicy, type MiniVoice } from './mini.js'

type Admission = Extract<Awaited<ReturnType<typeof admissionSnapshot>>, { ok: true }>['value']
type Grant = Pick<typeof voiceGrants.$inferSelect, 'mode' | 'expiresAt' | 'paused' | 'revision'>
export const followLease: Grant = { mode: 'lease', expiresAt: null, paused: false, revision: 0 }

// Only voice uses this deadline. Infinity is never persisted or serialized to a client.
export function voiceDeadline(grant: Grant, leaseExpiresAt: number | null) {
  if (grant.paused) return 0
  if (grant.mode === 'permanent') return Infinity
  return Math.max(grant.expiresAt ?? 0, leaseExpiresAt ?? 0)
}

export function changeGrant(current: Grant, input: VoiceGrantInput, now: number): Grant | null {
  const next = { ...current, revision: current.revision + 1 }
  switch (input.action) {
    case 'pause':
      return current.paused ? null : { ...next, paused: true }
    case 'resume':
      return current.paused ? { ...next, paused: false } : null
    case 'reset':
      return current.mode === 'lease' && !current.paused ? null : { ...followLease, revision: next.revision }
    case 'permanent':
      return current.paused || current.mode === 'permanent' ? null : { ...next, mode: 'permanent', expiresAt: null }
    case 'open':
    case 'renew': {
      if (current.paused || current.mode !== (input.action === 'open' ? 'lease' : 'timed')) return null
      const expiresAt = Math.max(now, current.expiresAt ?? 0) + input.days * 86_400_000
      return expiresAt <= 8_640_000_000_000_000 ? { ...next, mode: 'timed', expiresAt } : null
    }
  }
}

export async function deviceVoiceAccess(db: Database, access: Admission, runtime?: MiniVoice) {
  const grant = await db.query.voiceGrants.findFirst({ where: (g, { eq }) => eq(g.credentialId, access.credentialId) })
  const validUntil = voiceDeadline(grant ?? followLease, access.snapshot.leaseExpiresAt)
  // Disabled devices still need the configuration revision, but must not allocate a node.
  if (validUntil <= access.snapshot.serverTime) {
    return { ...await deviceSelection(db, access.snapshot.deviceId), validUntil, mini: null }
  }
  const policy = await voicePolicy(db, access, runtime)
  return { ...policy, validUntil }
}

// Configuration only describes the selected services. It never calls a model.
export async function servicesConfigured(db: Database, config: Config, { mini, selected }: Awaited<ReturnType<typeof voicePolicy>>) {
  if (mini !== undefined) return !!mini
  return !!(await resolveChat(db, config, selected))?.speech && !!transcriptionById(config.voice, selected?.transcriptionId)
}
