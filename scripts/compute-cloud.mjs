// One-shot controller for a single Windows TEST node. No public listener or tunnel setup.
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { chmod, mkdir, mkdtemp, readFile, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import { request } from 'node:https'
import { createServer, isIPv4 } from 'node:net'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { managedLab } from '../apps/api/dist/compute/managed-lab.js'
import { protoTrial } from '../apps/api/dist/compute/proto-trial.js'
import { frames } from './compute-mixed.mjs'
import { certificates, launch } from './compute-trial.mjs'

const env = process.env
const local = '127.0.0.1'
const host = env.COMPUTE_LAN_HOST ?? local
const peer = env.COMPUTE_LAN_WINDOWS
const handoff = env.COMPUTE_HANDOFF
const privateIP = ip => isIPv4(ip) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)
assert.equal(env.NODE_ENV, 'test')
assert.ok(handoff && isAbsolute(handoff), 'New absolute COMPUTE_HANDOFF directory required')
if (env.COMPUTE_LAN_HOST !== undefined || peer !== undefined) {
  assert.ok(privateIP(host) && privateIP(peer) && host !== peer, 'Expected two distinct private IPv4 addresses')
}

const trial = env.COMPUTE_PROTO_DIGEST === undefined ? undefined : protoTrial(env.COMPUTE_PROTO_DIGEST)
const active = '/run/bcm-compute-test/active'
const ports = {}
if (trial) {
  assert.ok(process.platform === 'linux' && host === local && !peer && !env.COMPUTE_CONTROL_PORT && !env.COMPUTE_FRPS_PORT)
  ports.control = 18083
  ports.frps = 18084
}
if (env.COMPUTE_CONTROL_PORT !== undefined || env.COMPUTE_FRPS_PORT !== undefined) {
  for (const key of ['control', 'frps']) {
    const port = Number(env['COMPUTE_' + key.toUpperCase() + '_PORT'])
    assert.ok(Number.isInteger(port) && port >= 1024 && port <= 65535, 'Invalid TEST control/frps port pair')
    ports[key] = port
  }
  assert.notEqual(ports.control, ports.frps)
}
for (const key of ['control', 'frps', 'remote', 'nats', 'api', 'admin', 'rpc', 'plugin']) {
  while (!ports[key]) {
    const server = createServer()
    server.listen(0, local)
    await once(server, 'listening')
    const port = server.address().port
    await new Promise(resolve => server.close(resolve))
    if (!Object.values(ports).includes(port)) ports[key] = port
  }
}

const bin = {}
for (const key of ['FRPS', 'NATS', 'OPENSSL']) {
  const path = env['COMPUTE_' + key]
  assert.ok(path && isAbsolute(path) && (await stat(path)).isFile(), 'Invalid COMPUTE_' + key)
  bin[key] = path
}
const processEnv = process.platform === 'win32'
  ? { SystemRoot: env.SystemRoot, TEMP: tmpdir(), TMP: tmpdir(), PATH: env.PATH }
  : { PATH: '/usr/bin:/bin', TMPDIR: tmpdir() }
const report = (status, name, details) => console.log(JSON.stringify({ status, check: status + ' ' + name, ...details }))
const provision = (path, data) => writeFile(path, data, { mode: 0o600, flag: 'wx' })
const stop = new AbortController()
const interrupt = () => stop.abort()
process.on('SIGINT', interrupt)
process.on('SIGTERM', interrupt)
const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(480_000)])
const deadline = () => AbortSignal.any([signal, AbortSignal.timeout(8000)])
let lab, stopFrps, stopNats, dir, cookie, csrf

async function until(label, test, timeout = 30_000) {
  const start = performance.now()
  while (performance.now() - start < timeout) {
    signal.throwIfAborted()
    if (await test()) return
    await delay(200, undefined, { signal })
  }
  throw Error('Timeout ' + label)
}

async function admin(path, data) {
  const response = await fetch('http://' + local + ':' + ports.api + path, {
    method: data ? 'POST' : 'GET', body: data && JSON.stringify(data), signal: deadline(), redirect: 'error',
    headers: { Origin: lab.origin, 'Content-Type': 'application/json', ...(cookie && { Cookie: cookie, 'x-csrf-token': csrf }) },
  })
  assert.ok(response.ok, 'Admin ' + path + ' HTTP ' + response.status)
  if (path === '/auth/login') cookie = response.headers.get('set-cookie').split(';')[0]
  return response.json()
}

