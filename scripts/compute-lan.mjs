// Two-machine TEST only. Keep the handoff directory private and ephemeral.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { managedLab } from '../apps/api/dist/compute/managed-lab.js'
import { certificates, launch } from './compute-trial.mjs'
import { mixed } from './compute-mixed.mjs'

const env = process.env
assert.ok(env.NODE_ENV === 'test' && process.platform === 'darwin' && process.arch === 'arm64')
const host = env.COMPUTE_LAN_HOST
const peer = env.COMPUTE_LAN_WINDOWS
const handoff = env.COMPUTE_HANDOFF
const executable = id => {
  const path = env['COMPUTE_' + id]
  assert.ok(path && isAbsolute(path), 'Absolute path required for ' + id)
  return path
}
const local = '127.0.0.1'
const random = () => randomBytes(32).toString('hex')
const processEnv = { PATH: '/usr/bin:/bin', TMPDIR: tmpdir() }
const provision = async (path, data) => writeFile(path, data, { flag: 'wx', mode: 0o600 })
assert.ok(handoff && isAbsolute(handoff) && host && peer)
await mkdir(handoff, { mode: 0o700 })
const dir = await mkdtemp(join(tmpdir(), 'bcm-two-'))
const ca = join(dir, 'ca.pem')
const ports = {}
for (const name of ['control', 'plugin', 'frps', 'nats', 'admin', 'api', 'rpc', 'remote', 'second', 'agent']) {
  do {
    const s = createServer()
    s.listen(0, local)
    await once(s, 'listening')
    const port = s.address().port
    await new Promise(resolve => s.close(resolve))
    if (!Object.values(ports).includes(port)) ports[name] = port
  } while (!ports[name])
}
const address = local + ':' + ports.rpc
const options = {
  token: random(), natsToken: random(),
  lan: { host, peer, secondPort: ports.second, password: 'trial-' + randomUUID(), sessionKey: randomBytes(32), resume: false },
}
let lab, stopNats, stopFrps, child, cookie, csrf
async function until(label, test, timeout = 30_000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    if (await test()) { console.log('PASS', label, Date.now() - started, 'ms'); return }
    await delay(200)
  }
  throw Error('Timeout ' + label)
}

async function admin(path, data) {
  const response = await fetch('http://' + local + ':' + ports.api + path, {
    headers: { Origin: lab.origin, 'Content-Type': 'application/json', ...(cookie && { Cookie: cookie, 'x-csrf-token': csrf }) },
    method: data ? 'POST' : 'GET', body: data ? JSON.stringify(data) : undefined, signal: AbortSignal.timeout(5000),
  })
  assert.ok(response.ok, 'Admin ' + path + ' ' + response.status)
  if (path === '/auth/login') cookie = response.headers.get('set-cookie').split(';')[0]
  return response.json()
}
async function connect() {
  lab = await managedLab(dir, ports, options)
  csrf = (await admin('/auth/login', { username: 'smoke-admin', password: options.lan.password })).csrfToken
}
const overview = () => admin('/compute')
async function action(node, command) {
  const current = (await overview()).nodes.find(row => row.id === node.id)
  return admin('/compute/nodes/' + node.id + '/action', { revision: current.revision, action: command })
}
async function approve(node, path) {
  await until(node.name + ' identity submitted', async () =>
    (await overview()).nodes.find(n => n.id === node.id)?.state === 'approval', 240_000)
  const fp = (await overview()).nodes.find(n => n.id === node.id).fingerprint
  await until(node.name + ' verified fingerprint', async () => {
    try { return (await readFile(path, 'utf8')).trim() === fp }
    catch (e) { if (e.code !== 'ENOENT') throw e }
  }, 180_000)
  await action(node, 'approve')
}
const both = () => until('two ready workers', async () => (await overview()).nodes.filter(n => n.ready).length === 2)
const rpc = (path, method = 'GET', data) => fetch('http://' + address + path, {
  method, headers: { Authorization: 'Bearer ' + lab.token,
    ...(data && { 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }) },
  body: data && JSON.stringify(data), signal: AbortSignal.timeout(5000),
})
const startFrps = () => launch('frps', executable('FRPS'), ['-c', 'frps.toml'], ports.frps, dir,
  { ...processEnv, FRP_TOKEN: options.token }, host)

async function interrupted() {
  const response = await rpc('/v1/services/sample.frames.v1/stream', 'POST')
  assert.equal(response.status, 200)
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  assert.ok((await reader.read()).value.includes('"start"'))
  const offset = lab.snapshot().length
  await stopFrps()
  let rest = ''
  try {
    for (;;) {
      const part = await reader.read()
      if (part.done) break
      rest += part.value
    }
  } catch (e) { if (e.name !== 'TypeError') throw e }
  assert.ok(!rest.includes('"end"'))
  assert.ok(!lab.snapshot().slice(offset).some(row => row.event === 'reserve' && row.mode === 'stream'))
  console.log('PASS broken stream never migrated')
  await until('both mappings down', async () => (await overview()).nodes.every(n => !n.ready))
  stopFrps = await startFrps()
  await both()
}

