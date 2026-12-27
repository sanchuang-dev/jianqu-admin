import { randomBytes } from 'node:crypto'
import { mkdtemp } from 'node:fs/promises'
import { join as pathJoin } from 'node:path'
import { describe, expect, it } from 'vitest'
import { controlRoutes } from '../src/compute/control.js'
import { gateFor } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { databaseFor, openDatabase } from '../src/db/client.js'
import { digest, NodePool } from '../src/compute/pool.js'
import { protoTrial } from '../src/compute/proto-trial.js'

describe('one-shot Proto transport', () => {
  it('ties enrollment and the socket gate to the authenticated peer and shuts both on completion', async ({ onTestFinished }) => {
    const secret = randomBytes(32).toString('hex')
    const trial = protoTrial(digest(secret))
    const root = process.env.STARTER_TEST_DIR
    if (!root) throw Error('Use the isolated runner')
    const dir = await mkdtemp(pathJoin(root, 'compute-proto-'))
    const client = await openDatabase(loadConfig({ NODE_ENV: 'test', DATABASE_PATH: pathJoin(dir, 'app.sqlite') }))
    const pool = new NodePool([23481], 443, randomBytes(32).toString('hex'), { cert: '', key: '' })
    onTestFinished(() => { pool.close(); client.close() })
    const app = trial.routes(controlRoutes(databaseFor(client), gateFor(client), pool))
    const ip = '192.0.2.5'
    const headers = (peer: string, token = secret) => ({
      'x-trial-peer': peer, 'content-type': 'application/json', authorization: 'Bearer ' + token,
    })
    const post = (body: object, peer = ip, key = secret, path = 'trial') => app.request('/compute-node/v1/' + path, {
      method: 'POST', headers: headers(peer, key), body: JSON.stringify(body),
    })
    const socket = (peer = ip) => app.request('/allow-frp', { headers: headers(peer) })
    const fingerprint = Array(32).fill('31').join(':')
    const join = { action: 'join' }
    const approval = { action: 'approve', fingerprint }
    trial.publish('trial-ca', 'one-off')
    expect((await socket()).status).toBe(403)
    expect((await post(join, ip, digest(secret))).status).toBe(403)
    expect((await post(join, 'no IP')).status).toBe(403)
    expect((await post({ ...join, extra: true })).status).toBe(400)
    expect((await post(approval)).status).toBe(409)
    const offer = await post(join)
    expect(offer.headers.get('cache-control')).toBe('no-store')
    expect(await offer.json()).toEqual({ ca: 'trial-ca', code: 'one-off', control: 'https://bcm-api.proto.3cgroup.cn' })
    expect((await post(join)).status).toBe(409)
    expect((await post({}, ip, secret, 'enroll')).status).toBe(400)
    expect((await post(approval, '192.0.2.6')).status).toBe(403)
    expect((await post({ action: 'approve', fingerprint: '00' })).status).toBe(400)
    expect((await socket()).status).toBe(403)
    expect((await post(approval)).status).toBe(200)
    expect((await post(approval)).status).toBe(409)
    expect(() => trial.confirm('other')).toThrow('mismatch')
    expect((await socket()).status).toBe(403)
    expect(trial.confirm(fingerprint)).toBe(true)
    expect((await socket()).status).toBe(204)
    expect((await socket('192.0.2.6')).status).toBe(403)
    expect((await post({ action: 'status' }, ip, digest(secret))).status).toBe(403)
    trial.finish(true)
    expect((await socket()).status).toBe(403)
    expect((await post({}, ip, secret, 'enroll')).status).toBe(403)
    expect(await (await post({ action: 'status' })).json()).toEqual({ state: 'passed' })
    expect(trial.observed()).toBe(true)
  })
})