async function rpc(path, expected, options = {}) {
  const response = await fetch('http://' + local + ':' + ports.rpc + path, {
    ...options, headers: { ...options.headers, Authorization: 'Bearer ' + lab.token }, signal: deadline(), redirect: 'error',
  })
  assert.equal(response.status, expected, path + ' HTTP ' + response.status)
  return response
}

async function samples(id) {
  assert.equal((await (await rpc('/v1/probe', 200)).json()).nodeId, id)
  // Fixed 640 x 480, 1-bit grayscale checkerboard. No image tool on the controller.
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAoAAAAHgAQAAAAAdquFJAAAAoklEQVR42u3QMQEAAAzCMPyb3izAnwrI0VxZ2oBAIBAIBAKBQCAQCAQC' +
    'gUAgEAgEAoFAIBAIBAKBQCAQCAQCgUAgEAgEAoFAIBAIBAKBQCAQCAQCgUAgEAgEAoFA4JzXQCAQCAQCgUAgEAgEAoFAIBAIBAKBQCAQ' +
    'CAQCgUAgEAgEAoFAIBAIBAKBQCAQCAQCgUAgEAgEAoFAIBAIBAKBQOAMPsNTuVe+kebrAAAAAElFTkSuQmCC', 'base64')
  const sync = await rpc('/v1/services/image.thumbnail.v1/invoke', 200, {
    method: 'POST', body: png, headers: { 'Content-Type': 'image/png' },
  })
  assert.match(sync.headers.get('content-type') ?? '', /^image\/png\b/)
  const thumbnail = Buffer.from(await sync.arrayBuffer())
  assert.ok(thumbnail.subarray(0, 8).equals(png.subarray(0, 8)))
  assert.equal(thumbnail.readUInt32BE(16), 160)
  assert.equal(thumbnail.readUInt32BE(20), 120)
  report('PASS', 'sync', { bytes: thumbnail.length, width: 160, height: 120 })

  const start = performance.now()
  const stream = await rpc('/v1/services/sample.frames.v1/stream', 200, { method: 'POST' })
  report('PASS', 'stream', { firstFrameMs: Math.round(await frames(stream, start)), frames: 10 })
  const submitted = await rpc('/v1/jobs', 202, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
    body: JSON.stringify({ serviceId: 'video.transcode.v1', profile: 'h264-cpu' }),
  })
  const { jobId } = await submitted.json()
  assert.match(jobId, /^[a-f0-9-]{36}$/)
  await until('transcode', async () => {
    const job = await (await rpc('/v1/jobs/' + jobId, 200)).json()
    assert.equal(job.jobId, jobId)
    if (job.state === 'queued' || job.state === 'running') return false
    assert.equal(job.state, 'succeeded')
    assert.equal(job.attempt, 1)
    assert.ok(Number.isSafeInteger(job.result.bytes) && job.result.bytes > 0)
    assert.match(job.result.sha256, /^[a-f0-9]{64}$/)
    assert.ok((await lab.execution(jobId)).owner?.startsWith(id + '/'))
    report('PASS', 'async', { jobId, attempt: job.attempt, bytes: job.result.bytes, sha256: job.result.sha256 })
    return true
  })
}

async function checkProtoIngress() {
  // Caddy must route a credential-free request to the rejection handler.
  const host = 'bcm-api.proto.3cgroup.cn'
  const status = await new Promise((resolve, reject) => {
    const probe = request({
      hostname: local, servername: host, method: 'POST', path: '/compute-node/v1/trial',
      headers: { Host: host, 'Content-Type': 'application/json' }, agent: false, signal: deadline(),
    }, response => {
      response.resume()
      resolve(response.statusCode)
    })
    probe.on('error', reject)
    probe.end('{}')
  })
  assert.equal(status, 403, 'Proto edge must reject an unauthenticated trial request')
  report('PASS', 'ingress', { statusCode: status })
}

