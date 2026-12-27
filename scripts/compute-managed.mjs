// Dedicated Windows acceptance only. Run at repo root after building API and clients.
import assert from 'node:assert/strict'
import { request } from 'node:https'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { execFile, spawn } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { createServer, createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { managedLab } from '../apps/api/dist/compute/managed-lab.js'
import { computeBrowser } from './compute-browser.mjs'
import { trialTools } from './compute-trial.mjs'

const host = '127.0.0.1'
const artifacts = process.env.COMPUTE_EVIDENCE
assert.ok(process.platform === 'win32' && process.env.NODE_ENV === 'test' && artifacts && isAbsolute(artifacts))

async function allocate() {
  const sockets = []
  const ports = {}
  try {
    for (const name of ['control', 'frps', 'nats', 'plugin', 'local', 'rpc', 'admin', 'api', 'remote']) {
      const socket = createServer()
      sockets.push(socket)
      socket.listen(0, host)
      await once(socket, 'listening')
      ports[name] = socket.address().port
    }
    return ports
  } finally { await Promise.all(sockets.map(s => new Promise(resolve => s.close(resolve)))) }
}

function listening(port) {
  return new Promise(resolve => {
    const socket = createConnection({ port, host })
    const finish = ok => { socket.destroy(); resolve(ok) }
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
    socket.setTimeout(500, () => finish(false))
  })
}

async function wait(label, check, timeout = 25_000) {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    if (await check()) {
      console.log('PASS', label, Date.now() - start, 'ms')
      return
    }
    await delay(200)
  }
  throw Error('Timeout: ' + label)
}

function post(ca, port, op, data, token) {
  return new Promise((resolve, reject) => {
    const headers = { 'Content-Type': 'application/json' }
    if (token) headers.Authorization = 'Bearer ' + token
    const req = request({ ca, host, port, path: '/compute-node/v1/' + op, agent: false, method: 'POST',
      headers, signal: AbortSignal.timeout(3000) }, res => { res.resume(); resolve(res.statusCode) })
    req.on('error', reject)
    req.end(JSON.stringify(data))
  })
}

async function verifyTLS(port, leaf, tls, ca, credential) {
  function direct(options) {
    return new Promise((resolve, reject) => {
      const req = request({ host, port, path: '/internal/v1/probe', agent: false,
        ...options, headers: { Authorization: 'Bearer ' + credential }, signal: AbortSignal.timeout(3000) },
        res => { res.resume(); resolve(res.statusCode) })
      req.once('error', reject)
      req.end()
    })
  }
  await assert.rejects(direct({ ca: leaf }), error => /TLS|SSL|ECONNRESET/.test(error.code))
  await assert.rejects(direct({ ...tls, ca }), error => /SELF_SIGNED|UNABLE_TO_VERIFY/.test(error.code))
  assert.equal(await direct({ ...tls, ca: leaf }), 401)
  console.log('PASS missing client cert, wrong leaf and control token rejected')
}

async function revokeDuringStream(port, token, ui) {
  let stream
  const signal = AbortSignal.timeout(6000)
  await ui.revoke(async () => {
    const response = await fetch('http://' + host + ':' + port + '/v1/services/sample.frames.v1/stream', {
      method: 'POST', headers: { Authorization: 'Bearer ' + token }, signal,
    })
    assert.equal(response.status, 200)
    stream = response.body.pipeThrough(new TextDecoderStream()).getReader()
    const first = await stream.read()
    assert.ok(first.value?.includes('"start"'))
  })
  let received = ''
  try {
    for (;;) {
      const part = await stream.read()
      if (part.done) break
      received += part.value
    }
  } catch (error) {
    if (signal.aborted || error.name !== 'TypeError') throw error
  }
  assert.ok(!received.includes('"end"'))
  console.log('PASS revocation interrupted an active stream')
}

const ports = await allocate()
const dir = await mkdtemp(join(tmpdir(), 'bcm-managed-'))
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
  /^(SystemRoot|WINDIR|COMSPEC|TEMP|TMP|Path|PATHEXT|USERPROFILE|LOCALAPPDATA|APPDATA|ProgramData|SystemDrive)$/i.test(name)))
let tools, lab, ui, admin

async function probe(mode) {
  const work = mode === 'all' ? await readFile(join(tools.root, 'state', 'current-work.txt'), 'utf8') : ''
  const { stdout } = await promisify(execFile)(process.execPath, ['scripts/compute-probe.mjs', mode], {
    windowsHide: true, timeout: 120_000, env: { ...env, COMPUTE_API_TOKEN: lab.token,
      COMPUTE_LISTEN: host + ':' + ports.rpc, COMPUTE_FFMPEG: process.env.COMPUTE_FFMPEG, COMPUTE_WORK: work },
  })
  process.stdout.write(stdout)
  return stdout.trim().split(/\r?\n/).map(line => JSON.parse(line)).find(row => row.check === 'async')
}

