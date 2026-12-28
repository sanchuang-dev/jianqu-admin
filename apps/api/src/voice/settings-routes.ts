import { verifiedChats } from '../llm/catalog.js'
import { isIP } from 'node:net'
import { connect } from 'node:tls'
import { Hono } from 'hono'
import { sql } from 'drizzle-orm'
import { voiceProbeInputSchema, voiceProbeResultSchema, voiceSettingsInputSchema, voiceSettingsSchema } from '@starter/contracts'
import { auditCheck, auditFailures, auditSuccess } from '../audit/service.js'
import { actorGuard, readSession, validWrite } from '../auth/session.js'
import type { Config } from '../config.js'
import type { Database } from '../db/client.js'
import type { connectionGate } from '../db/connection-gate.js'
import { fail, invalidInput, jsonInput, type Env } from '../http.js'
import { serviceCatalog, serviceEndpoint, serviceUrl } from './catalog.js'
import { voiceSettings } from '../db/schema.js'
import { readSelection, selection as projectSelection } from './selection.js'

// Validate the certificate and host only. Never send a path, a credential, or an HTTP request.
function probe(endpoint: string) {
  const url = new URL(endpoint)
  const host = url.hostname.replace(/^\[|\]$/g, '')
  return new Promise<boolean>(resolve => {
    const socket = connect({ host, port: Number(url.port || 443), rejectUnauthorized: true,
      ...(isIP(host) ? {} : { servername: host }) })
    const timeout = setTimeout(() => finish(false), 3000)
    function finish(reachable: boolean) {
      clearTimeout(timeout)
      socket.destroy()
      resolve(reachable)
    }
    socket.once('error', () => finish(false))
    socket.once('secureConnect', () => finish(socket.authorized))
  })
}

export function voiceSettingsRoutes(db: Database, config: Config, run: ReturnType<typeof connectionGate>) {
  const routes = new Hono<Env>()
  const { voice } = config
  const base = serviceCatalog(voice)
  async function catalog() {
    const managed = await verifiedChats(db, config)
    return { ...base, chats: [...base.chats, ...managed] }
  }
  routes.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    await next()
  })
  routes.get('/', async c => run(false, async () => {
    const actor = await readSession(c, db)
    if (!actor) return fail(c, 'unauthenticated')
    if (actor.user.role !== 'admin') return fail(c, 'forbidden')
    const selection = await readSelection(db) ?? {
      revision: 0, chatId: voice ? 'default' : null, speechId: voice?.speech ? 'default' : null,
    }
    return c.json(voiceSettingsSchema.parse({ ...selection, ...await catalog() }))
  }))

  routes.put('/', auditFailures(db, 'voice.settings_save', 'voice_settings', 'none', run), async c => {
    const actor = await run(false, () => readSession(c, db))
    if (!actor) return fail(c, 'unauthenticated')
    if (!validWrite(c, config, actor.token)) return fail(c, 'csrf_denied')
    if (actor.user.role !== 'admin') return fail(c, 'forbidden')
    if (!voice && !config.llmKey) return fail(c, 'voice_unavailable')
    const input = voiceSettingsInputSchema.safeParse(await jsonInput(c))
    if (!input.success) return invalidInput(c, input.error.issues)
    const { revision, chatId, speechId, transcriptionId, overrides } = input.data
    if (revision === Number.MAX_SAFE_INTEGER) return fail(c, 'conflict')
    return run(true, async () => {
      const available = await catalog()
      const choices = [input.data, ...Object.values(overrides ?? {})]
      if (choices.some(choice => (choice.chatId && !available.chats.some(chat => chat.id === choice.chatId))
        || (choice.transcriptionId && !serviceUrl(voice, 'transcription', choice.transcriptionId))
        || (choice.speechId && !serviceUrl(voice, 'speech', choice.speechId)))) {
        return fail(c, 'invalid_input')
      }
      const allowed = actorGuard(actor)
      const write = revision === 0
        ? sql`insert into voice_settings (singleton, revision, chat_id, speech_id, transcription_id, overrides)
            select 1, 1, ${chatId}, ${speechId}, ${transcriptionId ?? null}, ${JSON.stringify(overrides ?? {})} where ${allowed} on conflict(singleton) do nothing`
        : sql`update voice_settings set revision = revision + 1, chat_id = ${chatId}, speech_id = ${speechId},
            transcription_id = ${transcriptionId === undefined ? sql`transcription_id` : transcriptionId},
            overrides = ${overrides ? JSON.stringify(overrides) : sql`overrides`}
            where singleton = 1 and revision = ${revision} and ${allowed}`
      const [result, , [saved]] = await db.batch([
        db.run(write),
        auditSuccess(db, c, actor, { action: 'voice.settings_save', resourceType: 'voice_settings', resourceId: null },
          { revision: revision + 1 }),
        db.select().from(voiceSettings).limit(1),
      ])
      if (!result.rowsAffected) return fail(c, await readSession(c, db) ? 'conflict' : 'unauthenticated')
      return c.json(voiceSettingsSchema.parse({ ...available, ...projectSelection(saved!) }))
    })
  })

  routes.post('/probe', auditFailures(db, 'voice.probe', 'voice_settings', 'none', run), async c => {
    const actor = await run(false, () => readSession(c, db))
    if (!actor) return fail(c, 'unauthenticated')
    if (!validWrite(c, config, actor.token)) return fail(c, 'csrf_denied')
    if (actor.user.role !== 'admin') return fail(c, 'forbidden')
    if (!voice) return fail(c, 'voice_unavailable')
    const input = voiceProbeInputSchema.safeParse(await jsonInput(c))
    if (!input.success) return invalidInput(c, input.error.issues)
    const { kind, id } = input.data
    const endpoint = serviceEndpoint(voice, kind, id)
    if (!endpoint) return fail(c, 'invalid_input')
    const start = performance.now()
    const reachable = 'ready' in endpoint ? endpoint.ready() : await probe(endpoint.url)
    const elapsedMs = Math.round(performance.now() - start)
    const result = await run(false, async () => auditCheck(db, c, actor,
      { action: 'voice.probe', resourceType: 'voice_settings', resourceId: null }, { kind, reachable }))
    if (!result.rowsAffected) return fail(c, 'unauthenticated')
    return c.json(voiceProbeResultSchema.parse({ reachable, elapsedMs }))
  })
  return routes
}
