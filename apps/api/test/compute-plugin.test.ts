import { randomBytes, randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { pluginRoutes } from '../src/compute/control.js'
import { NodePool, type Registered } from '../src/compute/pool.js'

function fixture() {
  const node: Registered = {
    id: randomUUID(), revision: 3, generation: 1, name: 'test', state: 'active',
    port: 34101, expiresAt: Date.now(), certificate: null, fingerprint: null,
    lastSeenAt: Date.now(), codeHash: null, claimHash: null,
  }
  const pool = new NodePool([node.port], 34102, randomBytes(32).toString('hex'), { cert: '', key: '' })
  const app = pluginRoutes(pool)
  const grant = pool.grant(node)
  const metas = { permit: grant.permit }
  const user = { metas, user: '', run_id: 'test' }
  const login = { metas, pool_count: 1 }
  const proxy = { user, proxy_type: 'tcp', proxy_name: grant.proxyName, remote_port: grant.remotePort }
  async function denied(op: string, content: unknown) {
    const response = await app.request('/internal/frp/verify?op=' + op, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: '0.1', op, content }),
    })
    expect(response.status).toBe(200)
    return (await response.json() as { reject: boolean }).reject
  }
  return { node, pool, login, proxy, denied }
}

describe('frps admission', () => {
  it('requires a fresh login and permits only one exact mapping, never sufficient for readiness', async () => {
    const { node, pool, login, proxy, denied } = fixture()
    expect(await denied('NewProxy', proxy)).toBe(true)
    expect(await denied('Login', { ...login, user: 'other' })).toBe(true)
    expect(await denied('Login', { ...login, pool_count: 10 })).toBe(true)
    expect(await denied('Login', login)).toBe(false)
    expect(await denied('Login', login)).toBe(true)
    for (const change of [
      { proxy_type: 'udp' }, { remote_port: node.port + 1 }, { group: 'extra' }, { custom_domains: ['extra'] },
      { proxy_name: 'prod-' + node.id + '-1' }, { proxy_name: 'test-' + randomUUID() + '-1' },
      { proxy_name: 'test-' + node.id + '-2' }, { user: { ...proxy.user, metas: { permit: '0'.repeat(64) } } },
    ]) expect(await denied('NewProxy', { ...proxy, ...change })).toBe(true)
    expect(await denied('NewProxy', proxy)).toBe(false)
    expect(await denied('NewProxy', proxy)).toBe(true)
    expect(pool.ready(node.id)).toBe(false)
  })

  it('denies expired, superseded and revoked permits', async () => {
    const { node, pool, login, denied } = fixture()
    const next = pool.grant(node)
    expect(await denied('Login', login)).toBe(true)
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 20_000)
    try {
      expect(await denied('Login', { ...login, metas: { permit: next.permit } })).toBe(true)
    } finally { clock.mockRestore() }
    const final = pool.grant(node)
    pool.drop(node.id)
    expect(await denied('Login', { ...login, metas: { permit: final.permit } })).toBe(true)
    expect(pool.owner()).toBeUndefined()
  })
})
