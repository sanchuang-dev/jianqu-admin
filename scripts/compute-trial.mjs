// Windows TEST only. The caller owns the enclosing directory and BCM servers.
import { execFile, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { isAbsolute, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'

const execute = promisify(execFile)
const host = '127.0.0.1'
const frpcDigest = '2963409D1B4CDC60B00B36993FAE695B2DE2C5BEBEAFEC6FDAFC7B2C57094583'
const actions = new Set(['Start', 'Stop', 'Cleanup', 'ForgetCode', 'Pause', 'Continue', 'Restart'])
const variables = /^(SystemRoot|WINDIR|COMSPEC|TEMP|TMP|Path|PATHEXT|USERPROFILE|LOCALAPPDATA|APPDATA|ProgramData|SystemDrive|PSModulePath)$/i
const write = (file, text) => writeFile(file, text, { mode: 0o600, flag: 'wx' })

export async function certificates(cwd, openssl, env) {
  const config = join(cwd, 'trial.cnf')
  await write(config, [
    '[req]', 'prompt = no', 'distinguished_name = dn', '[dn]', 'CN = BCM TEST',
    '[authority]', 'basicConstraints = critical,CA:TRUE,pathlen:0', 'keyUsage = critical,keyCertSign,cRLSign',
    'subjectKeyIdentifier = hash',
    '[leaf]', 'basicConstraints = critical,CA:FALSE', 'subjectAltName = IP:127.0.0.1',
    'keyUsage = critical,digitalSignature,keyEncipherment', 'extendedKeyUsage = clientAuth,serverAuth',
    'authorityKeyIdentifier = keyid', 'subjectKeyIdentifier = hash', '',
  ].join('\n'))
  const run = args => execute(openssl, args, { cwd, env: { ...env, OPENSSL_CONF: config }, windowsHide: true, timeout: 15_000 })
  const request = ['req', '-new', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-config', config]
  await run([...request, '-x509', '-days', '1', '-subj', '/CN=BCM TEST CA', '-extensions', 'authority',
    '-keyout', 'ca.key', '-out', 'ca.pem'])
  await run([...request, '-subj', '/CN=BCM TEST loopback', '-keyout', 'bcm.key', '-out', 'bcm.csr'])
  await run(['x509', '-req', '-in', 'bcm.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-days', '1', '-sha256',
    '-set_serial', '0x' + randomBytes(16).toString('hex'), '-extfile', config, '-extensions', 'leaf', '-out', 'bcm.pem'])
  await rm(join(cwd, 'ca.key'))
  const cert = await readFile(join(cwd, 'bcm.pem'), 'utf8')
  const key = await readFile(join(cwd, 'bcm.key'), 'utf8')
  return { cert, key }
}

function listening(port, address) {
  return new Promise(resolve => {
    const socket = createConnection({ host: address, port })
    const finish = ok => { socket.destroy(); resolve(ok) }
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
    socket.setTimeout(400, () => finish(false))
  })
}

export async function launch(name, bin, args, port, cwd, env, address = host) {
  if (await listening(port, address)) throw Error(name + ' trial port already in use')
  const child = spawn(bin, args, { cwd, env, windowsHide: true, stdio: 'ignore' })
  let closed = false
  let failure
  child.once('error', err => { failure = err.code })
  const done = new Promise(resolve => child.once('close', () => { closed = true; resolve() }))
  const stop = async () => {
    if (closed) return
    child.kill()
    await Promise.race([done, delay(3000, null, { ref: false })])
    if (!closed) {
      child.kill('SIGKILL')
      await done
    }
  }
  try {
    for (const end = Date.now() + 15_000; Date.now() < end; await delay(100)) {
      if (closed || failure) throw Error(name + ' startup failed (' + (failure ?? child.exitCode) + ')')
      if (await listening(port, address) && !closed) return stop
    }
    throw Error(name + ' startup timed out')
  } catch (error) {
    await stop()
    throw error
  }
}

export async function trialTools(directory, ports) {
  if (process.platform !== 'win32' || !isAbsolute(directory)) throw Error('Expected a Windows TEST directory')
  const names = ['nats', 'frps', 'remote', 'plugin', 'control', 'local', 'api', 'admin', 'rpc']
  const used = names.map(name => ports[name])
  if (new Set(used).size !== used.length || used.some(n => !Number.isInteger(n) || n < 1 || n > 65535)) {
    throw Error('Expected distinct TEST ports')
  }
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => variables.test(name)))
  const bin = {}
  for (const key of ['SERVICE_EXE', 'FRPS', 'FRPC', 'FFMPEG', 'NATS', 'OPENSSL', 'TRIAL_SCRIPT']) {
    const path = process.env['COMPUTE_' + key]
    if (!path || !isAbsolute(path) || !(await stat(path)).isFile()) throw Error('Invalid COMPUTE_' + key)
    bin[key] = path
  }
  const powershell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const id = randomBytes(12).toString('hex')
  const root = join(process.env.ProgramData, 'BCM-Compute-Test-' + id)
  const token = randomBytes(32).toString('hex')
  const natsToken = randomBytes(32).toString('hex')
  const cwd = await mkdtemp(join(directory, 'trial-'))
  const ca = join(cwd, 'ca.pem')
  let stopServer, stopNats, cleanupNeeded = false

  async function service(action, code) {
    if (!actions.has(action)) throw Error('Invalid TEST service action')
    const vars = { ...env }
    if (action === 'Start') {
      if (typeof code !== 'string' || !code) throw Error('Pairing code required')
      Object.assign(vars, {
        COMPUTE_SERVICE_EXE: bin.SERVICE_EXE, COMPUTE_FFMPEG: bin.FFMPEG,
        COMPUTE_FRPC: bin.FRPC, COMPUTE_FRPC_SHA256: frpcDigest, COMPUTE_CA: ca,
        COMPUTE_LISTEN: host + ':' + ports.local, COMPUTE_CONTROL: 'https://' + host + ':' + ports.control,
        COMPUTE_CODE: code,
      })
      cleanupNeeded = true
    }
    try {
      await execute(powershell, ['-NoLogo', '-NonInteractive', '-NoProfile', '-ExecutionPolicy', 'RemoteSigned', '-File', bin.TRIAL_SCRIPT,
        '-Action', action, '-Id', id], { cwd, env: vars, windowsHide: true, timeout: 90_000 })
    } catch (error) {
      // Do not forward PowerShell's command context or captured stream contents.
      throw Error('TEST service ' + action + ' failed (' + (error.code ?? error.signal) + ')')
    }
    if (action === 'Cleanup') cleanupNeeded = false
  }

  async function startFrps() {
    if (stopServer) throw Error('Trial frps already running')
    stopServer = await launch('frps', bin.FRPS, ['-c', 'frps.toml'], ports.frps, cwd, { ...env, FRP_TOKEN: token })
  }
  async function stopFrps() {
    await stopServer?.()
    stopServer = undefined
  }
  async function close() {
    const errors = []
    if (cleanupNeeded) {
      try { await service('Cleanup') } catch (error) { errors.push(error) }
    }
    for (const stop of [stopFrps, stopNats]) {
      try { await stop?.() } catch (error) { errors.push(error) }
    }
    try { await rm(cwd, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 }) }
    catch (error) { errors.push(error) }
    if (errors.length) throw new AggregateError(errors, 'TEST cleanup failed')
  }

  try {
    const tls = await certificates(cwd, bin.OPENSSL, env)
    await write(join(cwd, 'frps.toml'), [
      'bindAddr = "127.0.0.1"', 'bindPort = ' + ports.frps, 'proxyBindAddr = "127.0.0.1"',
      'allowPorts = [{ start = ' + ports.remote + ', end = ' + ports.remote + ' }]',
      'auth.method = "token"', 'auth.token = "{{ .Envs.FRP_TOKEN }}"',
      'transport.maxPoolCount = 1', 'transport.tls.force = true', 'transport.tls.certFile = "bcm.pem"', 'transport.tls.keyFile = "bcm.key"',
      '[[httpPlugins]]', 'name = "compute-authorization"', 'addr = "' + host + ':' + ports.plugin + '"',
      'path = "/internal/frp/verify"', 'ops = ["Login", "NewProxy"]', '',
    ].join('\n'))
    await write(join(cwd, 'nats.conf'), 'listen: "' + host + ':' + ports.nats + '"\nauthorization { token: $NATS_TOKEN }\n')
    // NATS reparses environment values as configuration literals. Preserve the string type.
    stopNats = await launch('nats-server', bin.NATS, ['-c', 'nats.conf', '-js', '-sd', 'jetstream'],
      ports.nats, cwd, { ...env, NATS_TOKEN: JSON.stringify(natsToken) })
    await startFrps()
    return { tls, ca, service, root, startFrps, stopFrps, close, token, natsToken }
  } catch (error) {
    try { await close() } catch (cleanup) { throw new AggregateError([error, cleanup], 'TEST startup and cleanup failed') }
    throw error
  }
}
