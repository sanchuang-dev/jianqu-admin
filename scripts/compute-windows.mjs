// CMP-08: run from the repository root after building apps/api and compute-node.
// COMPUTE_LAB contains the unpacked Windows tools. No installed service is modified.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { access, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { createConnection, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const lab = process.env.COMPUTE_LAB
const host = '127.0.0.1'
const release = '0.72.1'
const serverVersion = '2.15.4'
const api = resolve('apps/api/dist/compute/lab.js')
const probe = resolve('scripts/compute-probe.mjs')
const redelivery = resolve('apps/api/test/compute-redelivery.mjs')
const secrets = Array.from({ length: 4 }, () => randomBytes(32).toString('hex'))
const [frpToken, apiToken, nodeToken, natsToken] = secrets
const children = []
const reserved = new Map()
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
  /^(SystemRoot|WINDIR|COMSPEC|TEMP|TMP|Path|PATHEXT|USERPROFILE|LOCALAPPDATA|APPDATA|ProgramData|SystemDrive)$/i.test(name)))

function safe(value) {
  let text = String(value)
  for (const secret of secrets) text = text.replaceAll(secret, '[redacted]')
  return text.replace(/Bearer\s+\S+/ig, 'Bearer [redacted]')
}

async function binaries() {
  assert.ok(lab && isAbsolute(lab), 'COMPUTE_LAB must be an absolute path')
  const wanted = ['compute-node.exe', 'frps.exe', 'frpc.exe', 'nats-server.exe']
  const found = new Map()
  if (process.env.COMPUTE_FFMPEG) {
    assert.ok(isAbsolute(process.env.COMPUTE_FFMPEG), 'COMPUTE_FFMPEG must be absolute')
    found.set('ffmpeg.exe', process.env.COMPUTE_FFMPEG)
  } else wanted.push('ffmpeg.exe')
  async function walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) await walk(path)
      const name = entry.name.toLowerCase()
      if (entry.isFile() && wanted.includes(name)) {
        assert.ok(!found.has(name), 'Ambiguous binary: ' + name)
        found.set(name, path)
      }
    }
  }
  await walk(lab)
  for (const name of wanted) assert.ok(found.has(name), 'Missing ' + name)
  const bin = Object.fromEntries(found)
  for (const [name, expected] of [
    ['frpc.exe', release], ['frps.exe', release], ['nats-server.exe', serverVersion], ['ffmpeg.exe', null],
  ]) {
    const version = spawnSync(bin[name], [expected ? '-v' : '-version'], {
      env, encoding: 'utf8', timeout: 10_000, windowsHide: true,
    })
    if (version.error) throw version.error
    assert.equal(version.status, 0, name + ' version command failed')
    const line = (version.stdout + version.stderr).trim().split(/\r?\n/)[0]
    if (expected) assert.equal(line.match(/\b[v]?(\d+\.\d+\.\d+)\b/)?.[1], expected, name)
    console.log(name, line.slice(0, 120))
  }
  return bin
}

async function reserve() {
  const server = createServer(socket => socket.destroy())
  server.listen(0, host)
  await once(server, 'listening')
  const { port } = server.address()
  reserved.set(port, server)
  return port
}

async function releasePort(port) {
  await new Promise(resolve => reserved.get(port).close(resolve))
  reserved.delete(port)
}

function listening(port) {
  return new Promise(resolve => {
    const socket = createConnection({ host, port })
    const finish = value => { socket.destroy(); resolve(value) }
    socket.setTimeout(500, () => finish(false))
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
  })
}

let interrupted = false
function check() {
  if (interrupted) throw Error('Interrupted')
  const dead = children.find(p => !p.expected && p.closed)
  if (dead) throw Error(dead.label + ' stopped: ' + dead.status)
}

