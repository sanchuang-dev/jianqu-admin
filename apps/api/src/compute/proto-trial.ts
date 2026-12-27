// Imported only by the one-shot controller. The web application never mounts these routes.
import { timingSafeEqual } from 'node:crypto'
import { isIP } from 'node:net'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { digest } from './pool.js'
import type { controlRoutes } from './control.js'

const action = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('join') }),
  z.strictObject({ action: z.literal('approve'), fingerprint: z.string().regex(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/) }),
  z.strictObject({ action: z.literal('status') }),
])

export function protoTrial(pairDigest: string) {
  if (process.env.NODE_ENV !== 'test' || !/^[a-f0-9]{64}$/.test(pairDigest)) throw Error('Invalid TEST setup')
  let offer: { ca: string, code: string } | undefined
  let peer: string | undefined
  let fingerprint: string | undefined
  let state: 'waiting' | 'running' | 'passed' | 'failed' = 'waiting'
  let approved = false
  let observed = false
  function routes(control: ReturnType<typeof controlRoutes>) {
    const app = new Hono()
    app.onError((_error, c) => c.body(null, 500))
    app.use('*', async (c, next) => {
      c.header('Cache-Control', 'no-store')
      // Caddy overwrites this header with the actual socket address on every request.
      const source = c.req.header('x-trial-peer')
      if (!source || !isIP(source) || (peer && source !== peer)) return c.body(null, 403)
      if (c.req.path !== '/compute-node/v1/trial' && state !== 'running') return c.body(null, 403)
      await next()
    })
    app.post('/compute-node/v1/trial', bodyLimit({ maxSize: 512, onError: c => c.body(null, 413) }), async c => {
      const secret = /^Bearer ([a-f0-9]{64})$/.exec(c.req.header('authorization') ?? '')?.[1]
      if (!secret || !timingSafeEqual(Buffer.from(digest(secret)), Buffer.from(pairDigest))) return c.body(null, 403)
      const input = action.safeParse(await c.req.json().catch(() => null))
      if (!input.success) return c.body(null, 400)
      if (input.data.action === 'join') {
        if (!offer || state !== 'waiting') return c.body(null, 409)
        const result = { control: 'https://bcm-api.proto.3cgroup.cn', ...offer }
        offer = undefined
        peer = c.req.header('x-trial-peer')
        state = 'running'
        return c.json(result)
      }
      if (state === 'waiting' || c.req.header('x-trial-peer') !== peer) return c.body(null, 409)
      if (input.data.action === 'approve') {
        if (state !== 'running' || fingerprint) return c.body(null, 409)
        fingerprint = input.data.fingerprint
        return c.json({ state })
      }
      if (state !== 'running') observed = true
      return c.json({ state })
    })
    // Only the Caddy authorization subrequest can reach this loopback route.
    app.get('/allow-frp', c => c.body(null, approved ? 204 : 403))
    app.route('/', control)
    return app
  }
  return {
    routes,
    publish(ca: string, code: string) { offer = { ca, code } },
    confirm(expected: string) {
      if (!fingerprint) return false
      if (expected !== fingerprint) throw Error('Windows fingerprint mismatch')
      approved = true
      return true
    },
    observed: () => observed,
    finish(ok: boolean) { state = ok ? 'passed' : 'failed' },
  }
}
export type ProtoTrial = ReturnType<typeof protoTrial>
