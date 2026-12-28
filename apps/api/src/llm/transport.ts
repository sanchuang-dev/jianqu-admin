import { lookup } from 'node:dns'
import { isIP } from 'node:net'
import ipaddr from 'ipaddr.js'
import { Agent } from 'undici'

// Check the actual socket destinations, including mixed A/AAAA answers.
// No preflight resolution followed by a second, unguarded DNS lookup.
export function publicAddress(address: string) {
  if (!isIP(address)) return false
  const ip = ipaddr.parse(address)
  return ip.range() === 'unicast' && (ip.kind() === 'ipv4' || ip.match(ipaddr.parse('2000::'), 3))
}

const dispatcher = new Agent({
  connections: 4, pipelining: 1, connectTimeout: 4500,
  connect: {
    lookup(host, options, callback) {
      lookup(host, { all: true, verbatim: true }, (error, answers) => {
        if (error || !answers.length || answers.some(a => !publicAddress(a.address))) {
          callback(error ?? new Error('Disallowed address'), '', 0)
          return
        }
        if (options.all) callback(null, answers)
        else callback(null, answers[0]!.address, answers[0]!.family)
      })
    },
  },
})

export function modelFetch(baseUrl: string, key: string): typeof fetch {
  return async (input, init) => {
    const target = new URL(input instanceof Request ? input.url : String(input))
    if (target.href !== baseUrl + '/chat/completions' || target.protocol !== 'https:' ||
      target.port || isIP(target.hostname.replace(/^\[|\]$/g, '')) || init?.method !== 'POST') {
      throw new Error('Unexpected model destination')
    }
    // Never forward ambient SDK account, organization or proxy headers.
    const options = {
      method: 'POST', redirect: 'error' as const, dispatcher, signal: init.signal, body: init.body,
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    }
    const response = await fetch(target, options)
    if (response.status !== 200 || !response.body || response.headers.get('content-type')?.split(';')[0]?.trim() !== 'text/event-stream') {
      await response.body?.cancel()
      throw new Error('Incompatible model response')
    }
    let bytes = 0
    const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        bytes += chunk.length
        if (bytes > 512 * 1024) throw new Error('Model response too large')
        controller.enqueue(chunk)
      },
    }))
    return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
  }
}