function launch(label, file, args, vars = {}, cwd = process.cwd()) {
  check()
  const child = spawn(file, args, { cwd, env: { ...env, ...vars }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  const run = { label, child, log: '', closed: false, expected: false }
  children.push(run)
  run.stdout = ''
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8')
    stream.on('data', chunk => {
      run.log = (run.log + chunk).slice(-12_000)
      if (stream === child.stdout) run.stdout = (run.stdout + chunk).slice(-65_536)
    })
  }
  child.on('error', error => { run.status = error.code })
  run.done = new Promise(resolve => child.once('close', (code, signal) => {
    run.status ??= code ?? signal
    run.closed = true
    resolve()
  }))
  console.log(label, 'pid', child.pid)
  return run
}

async function stop(run) {
  run.expected = true
  if (run.closed) return
  run.child.kill()
  await Promise.race([run.done, delay(2500, null, { ref: false })])
  if (!run.closed) {
    run.child.kill('SIGKILL')
    await run.done
  }
}

async function waitFor(label, condition) {
  for (const end = Date.now() + 25_000; Date.now() < end; await delay(120)) {
    check()
    if (await condition()) return
  }
  throw Error('Timeout waiting for ' + label)
}

function records(run) {
  const lines = run.stdout.split('\n')
  if (!run.closed) lines.pop()
  return lines.filter(line => line.trimStart().startsWith('{')).map(line => JSON.parse(line))
}

async function runTest(label, args, vars) {
  const run = launch(label, process.execPath, args, vars)
  run.expected = true
  for (const end = Date.now() + 140_000; !run.closed; await delay(120)) {
    check()
    if (Date.now() >= end) throw Error(label + ' timed out')
  }
  assert.equal(run.status, 0, label + ' failed')
  console.log(safe(run.log.trim()))
  check()
  return records(run)
}

async function main(dir) {
  await Promise.all([access(api), access(probe), access(redelivery)])
  const bin = await binaries()
  const work = join(dir, 'work')
  await mkdir(work)
  const node = await reserve(), control = await reserve(), mapped = await reserve()
  const nats = await reserve(), bcm = await reserve()
  console.log(JSON.stringify({ nodeVersion: process.version, host, node, control, mapped, nats, bcm }))
  const config = (file, body) => writeFile(join(dir, file), body, { flag: 'wx', mode: 0o600 })
  const auth = 'auth.method = "token"\nauth.token = "' + frpToken + '"\n'
  await config('frps.toml', auth + [
    'bindAddr = "' + host + '"', 'bindPort = ' + control, 'proxyBindAddr = "' + host + '"',
    'allowPorts = [{ start = ' + mapped + ', end = ' + mapped + ' }]', 'transport.tls.force = true',
  ].join('\n'))
  await config('frpc.toml', auth + [
    'serverAddr = "' + host + '"', 'serverPort = ' + control, 'transport.tls.enable = true',
    '[[proxies]]', 'name = "compute-lab"', 'type = "tcp"', 'localIP = "' + host + '"',
    'localPort = ' + node, 'remotePort = ' + mapped,
  ].join('\n'))
  await config('nats.conf', 'listen: "' + host + ':' + nats + '"\nauthorization { token: "' + natsToken + '" }\n')
  const shared = { COMPUTE_FFMPEG: bin['ffmpeg.exe'], COMPUTE_WORK: work }
  const caller = { COMPUTE_LISTEN: host + ':' + bcm, COMPUTE_API_TOKEN: apiToken }
  const startTunnel = () => launch('frpc', bin['frpc.exe'], ['-c', 'frpc.toml'], {}, dir)
  await releasePort(control)
  launch('frps', bin['frps.exe'], ['-c', 'frps.toml'], {}, dir)
  await waitFor('frps', () => listening(control))
  await releasePort(node)
  launch('compute-node', bin['compute-node.exe'], [], {
    ...shared, COMPUTE_LISTEN: host + ':' + node, COMPUTE_NODE_TOKEN: nodeToken,
  }, dir)
  await waitFor('compute-node', () => listening(node))
  await releasePort(mapped)
  const tunnel = startTunnel()
  await waitFor('frp mapping', () => listening(mapped))
  const queueEnv = { COMPUTE_NATS_TOKEN: natsToken, COMPUTE_NATS_PORT: String(nats) }
  const startApp = () => launch('BCM', process.execPath, [api], {
    ...caller, ...queueEnv, COMPUTE_DB: join(dir, 'isolated.db'),
    COMPUTE_NODE_TOKEN: nodeToken, COMPUTE_NODE_PORT: String(mapped),
  })
  const request = (path, options = {}) => fetch('http://' + caller.COMPUTE_LISTEN + path, {
    ...options, signal: AbortSignal.timeout(3000), redirect: 'error',
    headers: { ...options.headers, Authorization: 'Bearer ' + apiToken },
  })
  const ready = () => waitFor('authenticated BCM probe', async () => {
    try {
      const response = await request('/v1/probe')
      if (response.ok) return !!(await response.json()).nodeId
      await response.body?.cancel()
    } catch { /* listener or frp mapping still starting */ }
    return false
  })
  async function queueStatus() {
    const response = await request('/v1/queue')
    await response.body?.cancel()
    assert.ok([200, 503].includes(response.status), 'Unexpected queue response: ' + response.status)
    return response.status
  }
  const queueReady = () => waitFor('JetStream consumer', async () => await queueStatus() === 200)
  const runProbe = mode => runTest('probe-' + mode, [probe, mode], { ...shared, ...caller })

  // Verify fresh startup with an unavailable queue, not merely a disconnected consumer.
  await releasePort(bcm)
  await releasePort(nats)
  const app = startApp()
  await ready()
  assert.equal(await queueStatus(), 503)
  await runProbe('restored')
  const result = await request('/v1/jobs', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
    body: JSON.stringify({ serviceId: 'video.transcode.v1', profile: 'h264-cpu' }),
  })
  await result.body?.cancel()
  assert.equal(result.status, 503, 'Unavailable queue must reject new async jobs')
  console.log(JSON.stringify({ check: 'no-queue', sync: 200, jobs: result.status }))

  launch('nats-server', bin['nats-server.exe'], ['-c', 'nats.conf', '-js', '-sd', join(dir, 'jetstream')], {}, dir)
  await queueReady()
  const completed = (await runProbe('all')).find(record => record.check === 'async')
  assert.equal(completed?.attempt, 1)
  const { jobId, bytes, sha256 } = completed
  await waitFor('original ACK', () => records(app).some(line => line.jobId === jobId && line.ack === true))
  await stop(tunnel)
  await waitFor('closed frp mapping', async () => !(await listening(mapped)))
  await runProbe('offline')
  startTunnel()
  await ready()
  await runProbe('restored')
  await stop(app)
  console.log(safe(app.log.trim()).slice(-1500))

  // Keep the original DB, broker, durable consumer, ports and node alive across the BCM restart.
  await runTest('redelivery', [redelivery, jobId], queueEnv)
  const restart = startApp()
  await ready()
  await queueReady()
  const duplicate = line => line.event === 'compute.duplicate' && line.jobId === jobId
    && line.redelivered === true && line.ack === true
  await waitFor('redelivered duplicate ACK', () => records(restart).some(duplicate))
  const lookup = await request('/v1/jobs/' + jobId)
  assert.equal(lookup.status, 200)
  const current = await lookup.json()
  assert.equal(current.jobId, jobId)
  assert.equal(current.state, 'succeeded')
  assert.equal(current.attempt, 1)
  assert.equal(current.result?.sha256, sha256)
  assert.equal(current.result?.bytes, bytes)
  await stop(restart)
  const events = records(restart)
  assert.ok(!events.some(line => /claim/i.test(line.event) && line.jobId === jobId), 'Duplicate job claimed')
  console.log(safe(JSON.stringify(events.find(duplicate))))
  console.log(JSON.stringify({ check: 'restart', jobId, attempt: current.attempt, sha256, reclaimed: false }))
  check()
}

const dir = await mkdtemp(join(tmpdir(), 'bcm-cmp08-'))
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { interrupted = true })
try {
  await main(dir)
} catch (error) {
  console.error(safe(error.message))
  for (const run of children) if (run.log) console.error(run.label, safe(run.log).slice(-1600))
  process.exitCode = 1
} finally {
  for (const p of reserved.keys()) await releasePort(p)
  for (const run of children.reverse()) await stop(run)
  await rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 })
  console.log('CMP-08 isolated processes and temporary files removed')
}
