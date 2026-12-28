import { Hono } from 'hono'
import { and, count, countDistinct, desc, eq, gte, lte, max, or, sql } from 'drizzle-orm'
import { voiceUsageListSchema, voiceUsageQuerySchema } from '@starter/contracts'
import { readSession } from '../auth/session.js'
import type { Database } from '../db/client.js'
import { devices, voiceUsage } from '../db/schema.js'
import { fail, invalidInput, type Env } from '../http.js'

export function voiceUsageRoutes(db: Database) {
  const routes = new Hono<Env>()
  routes.get('/usage', async c => {
    c.header('Cache-Control', 'no-store')
    if (!await readSession(c, db)) return fail(c, 'unauthenticated')
    const parsed = voiceUsageQuerySchema.safeParse(c.req.query())
    if (!parsed.success) return invalidInput(c, parsed.error.issues)
    const { deviceId, search, from, to, page, pageSize } = parsed.data
    const pattern = '%' + (search ?? '').replace(/[\\%_]/g, char => '\\' + char) + '%'
    const where = and(
      deviceId ? eq(voiceUsage.deviceId, deviceId) : undefined,
      from !== undefined ? gte(voiceUsage.startedAt, from) : undefined,
      to !== undefined ? lte(voiceUsage.startedAt, to) : undefined,
      search ? or(sql`${devices.assetCode} like ${pattern} escape '\\'`, sql`${devices.displayName} like ${pattern} escape '\\'`) : undefined,
    )
    const joined = eq(devices.id, voiceUsage.deviceId)
    const lastAt = max(voiceUsage.startedAt)
    // A row is an admitted dialogue turn or an independent STT request, never both.
    const turn = sql`${voiceUsage.sttBytes} is null`
    const [[size], rows] = await db.batch([
      db.select({ total: countDistinct(voiceUsage.deviceId) }).from(voiceUsage)
        .innerJoin(devices, joined).where(where),
      db.select({
        deviceId: devices.id, assetCode: devices.assetCode, displayName: devices.displayName,
        turns: sql<number>`count(*) filter (where ${turn})`,
        completed: sql<number>`count(*) filter (where ${turn} and ${voiceUsage.outcome} = 'completed')`,
        failed: sql<number>`count(*) filter (where ${turn} and ${voiceUsage.outcome} = 'failed')`,
        cancelled: sql<number>`count(*) filter (where ${turn} and ${voiceUsage.outcome} = 'cancelled')`,
        sttCalls: count(voiceUsage.sttBytes),
        sttBytes: sql<number>`coalesce(sum(${voiceUsage.sttBytes}), 0)`,
        sttFailed: sql<number>`count(${voiceUsage.sttBytes}) filter (where ${voiceUsage.outcome} = 'failed')`,
        sttCancelled: sql<number>`count(${voiceUsage.sttBytes}) filter (where ${voiceUsage.outcome} = 'cancelled')`,
        ttsCalls: sql<number>`sum(${voiceUsage.ttsCalls})`,
        ttsCompleted: sql<number>`sum(${voiceUsage.ttsCompleted})`,
        ttsChars: sql<number>`sum(${voiceUsage.ttsChars})`,
        pcmBytes: sql<number>`sum(${voiceUsage.pcmBytes})`,
        tokenTurns: count(voiceUsage.inputTokens),
        input: sql<number>`coalesce(sum(${voiceUsage.inputTokens}), 0)`,
        output: sql<number>`coalesce(sum(${voiceUsage.outputTokens}), 0)`,
        lastAt,
      }).from(voiceUsage).innerJoin(devices, joined).where(where).groupBy(voiceUsage.deviceId)
        .orderBy(desc(lastAt), desc(voiceUsage.deviceId)).limit(pageSize).offset((page - 1) * pageSize),
    ])
    return c.json(voiceUsageListSchema.parse({
      rows: rows.map(({ tokenTurns, input, output, ...row }) => tokenTurns
        ? { ...row, tokens: { reportedTurns: tokenTurns, input, output } } : row),
      total: size?.total ?? 0,
    }))
  })
  return routes
}