async function pairAndRun() {
  csrf = (await admin('/auth/login', { username: 'smoke-admin', password: lab.password })).csrfToken
  const { node, code } = await admin('/compute/nodes', { name: 'Windows' })
  const current = async () => (await admin('/compute')).nodes.find(row => row.id === node.id)
  const action = async name => admin('/compute/nodes/' + node.id + '/action', {
    action: name, revision: (await current()).revision,
  })
  const control = 'https://' + host + ':' + ports.control
  const ca = await readFile(join(dir, 'ca.pem'), 'utf8')
  if (trial) {
    trial.publish(ca, code)
    await provision(active, '')
    // The file matcher may open the file as the Caddy user. Override the
    // unit's 0077 umask for this empty marker only, never the handoff files.
    await chmod(active, 0o644)
    await checkProtoIngress()
  } else {
    await provision(join(handoff, 'join.json'), JSON.stringify({ control, ca, code }))
  }
  report('WAIT', 'Windows approval', { transport: trial ? 'proto-wss' : peer ? 'private' : 'loopback', controlPort: ports.control, frpsPort: ports.frps })
  await until('registration', async () => (await current()).state === 'approval', 240_000)
  await rm(join(handoff, 'join.json'), { force: true })
  const fingerprint = (await current()).fingerprint
  assert.ok(fingerprint)
  await until('fingerprint', async () => {
    if (trial) return trial.confirm(fingerprint)
    try {
      const signedOff = (await readFile(join(handoff, 'windows.sha256'), 'utf8')).trim()
      assert.ok(signedOff === fingerprint, 'Windows fingerprint mismatch')
      return true
    } catch (error) { if (error.code !== 'ENOENT') throw error }
  }, 180_000)
  await action('approve')
  report('PASS', 'fingerprint')
  await until('ready', async () => (await current()).ready)
  report('PASS', 'ready', { node: node.id })
  await samples(node.id)
  const revoked = await action('revoke')
  assert.ok(revoked.state === 'revoked' && !revoked.ready)
  await rpc('/v1/queue', 503)
  const denied = await rpc('/v1/services/sample.frames.v1/stream', 502, { method: 'POST' })
  await denied.body?.cancel()
  report('PASS', 'revoked')
}

await mkdir(handoff, { mode: 0o700 })
try {
  dir = await mkdtemp(join(tmpdir(), 'bcm-private-'))
  const token = randomBytes(32).toString('hex')
  const natsToken = randomBytes(32).toString('hex')
  const tls = await certificates(dir, bin.OPENSSL, processEnv)
  await provision(join(dir, 'nats.conf'), 'listen: "127.0.0.1:' + ports.nats + '"\nauthorization { token: $NATS_TOKEN }\n' +
    (trial ? 'jetstream { max_memory_store: 32MB, max_file_store: 128MB }\n' : ''))
  stopNats = await launch('nats', bin.NATS, ['-c', 'nats.conf', '-js', '-sd', 'jetstream'], ports.nats, dir,
    { ...processEnv, NATS_TOKEN: JSON.stringify(natsToken) })
  lab = await managedLab(dir, ports, {
    token, natsToken, tls, trial,
    ...(peer && { lan: { host, peer, password: 'trial-' + randomUUID(), sessionKey: randomBytes(32), resume: false } }),
  })
  await provision(join(dir, 'frps.toml'), [
    'bindAddr = "' + host + '"', 'bindPort = ' + ports.frps, 'proxyBindAddr = "127.0.0.1"',
    'allowPorts = [{ start = ' + ports.remote + ', end = ' + ports.remote + ' }]',
    'auth.method = "token"', 'auth.token = "{{ .Envs.FRP_TOKEN }}"',
    'transport.maxPoolCount = 1',
    // Caddy terminates the outer WSS session. Node RPC still requires mTLS.
    'transport.tls.force = ' + !trial,
    'transport.tls.certFile = "bcm.pem"', 'transport.tls.keyFile = "bcm.key"',
    '[[httpPlugins]]', 'name = "compute-authorization"', 'addr = "127.0.0.1:' + ports.plugin + '"',
    'path = "/internal/frp/verify"', 'ops = ["Login", "NewProxy"]', '',
  ].join('\n'))
  stopFrps = await launch('frps', bin.FRPS, ['-c', 'frps.toml'], ports.frps, dir, { ...processEnv, FRP_TOKEN: token }, host)
  let passed = false
  try {
    await pairAndRun()
    passed = true
  } finally {
    if (trial) {
      trial.finish(passed)
      for (let i = 0; i < 40 && !trial.observed() && !signal.aborted; i++) await delay(250)
      await delay(500)
      await rm(active, { force: true })
    }
  }
} finally {
  // Keep JetStream available until the consumer has released the database.
  const failures = []
  for (const close of [lab?.close, stopFrps, stopNats]) {
    try { await close?.() } catch (error) { failures.push(error) }
  }
  try {
    for (const file of ['join.json', 'windows.sha256']) await rm(join(handoff, file), { force: true })
    await rmdir(handoff)
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 9, retryDelay: 250 })
  }
  if (failures.length) throw new AggregateError(failures, 'Controller cleanup failed')
  report('PASS', 'cleanup')
}
