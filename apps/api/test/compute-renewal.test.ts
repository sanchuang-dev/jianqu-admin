import { execFileSync } from 'node:child_process'
import { generateKeyPairSync, randomBytes, randomUUID, sign, X509Certificate } from 'node:crypto'
import { existsSync, unlinkSync, writeFileSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { expect, it, vi } from 'vitest'
import { gateFor } from '../src/app.js'
import { controlRoutes } from '../src/compute/control.js'
import { digest, NodePool } from '../src/compute/pool.js'
import { loadConfig } from '../src/config.js'
import { databaseFor, openDatabase } from '../src/db/client.js'
import { computeNodes as nodes } from '../src/db/compute-schema.js'

// Use the same OpenSSL dependency as the TEST harness.
function certificates(dir: string) {
  const bundled = join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'usr', 'bin', 'openssl.exe')
  const openssl = process.env.COMPUTE_OPENSSL ?? (existsSync(bundled) ? bundled : 'openssl')
  const config = join(dir, 'leaf.cnf')
  writeFileSync(config, `[req]
distinguished_name=dn
x509_extensions=leaf
[dn]
[leaf]
basicConstraints=critical,CA:FALSE
subjectAltName=IP:127.0.0.1
keyUsage=critical,digitalSignature
extendedKeyUsage=serverAuth
`)
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  function issue(days: number) {
    const path = join(dir, 'test-key.pem')
    writeFileSync(path, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' })
    try {
      const pem = execFileSync(openssl, ['req', '-x509', '-new', '-key', path, '-config', config,
        '-days', String(days), '-subj', '/CN=BCM'], { windowsHide: true })
      return new X509Certificate(pem)
    } finally {
      unlinkSync(path)
    }
  }
  return { privateKey, issue }
}

it('resumes a protected enrollment and renews only a drained, active resident on the approved key', async ({ onTestFinished }) => {
  const root = process.env.STARTER_TEST_DIR
  if (!root) throw Error('Use the isolated runner')
  const dir = await mkdtemp(join(root, 'compute-renewal-'))
  const client = await openDatabase(loadConfig({ NODE_ENV: 'test', DATABASE_PATH: join(dir, 'app.sqlite') }))
  const db = databaseFor(client)
  const pool = new NodePool([23481], 443, randomBytes(32).toString('hex'), { cert: '', key: '' },
    randomBytes(32), undefined, true)
  onTestFinished(() => { pool.close(); client.close() })
  const app = controlRoutes(db, gateFor(client), pool)
  const trial = controlRoutes(db, gateFor(client), pool, false)
  const nodeId = randomUUID()
  const { privateKey, issue } = certificates(dir)
  const leaf = issue(7)
  const fingerprint = leaf.fingerprint256
  const code = randomBytes(24).toString('hex')
  const claimSecret = randomBytes(32).toString('hex')
  const registration = { environment: 'TEST', code, certificate: leaf.toString(), claimSecret }
  await db.insert(nodes).values({ id: nodeId, name: 'test', state: 'pending', port: 23481,
    codeHash: digest(code), expiresAt: Date.now() + 60_000 })
  const post = (op: string, body: object, token = '', target = app) => target.request('/compute-node/v1/' + op, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
    body: JSON.stringify(body),
  })
  expect((await post('enroll', registration)).status).toBe(201)
  expect(await (await post('enroll', registration)).json()).toEqual({ nodeId })
  expect((await post('enroll', registration, '', trial)).status).toBe(403)
  expect((await post('enroll', { ...registration, claimSecret: digest(claimSecret) })).status).toBe(403)
  expect((await post('claim', { nodeId, claimSecret })).status).toBe(202)
  const [row] = await db.update(nodes).set({ state: 'active', generation: 1 }).where(eq(nodes.id, nodeId)).returning()
  const token = pool.credential(row!)
  expect(await (await post('claim', { nodeId, claimSecret })).json()).toEqual({ credential: token })
  const capacity = { bootId: 'boot', slots: 2, cpuCount: 4, freeDiskMiB: 4096, freeMemoryMiB: 4096,
    runningJobs: 0, activeStreams: 0, activeSync: 0 }
  const sync = { nodeId, fingerprint, capacity }
  expect((await post('sync', sync, token)).status).toBe(200)
  expect((await post('claim', { nodeId, claimSecret })).status).toBe(403)
  expect((await post('enroll', registration)).status).toBe(403)

  const next = issue(90)
  function signed(cert: X509Certificate) {
    const message = 'BCM-Compute-Renew-v1:TEST:' + nodeId + ':' + fingerprint + ':' + cert.fingerprint256
    return { previous: fingerprint, certificate: cert.toString(),
      proof: sign('sha256', Buffer.from(message), privateKey).toString('base64') }
  }
  const renewal = signed(next)
  const request = { ...sync, renewal }
  expect((await post('sync', request)).status).toBe(403)
  expect((await post('sync', request, token, trial)).status).toBe(400)
  expect((await post('grant', { nodeId, fingerprint, renewal }, token)).status).toBe(400)
  expect((await post('sync', { ...sync, renewal: signed(certificates(dir).issue(90)) }, token)).status).toBe(403)
  expect((await post('sync', { ...sync, renewal: { ...renewal, proof: 'AAAA' } }, token)).status).toBe(403)
  expect((await post('sync', { ...sync, renewal: signed(issue(365)) }, token)).status).toBe(403)
  expect(await (await post('sync', request, token)).json()).toMatchObject({ generation: 1, resetTunnel: true })

  const grant = pool.grant(row!)
  pool.heartbeat(row!, capacity)
  // Simulate successful RPC probes while retaining real reservations, drain and grant state.
  const ready = vi.spyOn(pool, 'ready').mockReturnValue(true)
  const hold = pool.node.reserve?.()
  expect(hold).toBeDefined()
  expect(await (await post('sync', request, token)).json()).toMatchObject({ generation: 1 })
  hold!.release()
  const busy = { ...request, capacity: { ...capacity, activeStreams: 1 } }
  expect(await (await post('sync', busy, token)).json()).toMatchObject({ generation: 1 })
  const ack = { state: 'active', generation: 2, renewedFingerprint: next.fingerprint256 }
  expect(await (await post('sync', request, token)).json()).toEqual(ack)
  ready.mockRestore()
  expect(pool.authorize(grant.permit)).toBe(false)
  expect(await (await post('sync', request, token)).json()).toEqual(ack)
  const [renewed] = await db.select().from(nodes).where(eq(nodes.id, nodeId))
  expect(renewed).toMatchObject({ generation: 2, fingerprint: next.fingerprint256, lastSeenAt: null })
  expect(pool.credential(renewed!)).toBe(token)
  expect((await post('sync', sync, token)).status).toBe(403)
  expect((await post('grant', { nodeId, fingerprint }, token)).status).toBe(403)
  expect((await post('sync', { ...sync, fingerprint: next.fingerprint256 }, token)).status).toBe(200)
  await db.update(nodes).set({ state: 'revoked' }).where(eq(nodes.id, nodeId))
  expect((await post('sync', request, token)).status).toBe(403)
})
