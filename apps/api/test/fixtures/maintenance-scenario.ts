import { randomUUID } from 'node:crypto'
import { isAbsolute, relative, resolve } from 'node:path'
import { loadConfig } from '../../src/config.js'
import { openDatabase, databaseFor } from '../../src/db/client.js'
import { bootstrapAdmin } from '../../src/auth/bootstrap.js'
import { createApp } from '../../src/app.js'
import { sessionSchema } from '@starter/contracts'

const config = loadConfig()
if (config.environment !== 'test' || !process.env.STARTER_TEST_DIR) throw new Error('Maintenance scenario requires an isolated test environment')
const rel = relative(resolve(process.env.STARTER_TEST_DIR), resolve(config.databasePath))
if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error('Fixture database must be inside the isolated test directory')
const client = await openDatabase(config)
try {
  const app = createApp(client, config)
  const operation = process.argv[2]
  if (operation === 'create') {
    const password = 'test-only-' + randomUUID()
    await bootstrapAdmin(databaseFor(client), { username: 'fixture-admin', password })
    const origin = config.trustedOrigins[0]!
    const login = await app.request('/auth/login', {
      method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'fixture-admin', password }),
    })
    if (login.status !== 200) throw new Error('Fixture login failed')
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!
    const session = sessionSchema.parse(await login.json())
    const created = await app.request('/records', {
      method: 'POST', headers: { origin, cookie, 'x-csrf-token': session.csrfToken, 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'before backup', description: '' }),
    })
    if (created.status !== 201) throw new Error('Fixture record creation failed')
    console.log(JSON.stringify({ cookie }))
  } else if (operation === 'write') {
    await client.execute("INSERT INTO records VALUES ('after', 'after backup', '', 2, 2)")
    console.log('{}')
  } else if (operation === 'verify') {
    const health = await app.request('/healthz')
    const session = await app.request('/auth/session', { headers: { cookie: process.env.MAINTENANCE_TEST_COOKIE ?? '' } })
    const rows = await client.execute('SELECT title FROM records ORDER BY title')
    console.log(JSON.stringify({ healthy: health.status === 200, sessionStatus: session.status, titles: rows.rows.map(row => row.title) }))
  } else throw new Error('Unknown fixture operation')
} finally { client.close() }
