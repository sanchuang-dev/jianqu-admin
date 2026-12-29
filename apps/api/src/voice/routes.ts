import { Hono, type Context } from 'hono'
import { stream } from 'hono/streaming'
import { deviceTokenSchema, xiaonuanConfigSchema, xiaonuanVoicePath, maxTranscriptionBytes, transcriptionResultSchema, voiceEventSchema, voiceTurnSchema, type VoiceEvent } from '@starter/contracts'
import type { Config } from '../config.js'
import type { Database } from '../db/client.js'
import type { connectionGate } from '../db/connection-gate.js'
import { voiceUsage } from '../db/schema.js'
import { admissionSnapshot } from '../devices/identity-service.js'
import { fail, invalidInput, jsonInput, type Env } from '../http.js'
import { voicePolicy, type MiniVoice } from './mini.js'
import { withInference } from './inference.js'
import { transcribe } from './transcribe.js'
import { resolveChat } from '../llm/catalog.js'
import { transcriptionById } from './catalog.js'
import { runTurn, SynthesisError } from './turn.js'

function deviceToken(c: Context<Env>) {
  return deviceTokenSchema.safeParse(/^Bearer ([A-Za-z0-9_-]+)$/i.exec(c.req.header('Authorization') ?? '')?.[1])
}

export function xiaonuanRoutes(db: Database, config: Config, runtime?: MiniVoice) {
  const routes = new Hono<Env>()
  routes.get('/config', async c => {
    if (!config.deviceBinding) return fail(c, 'not_found')
    const token = deviceToken(c)
    if (!token.success) return fail(c, 'device_credential_invalid')
    const access = await admissionSnapshot(db, config.deviceBinding, token.data)
    if (!access.ok) return fail(c, access.code)
    const { deviceId, environment, serverTime, accessState } = access.value.snapshot
    const { terminalType, selected, mini } = await voicePolicy(db, access.value, runtime)
    if (terminalType !== 'esp32') return fail(c, 'forbidden')

    // Configuration is a hint for the next connection, never a lease or a health check.
    const enabled = accessState === 'ACTIVE' && (mini === undefined
      ? !!(await resolveChat(db, config, selected))?.speech && !!transcriptionById(config.voice, selected?.transcriptionId)
      : !!mini)
    return c.json(xiaonuanConfigSchema.parse({
      deviceId, environment, serverTime, revision: selected?.revision ?? 0,
      voice: { enabled, path: xiaonuanVoicePath },
    }))
  })
  return routes
}

