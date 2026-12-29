import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { computeKey } from '@starter/contracts'
import { z } from 'zod'
import type { admissionSnapshot } from '../devices/identity-service.js'
import type { Database } from '../db/client.js'
import { deviceSelection } from './selection.js'
import type { Inference } from './inference.js'

const grant = z.strictObject({
  deviceId: z.uuid(), installationId: z.uuidv4(), credentialIssuedAt: z.int().positive(), nodeId: computeKey,
})
type Admission = Extract<Awaited<ReturnType<typeof admissionSnapshot>>, { ok: true }>['value']
export type MiniVoice = { home: string, node?: (nodeId: string) => Inference }

// The operator installs or removes this file atomically. Read one bounded descriptor
// per request; an invalid file or an offline node must not send Mini audio elsewhere.
async function readGrant(home: string, deviceId: string) {
  const file = await open(join(home, `mini-voice-${deviceId}.json`),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > 1024 || (process.platform !== 'win32' &&
        ((stat.mode & 0o027) !== 0 || (stat.uid !== 0 && stat.uid !== process.getuid?.())))) {
      throw new Error('Invalid Mini authorization')
    }
    const bytes = Buffer.alloc(1025)
    const { bytesRead } = await file.read(bytes)
    if (bytesRead !== stat.size) throw new Error('Changed Mini authorization')
    return grant.parse(JSON.parse(bytes.toString('utf8', 0, bytesRead)))
  } finally { await file.close() }
}

type Policy = Awaited<ReturnType<typeof deviceSelection>> & {
  // Absent: ordinary service selection. Null: explicitly unavailable, with no fallback.
  mini?: Inference | null
}

export async function voicePolicy(db: Database, access: Pick<Admission, 'installationId' | 'credentialIssuedAt'> & {
  snapshot: Pick<Admission['snapshot'], 'deviceId' | 'environment'>
}, runtime?: MiniVoice): Promise<Policy> {
  const { deviceId, environment } = access.snapshot
  const current = await deviceSelection(db, deviceId)
  if (!runtime || environment !== 'TEST' || current.terminalType !== 'esp32') return current
  const blocked = { ...current, mini: null }
  if (!grant.shape.deviceId.safeParse(deviceId).success) return blocked
  let permit
  try {
    permit = await readGrant(runtime.home, deviceId)
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? current : blocked
  }
  if (permit.deviceId !== deviceId || permit.installationId !== access.installationId ||
      permit.credentialIssuedAt !== access.credentialIssuedAt) return blocked
  const node = runtime.node?.(permit.nodeId)
  return node?.ready() ? { ...current, mini: node } : blocked
}
