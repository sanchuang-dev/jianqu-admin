import { Hono } from 'hono'
import { stream } from 'hono/streaming'
import { deviceTokenSchema, voiceEventSchema, voiceTurnSchema, type VoiceEvent } from '@starter/contracts'
import type { Config } from '../config.js'
import type { Database } from '../db/client.js'
import type { connectionGate } from '../db/connection-gate.js'
import { voiceUsage } from '../db/schema.js'
import { admission } from '../devices/identity-service.js'
import { fail, invalidInput, jsonInput, type Env } from '../http.js'
import { deviceSelection } from './selection.js'
import { resolveVoice } from './catalog.js'
import { runTurn, SynthesisError } from './turn.js'

export function voiceRoutes(db: Database, config: Config, run: ReturnType<typeof connectionGate>) {
  const routes = new Hono<Env>()
  const active = new Set<string>()
  const { deviceBinding: binding } = config

  routes.post('/turn', async c => {
    const start = performance.now()
    const elapsed = () => Math.round(performance.now() - start)
    if (!binding) return fail(c, 'not_found')
    const token = deviceTokenSchema.safeParse(/^Bearer ([A-Za-z0-9_-]+)$/i.exec(c.req.header('Authorization') ?? '')?.[1])
    if (!token.success) return fail(c, 'device_credential_invalid')
    const input = voiceTurnSchema.safeParse(await jsonInput(c))
    if (!input.success) return invalidInput(c, input.error.issues)
    const access = await run(false, () => admission(db, binding, token.data))
    if (!access.ok) return fail(c, access.code)
    const { deviceId, environment, serverTime, leaseExpiresAt, accessState } = access.value
    if (accessState !== 'ACTIVE' || !leaseExpiresAt) return fail(c, 'voice_lease_required')
    // Hold one resolved pair for the whole stream, including every synthesis segment.
    const voice = config.voice && resolveVoice(config.voice, await run(false, () => deviceSelection(db, deviceId)))
    if (!voice || (input.data.speak && !voice.speech)) return fail(c, 'voice_unavailable')
    if (active.has(deviceId)) {
      c.header('Retry-After', '1')
      return fail(c, 'rate_limited')
    }
    const requestId = c.get('requestId')
    const client = new AbortController()
    const disconnected = AbortSignal.any([c.req.raw.signal, client.signal])
    const remaining = 14000 - elapsed()
    if (remaining <= 0) return fail(c, 'voice_timeout')
    const lease = leaseExpiresAt - Math.max(serverTime, Date.now())
    if (lease <= 0) return fail(c, 'voice_lease_required')
    const deadline = AbortSignal.timeout(Math.min(remaining, lease))
    const signal = AbortSignal.any([disconnected, deadline])
    c.header('Content-Type', 'application/x-ndjson; charset=utf-8')
    c.header('X-Accel-Buffering', 'no')
    active.add(deviceId)
    return stream(c, async output => {
      output.onAbort(() => client.abort())
      const send = async (event: VoiceEvent) => {
        disconnected.throwIfAborted()
        await output.writeln(JSON.stringify(voiceEventSchema.parse(event)))
      }
      const usage = { ttsCalls: 0, ttsCompleted: 0, ttsChars: 0, pcmBytes: 0 }
      let outcome: typeof voiceUsage.$inferInsert.outcome = 'failed'
      const log = { event: 'voice.turn', requestId, provider: voice.provider, model: voice.model }
      try {
        await send({ type: 'start', environment, deviceId, requestId, serverTime })
        signal.throwIfAborted()
        const stats = await runTurn(voice, input.data, signal, elapsed, send, usage)
        signal.throwIfAborted()
        await send({ type: 'done', stats })
        outcome = 'completed'
        process.stdout.write(JSON.stringify({ ...log, outcome: 'done', ...stats }) + '\n')
      } catch (error) {
        outcome = disconnected.aborted ? 'cancelled' : 'failed'
        const code = deadline.aborted ? (lease <= remaining ? 'voice_lease_required' : 'voice_timeout')
          : error instanceof SynthesisError ? 'voice_synthesis_failed' : 'voice_generation_failed'
        process.stdout.write(JSON.stringify({ ...log, outcome: disconnected.aborted ? 'cancelled' : code, totalMs: elapsed() }) + '\n')
        if (!disconnected.aborted) await send({ type: 'error', code })
      } finally {
        active.delete(deviceId)
        // One row per admitted turn. The terminal event and stream close never wait for accounting.
        const row = { requestId, deviceId, startedAt: serverTime, outcome, ...usage }
        void run(false, async () => db.insert(voiceUsage).values(row)).catch(() => {
          process.stderr.write(JSON.stringify({ event: 'voice.usage_write_failed', requestId }) + '\n')
        })
      }
    })
  })
  return routes
}