export function voiceRoutes(db: Database, config: Config, run: ReturnType<typeof connectionGate>, runtime?: MiniVoice) {
  const routes = new Hono<Env>()
  const { deviceBinding: binding } = config
  const active = new Set<string>()
  const recognizing = new Set<string>()

  function recordUsage(row: typeof voiceUsage.$inferInsert) {
    void run(false, async () => db.insert(voiceUsage).values(row)).catch(() => {
      process.stderr.write(JSON.stringify({ event: 'voice.usage_write_failed', requestId: row.requestId }) + '\n')
    })
  }

  async function accessFor(bound: NonNullable<Config['deviceBinding']>, token: string) {
    return run(false, async () => {
      const access = await admissionSnapshot(db, bound, token)
      if (!access.ok) return access
      const { accessState, leaseExpiresAt } = access.value.snapshot
      if (accessState !== 'ACTIVE' || !leaseExpiresAt) return { ok: false, code: 'voice_lease_required' } as const
      const { selected, mini } = await voicePolicy(db, access.value, runtime)
      if (mini === null) return { ok: false, code: 'voice_unavailable' } as const
      return { ok: true, value: { ...access.value.snapshot, leaseExpiresAt, selected, mini } } as const
    })
  }

  routes.post('/transcribe', async c => {
    c.header('Cache-Control', 'no-store')
    if (!binding) return fail(c, 'not_found')
    const token = deviceToken(c)
    if (!token.success) return fail(c, 'device_credential_invalid')
    if (c.req.header('Content-Type')?.toLowerCase() !== 'application/octet-stream'
        || c.req.header('X-Sample-Rate') !== '16000' || c.req.header('Content-Encoding')) return fail(c, 'invalid_input')
    const pcm = new Uint8Array(await c.req.arrayBuffer())
    if (pcm.byteLength > maxTranscriptionBytes) return fail(c, 'body_too_large')
    if (!pcm.byteLength || pcm.byteLength % 2) return fail(c, 'invalid_input')
    const access = await accessFor(binding, token.data)
    if (!access.ok) return fail(c, access.code)
    const { deviceId, selected, serverTime, leaseExpiresAt, mini } = access.value
    const required = c.req.header('X-Jianqu-Require-Inference')
    if (required !== undefined && (required !== 'compute-v1' || !mini)) return fail(c, 'voice_unavailable')
    const upstream = mini ?? transcriptionById(config.voice, selected?.transcriptionId)
    if (!upstream) return fail(c, 'voice_unavailable')
    if (recognizing.has(deviceId)) {
      c.header('Retry-After', '1')
      return fail(c, 'rate_limited')
    }
    const lease = leaseExpiresAt - Math.max(serverTime, Date.now())
    if (lease <= 0) return fail(c, 'voice_lease_required')
    const disconnected = c.req.raw.signal
    const deadline = AbortSignal.timeout(Math.min(8000, lease))
    const signal = AbortSignal.any([disconnected, deadline])
    const requestId = c.get('requestId')
    let outcome: typeof voiceUsage.$inferInsert.outcome = 'failed'
    recognizing.add(deviceId)
    try {
      const text = await transcribe(upstream, pcm, signal)
      signal.throwIfAborted()
      outcome = 'completed'
      return c.json(transcriptionResultSchema.parse({ text }))
    } catch {
      if (disconnected.aborted) outcome = 'cancelled'
      if (deadline.aborted) return fail(c, lease <= 8000 ? 'voice_lease_required' : 'voice_timeout')
      return fail(c, 'voice_transcription_failed')
    } finally {
      recognizing.delete(deviceId)
      recordUsage({ requestId, deviceId, startedAt: serverTime, outcome, sttBytes: pcm.byteLength,
        ttsCalls: 0, ttsCompleted: 0, ttsChars: 0, pcmBytes: 0 })
    }
  })

  routes.post('/turn', async c => {
    const start = performance.now()
    const elapsed = () => Math.round(performance.now() - start)
    if (!binding) return fail(c, 'not_found')
    const token = deviceToken(c)
    if (!token.success) return fail(c, 'device_credential_invalid')
    const input = voiceTurnSchema.safeParse(await jsonInput(c))
    if (!input.success) return invalidInput(c, input.error.issues)
    const access = await accessFor(binding, token.data)
    if (!access.ok) return fail(c, access.code)
    const { deviceId, environment, serverTime, leaseExpiresAt, selected, mini } = access.value
    // Hold one resolved pair for the whole stream, including every synthesis segment.
    const voice = mini ? withInference(null, mini) : await run(false, () => resolveChat(db, config, selected))
    if (!voice || (input.data.speak && !voice.speech)) return fail(c, 'voice_unavailable')
    // A client may restrict its request to the managed node, never override admin policy.
    const required = c.req.header('X-Jianqu-Require-Inference')
    if (required !== undefined && (required !== 'compute-v1' || !('post' in voice.chat)
      || (input.data.speak && (!voice.speech || !('post' in voice.speech))))) return fail(c, 'voice_unavailable')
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
      const tokensUsed: Pick<typeof voiceUsage.$inferInsert, 'inputTokens' | 'outputTokens'> = {}
      const usage = { ttsCalls: 0, ttsCompleted: 0, ttsChars: 0, pcmBytes: 0, chatId: mini ? 'compute-chat' : selected?.chatId ?? 'default' }
      let outcome: typeof voiceUsage.$inferInsert.outcome = 'failed'
      const log = { event: 'voice.turn', requestId, provider: voice.provider, model: voice.model }
      try {
        await send({ type: 'start', environment, deviceId, requestId, serverTime })
        signal.throwIfAborted()
        const stats = await runTurn(voice, input.data, signal, elapsed, send, usage, tokens => {
          tokensUsed.inputTokens = tokens.inputTokens
          tokensUsed.outputTokens = tokens.outputTokens
        })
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
        recordUsage({ requestId, deviceId, startedAt: serverTime, outcome, ...usage, ...tokensUsed })
      }
    })
  })
  return routes
}
