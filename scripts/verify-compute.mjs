// Run in a separate process against a disposable database. No TCP listeners,
// online identity, hardware or broker credentials are used for this check.
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp, gateFor } from '../apps/api/dist/app.js'
import { loadConfig } from '../apps/api/dist/config.js'
import { databaseFor, openDatabase } from '../apps/api/dist/db/client.js'
import { bootstrapAdmin } from '../apps/api/dist/auth/bootstrap.js'
import { NodePool, digest } from '../apps/api/dist/compute/pool.js'
import { ledgerFor } from '../apps/api/dist/compute/ledger.js'

const dir = await mkdtemp(join(tmpdir(), 'bcm-verify-compute-'))
const origin = 'https://compute-check.example.invalid'
const credentials = { username: 'compute-check', password: 'test-only-' + randomUUID() }
const config = loadConfig({ NODE_ENV: 'test', DATABASE_PATH: join(dir, 'probe.sqlite'), TRUSTED_ORIGINS: origin })
let db, pool
try {
  db = await openDatabase(config)
  await bootstrapAdmin(databaseFor(db), credentials)
  // No issued grants or listeners. This check covers registration and
  // persisted ownership, not actual node connectivity.
  pool = new NodePool([23481], 23482, randomBytes(32).toString('hex'), {})
  const app = createApp(db, config, fetch, pool)
  const json = { origin, 'content-type': 'application/json' }
  const post = (path, body, headers = json) => app.request(path, {
    method: 'POST', headers, body: JSON.stringify(body),
  })
  assert.equal((await app.request('/compute')).status, 401)
  const login = await post('/auth/login', credentials)
  assert.equal(login.status, 200)
  const cookie = login.headers.get('set-cookie').split(';')[0]
  const auth = { ...json, cookie, 'x-csrf-token': (await login.json()).csrfToken }
  const label = { name: 'TEST node' }
  assert.equal((await post('/compute/nodes', label, { ...json, cookie })).status, 403)
  const created = await post('/compute/nodes', label, auth)
  assert.equal(created.status, 201)
  const { node, code } = await created.json()
  assert.equal(node.state, 'pending')
  assert.equal(node.ready, false)
  assert.ok(typeof code === 'string' && code.length === 48)
  const action = revision => post('/compute/nodes/' + node.id + '/action', { action: 'revoke', revision }, auth)
  assert.equal((await action(node.revision + 1)).status, 409)
  assert.equal((await action(node.revision)).status, 200)
  const list = await app.request('/compute', { headers: { cookie } })
  assert.equal(list.status, 200)
  const overview = await list.json()
  assert.ok(!JSON.stringify(overview).includes(code))
  assert.equal(overview.nodes[0].state, 'revoked')
  assert.equal(overview.nodes[0].ready, false)
  const ledger = ledgerFor(db, gateFor(db))
  const key = randomUUID()
  const hash = digest('transcode sample')
  const job = await ledger.submit(key, hash)
  assert.equal((await ledger.submit(key, hash)).jobId, job.jobId)
  db.close()
  db = await openDatabase(config)
  const reopened = ledgerFor(db, gateFor(db))
  assert.equal((await reopened.pending())[0].jobId, job.jobId)
  assert.equal((await reopened.cancel(job.jobId)).state, 'cancelled')
  assert.equal((await reopened.pending()).length, 0)
  console.log('BCM_COMPUTE_ISOLATED_ADMIN_LEDGER=PASS')
} finally {
  pool?.close()
  db?.close()
  await rm(dir, { recursive: true, force: true, maxRetries: 7, retryDelay: 250 })
}
