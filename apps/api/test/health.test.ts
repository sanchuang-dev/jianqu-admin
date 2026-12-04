import { describe, expect, it } from 'vitest'
import { createClient } from '@libsql/client'
import { healthSchema } from '@starter/contracts'
import { createApp } from '../src/app.js'

describe('health endpoint', () => {
  it('queries actual SQLite through Drizzle and validates the shared schema', async () => {
    const db = createClient({ url: 'file::memory:' })
    try {
      const response = await createApp(db).request('/healthz')
      expect(response.status).toBe(200)
      expect(healthSchema.parse(await response.json()).database).toBe('ready')
    } finally { db.close() }
  })
  it('reports unavailable when the actual connection is closed', async () => {
    const db = createClient({ url: 'file::memory:' })
    const app = createApp(db)
    db.close()
    expect((await app.request('/healthz')).status).toBe(503)
  })
})