try {
  tools = await trialTools(dir, ports)
  const ca = await readFile(tools.ca)
  lab = await managedLab(dir, ports, tools)
  admin = spawn(process.execPath, ['node_modules/vite/bin/vite.js'], {
    cwd: 'apps/admin', windowsHide: true, stdio: 'ignore',
    env: { ...env, ADMIN_PORT: String(ports.admin), ADMIN_API_TARGET: 'http://' + host + ':' + ports.api },
  })
  await wait('BCM Admin', () => listening(ports.admin))
  ui = await computeBrowser(lab.origin, lab.password, artifacts)
  console.log('PASS operator denied, admin registered')
  await tools.service('Start', ui.code)
  console.log('PASS SCM running')
  await wait('pending approval', async () => (await lab.inspect()).state === 'approval')
  assert.ok(!await listening(ports.remote))
  const { id: nodeId, certificate, credential } = await lab.inspect()
  const control = (op, body, secret) => post(ca, ports.control, op, body, secret)
  const claimSecret = randomBytes(32).toString('hex')
  assert.equal(await control('enroll', { certificate, code: ui.code, environment: 'TEST', claimSecret }), 403)
  assert.equal(await control('claim', { nodeId, claimSecret }), 403)
  assert.equal(await control('sync', { nodeId }, credential), 403)
  const fingerprint = await readFile(join(tools.root, 'state', 'fingerprint256.txt'), 'utf8')
  await ui.approve(fingerprint)
  console.log('PASS matched fingerprint and approved')
  const ready = () => wait('mTLS mapped and ready', async () => (await lab.inspect()).ready)
  const unmapped = () => wait('mapping removed', async () => !await listening(ports.remote))
  await ready()
  await tools.service('ForgetCode')
  assert.ok(!(await readFile(join(tools.root, 'service.json'), 'utf8')).includes(ui.code))
  const identity = await readFile(join(tools.root, 'state', 'identity.dpapi'))
  assert.ok(!identity.includes(credential) && !identity.includes('PRIVATE KEY'))
  assert.equal(await control('sync', { nodeId }, claimSecret), 403)
  await verifyTLS(ports.remote, certificate, tools.tls, ca, credential)
  const completed = await probe('all')
  await ui.screenshots()
  console.log('PASS desktop, mobile, services and jobs')
  await tools.stopFrps()
  await unmapped()
  await probe('offline')
  await tools.startFrps()
  await ready()
  await probe('restored')
  console.log('PASS frps outage and fresh grant')
  await ui.pause()
  assert.equal(await control('grant', { nodeId }, credential), 409)
  await unmapped()
  await probe('offline')
  await ui.resume()
  await ready()
  await tools.service('Pause')
  await unmapped()
  await probe('offline')
  await tools.service('Continue')
  await ready()
  await probe('restored')
  assert.equal((await lab.inspect()).generation, 3)
  console.log('PASS dashboard and service pause/resume, DPAPI identity reused')
  const workFile = join(tools.root, 'state', 'current-work.txt')
  const previousWork = await readFile(workFile, 'utf8')
  await tools.service('Restart')
  await wait('new SCM process', async () => await readFile(workFile, 'utf8') !== previousWork)
  await ready()
  await probe('restored')
  assert.ok((await lab.inspect()).credential === credential)
  console.log('PASS Windows service restart without a pairing code')
  const worker = lab.worker()
  const expected = { state: 'succeeded', bytes: completed.bytes, sha256: completed.sha256 }
  assert.deepEqual(await worker.attempt(completed.jobId, 1, 'get'), expected)
  assert.deepEqual(await worker.attempt(completed.jobId, 1, 'submit', 24000), expected)
  assert.ok(!(await readdir(await readFile(workFile, 'utf8'))).some(file => file.startsWith(completed.jobId)))
  console.log('PASS bbolt same attempt after SCM restart, no new output')
  if (process.env.COMPUTE_MAINTENANCE === '1') {
    const { maintenance } = await import('./compute-maintenance.mjs')
    await maintenance({ tools, lab, dir, env, ui, ports, nodeId, ready, unmapped, wait, probe, completed })
  }
  await revokeDuringStream(ports.rpc, lab.token, ui)
  assert.equal(await control('sync', { nodeId }, credential), 403)
  assert.equal(await control('grant', { nodeId }, credential), 403)
  await unmapped()
  await probe('offline')
  console.log('PASS revoked and old credential denied')
} catch (error) {
  console.error('Trial stopped:', error.name, error.message.split('\n')[0].slice(0, 120))
  throw error
} finally {
  const results = await Promise.allSettled([ui?.close(), lab?.close()])
  if (admin && admin.exitCode === null) admin.kill()
  await tools?.close()
  await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 })
  for (const result of results) if (result.status === 'rejected') throw result.reason
  console.log('PASS trial cleanup')
}
