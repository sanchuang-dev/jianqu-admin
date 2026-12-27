// Opt-in Windows TEST exercise, strictly within the trial service's lifetime.
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { once } from 'node:events'
import { createReadStream } from 'node:fs'
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, isAbsolute, join } from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { frames } from './compute-mixed.mjs'

async function hash(file) {
  const h = createHash('sha256')
  for await (const data of createReadStream(file)) h.update(data)
  return h.digest('hex')
}

function setting(key) {
  const path = process.env['COMPUTE_' + key]
  assert.ok(path && isAbsolute(path), 'Missing absolute path for ' + key)
  return path
}

async function install(root, temp, env) {
  const cli = setting('PACK_EXE')
  const ffmpeg = setting('FFMPEG')
  const state = join(root, 'state')
  const packs = join(root, 'service-packs')
  const dir = join(temp, 'bundle')
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const command = async action => {
    const args = action === 'install' ? [action, state, dir] : [action, state]
    const { stdout } = await promisify(execFile)(cli, args,
      { env: { ...env, COMPUTE_ENV: 'TEST' }, windowsHide: true, timeout: 60_000 })
    return JSON.parse(stdout)
  }
  await mkdir(packs)
  await mkdir(dir)
  await writeFile(join(packs, 'publisher.pub'), publicKey.export({ type: 'spki', format: 'der' }).subarray(-32))
  await copyFile(ffmpeg, join(dir, 'ffmpeg.exe'))
  const model = join(dir, 'model.bin')
  await writeFile(model, 'BCM offline cache fixture')
  const manifest = { schema: 1, service: 'video.transcode.v1', version: '1.0.0',
    platform: 'windows/amd64', ffmpeg: await hash(ffmpeg), model: await hash(model) }
  async function publish(fields, valid = true) {
    const body = Buffer.from(JSON.stringify(fields))
    const signature = sign(null, body, privateKey)
    if (!valid) signature[0] ^= 1
    await writeFile(join(dir, 'manifest.json'), body)
    await writeFile(join(dir, 'manifest.sig'), signature)
  }
  await publish(manifest, false)
  await assert.rejects(command('install'), /untrusted service pack/)
  await publish(manifest)
  assert.equal((await command('install')).active, '1.0.0')
  await rm(model)
  await rm(join(dir, 'ffmpeg.exe'))
  await publish({ ...manifest, version: '1.1.0', model: '0'.repeat(64) })
  await assert.rejects(command('install'))
  assert.equal((await command('status')).active, '1.0.0')
  await publish({ ...manifest, version: '1.1.0' })
  const next = await command('install')
  assert.equal(next.active, '1.1.0')
  assert.equal(next.previous, '1.0.0')
  assert.equal((await command('rollback')).active, '1.0.0')
  assert.equal((await command('rollback')).active, '1.1.0')
  console.log('PASS signed packs, invalid signature, missing artifact, offline reuse and rollback')
}

async function upgrade({ root, env, accept, check }) {
  const script = setting('UPGRADE_SCRIPT')
  const candidate = setting('CANDIDATE')
  const digest = process.env.COMPUTE_CANDIDATE_SHA256?.toLowerCase()
  assert.match(digest ?? '', /^[0-9a-f]{64}$/)
  const original = await hash(join(root, 'compute-service.exe'))
  assert.notEqual(digest, original)
  const id = basename(root).slice('BCM-Compute-Test-'.length)
  assert.match(id, /^[a-f0-9]{24}$/)
  const powershell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned',
    '-File', script, '-Id', id, '-Candidate', candidate, '-Sha256', digest],
  { env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  const closed = once(child, 'close')
  const messages = []
  let reason, checked = false
  child.stdin.on('error', err => { reason ??= err })
  child.stderr.on('data', data => { messages.push(data.toString().split(/\r?\n/)[0].slice(0, 100)) })
  const reader = createInterface({ input: child.stdout, crlfDelay: Infinity })
  let verdict
  for await (const line of reader) {
    if (line === 'CANDIDATE_READY') {
      try { await check(); checked = true } catch (error) { reason = error }
      child.stdin.end(checked && accept ? 'COMMIT\n' : 'REJECT\n')
    } else if (line.startsWith('UPGRADE_')) verdict = line
  }
  const [code] = await closed
  if (reason) throw reason
  assert.ok(checked, 'Upgrade did not reach the test gate: ' + (messages[0] ?? code))
  assert.equal(code, accept ? 0 : 2)
  assert.equal(verdict, accept ? 'UPGRADE_COMMITTED' : 'UPGRADE_ROLLED_BACK')
  assert.equal(await hash(join(root, 'compute-service.exe')), accept ? digest : original)
  console.log('PASS', verdict)
}

export async function maintenance({ tools, lab, dir, env, ui, ports, nodeId, ready, unmapped, wait, probe, completed }) {
  const root = tools.root
  const identity = join(root, 'state', 'identity.dpapi')
  const before = await hash(identity)
  const stream = () => fetch('http://127.0.0.1:' + ports.rpc + '/v1/services/sample.frames.v1/stream', {
    method: 'POST', headers: { Authorization: 'Bearer ' + lab.token }, signal: AbortSignal.timeout(6000),
  })
  for (const accept of [false, true]) {
    const started = performance.now()
    const response = await stream()
    assert.equal(response.status, 200)
    const barrier = lab.drain(nodeId)
    try {
      assert.equal(barrier.idle(), false)
      const refused = await stream()
      assert.equal(refused.status, 429)
      await refused.body?.cancel()
      await frames(response, started)
      await wait('drain without truncation', barrier.idle)
      await ui.pause()
      await unmapped()
      await tools.service('Pause')
      if (!accept) await install(root, dir, env)
      await upgrade({ root, env, accept, check: async () => {
        await ui.resume()
        await ready()
        barrier.release()
        await probe('restored')
        // Reject the healthy candidate once to exercise the actual rollback.
        if (!accept) {
          await ui.pause()
          await unmapped()
        }
      } })
    } finally { barrier.release() }
    if (!accept) await ui.resume()
    await ready()
    assert.equal(await hash(identity), before)
    const previous = await lab.worker().attempt(completed.jobId, 1, 'get')
    assert.equal(previous.sha256, completed.sha256)
    const current = await probe(accept ? 'all' : 'restored')
    if (accept) assert.equal(current.attempt, 1)
    console.log('PASS retained identity and original job after', accept ? 'commit' : 'rollback')
  }
}