async function restartDuringJob(win) {
  const response = await rpc('/v1/jobs', 'POST', { serviceId: 'video.transcode.v1', profile: 'h264-cpu' })
  assert.equal(response.status, 202)
  const { jobId } = await response.json()
  const started = Date.now()
  for (;;) {
    const current = await lab.execution(jobId)
    if (current.state === 'running') {
      assert.ok(current.owner.startsWith(win.id + '/'))
      break
    }
    assert.equal(current.state, 'queued')
    assert.ok(Date.now() - started < 10_000)
    await delay(10)
  }
  await delay(80)
  assert.equal((await lab.execution(jobId)).state, 'running')
  await lab.close()
  lab = undefined
  options.lan.resume = true
  await connect()
  await until('Windows reauthenticated', async () => (await overview()).nodes.some(n => n.id === win.id && n.ready))
  await until('BCM recovered original attempt', async () => {
    const record = await lab.execution(jobId)
    assert.equal(record.attempt, 1)
    return record.state === 'succeeded'
  }, 20_000)
}

try {
  options.tls = await certificates(dir, executable('OPENSSL'), processEnv)
  await provision(join(dir, 'nats.conf'), 'listen: "127.0.0.1:' + ports.nats + '"\nauthorization { token: $NATS_TOKEN }\n')
  await provision(join(dir, 'frps.toml'), [
    'bindAddr = "' + host + '"', 'bindPort = ' + ports.frps, 'proxyBindAddr = "127.0.0.1"',
    'allowPorts = [{ start = ' + ports.remote + ', end = ' + ports.remote + ' }, { start = ' + ports.second + ', end = ' + ports.second + ' }]',
    'auth.method = "token"', 'auth.token = "{{ .Envs.FRP_TOKEN }}"',
    'transport.maxPoolCount = 1', 'transport.tls.force = true',
    'transport.tls.certFile = "bcm.pem"', 'transport.tls.keyFile = "bcm.key"',
    '[[httpPlugins]]', 'name = "compute-authorization"', 'addr = "127.0.0.1:' + ports.plugin + '"',
    'path = "/internal/frp/verify"', 'ops = ["Login", "NewProxy"]', '',
  ].join('\n'))
  stopNats = await launch('nats', executable('NATS'), ['-c', 'nats.conf', '-js', '-sd', 'jetstream'],
    ports.nats, dir, { ...processEnv, NATS_TOKEN: JSON.stringify(options.natsToken) })
  await connect()
  stopFrps = await startFrps()
  const control = 'https://' + host + ':' + ports.control
  const mac = await admin('/compute/nodes', { name: 'Mac mini' })
  child = spawn(executable('AGENT'), [], {
    cwd: dir, stdio: 'ignore', env: {
      ...processEnv, COMPUTE_LISTEN: local + ':' + ports.agent, COMPUTE_ENV: 'TEST', COMPUTE_EPHEMERAL: '1',
      COMPUTE_CODE: mac.code, COMPUTE_CONTROL: control, COMPUTE_CA: ca, COMPUTE_TEST_PEER: host,
      COMPUTE_STATE: join(dir, 'state'), COMPUTE_WORK: join(dir, 'work'),
      COMPUTE_FFMPEG: executable('FFMPEG'), COMPUTE_FRPC: executable('FRPC'),
      COMPUTE_FRPC_SHA256: 'fb1e949d1a9450acc24a5b4f29843b1541c2ba56fa3c2b0507b05ef8c7fcdc55',
    },
  })
  child.on('exit', code => console.log('TEST Mac node exited', code))
  await approve(mac.node, join(dir, 'state', 'fingerprint256.txt'))
  await until('Mac ready', async () => (await overview()).nodes.some(n => n.id === mac.node.id && n.ready))
  const win = await admin('/compute/nodes', { name: 'Windows' })
  await provision(join(handoff, 'join.json'), JSON.stringify({ control, ca: await readFile(ca, 'utf8'), code: win.code }))
  console.log('WAIT Windows approval')
  await approve(win.node, join(handoff, 'windows.sha256'))
  await rm(join(handoff, 'join.json'), { force: true })
  await both()
  console.log('TEST roster', JSON.stringify({ mac: mac.node.id, windows: win.node.id }))
  await mixed({ address, token: lab.token, ffmpeg: executable('FFMPEG'), snapshot: lab.snapshot, overview })
  await interrupted()
  await action(mac.node, 'pause')
  await restartDuringJob(win.node)
  await action(mac.node, 'resume')
  await both()
  await action(win.node, 'revoke')
  await until('only Mac eligible', async () => {
    const active = (await overview()).nodes.filter(n => n.ready)
    return active.length === 1 && active[0].id === mac.node.id
  })
  const res = await rpc('/v1/services/sample.frames.v1/stream', 'POST')
  assert.equal(res.status, 200)
  assert.ok((await res.text()).includes('"end"'))
  await action(mac.node, 'revoke')
  console.log('PASS remaining worker completed a new stream')
} finally {
  await rm(join(handoff, 'join.json'), { force: true })
  if (child && child.exitCode === null) {
    child.kill('SIGTERM')
    await Promise.race([once(child, 'exit'), delay(3000, null, { ref: false })])
    if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL')
  }
  await lab?.close()
  await stopFrps?.()
  await stopNats?.()
  await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  await rm(handoff, { recursive: true, force: true })
  console.log('PASS isolated LAN environment removed')
}
