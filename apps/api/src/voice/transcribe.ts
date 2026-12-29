import { transcriptionResultSchema } from '@starter/contracts'
import type { Inference } from './inference.js'

const maxReplyBytes = 4096

// One validated utterance, with the caller's deadline and cancellation.
export async function transcribe(
  endpoint: { url: string; key: string } | Inference, pcm: Uint8Array, signal: AbortSignal,
): Promise<string> {
  try {
    signal.throwIfAborted()
    const response = 'call' in endpoint ? await endpoint.call('inference/transcribe', 'POST', {
      media: 'application/octet-stream', body: new Uint8Array(pcm).buffer, signal,
    }) : await fetch(endpoint.url, {
      method: 'POST', redirect: 'error', signal, body: new Uint8Array(pcm),
      headers: {
        Authorization: 'Bearer ' + endpoint.key, 'Content-Type': 'application/octet-stream',
        'X-Sample-Rate': '16000', Accept: 'application/json', 'Accept-Encoding': 'identity',
        'Cache-Control': 'no-store',
      },
    })
    const length = response.headers.get('content-length')
    const mime = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
    if (response.status !== 200 || !response.body || mime !== 'application/json' ||
        ('call' in endpoint && response.headers.has('content-encoding')) ||
        (length !== null && (!/^\d+$/.test(length) || Number(length) > maxReplyBytes))) {
      await response.body?.cancel()
      throw new Error()
    }
    // Limit actual bytes as well as the optional header, including chunked replies.
    const bytes = new Uint8Array(maxReplyBytes)
    let size = 0
    for await (const part of response.body) {
      if (part.length > maxReplyBytes - size) throw new Error()
      bytes.set(part, size)
      size += part.length
    }
    if (length !== null && size !== Number(length)) throw new Error()
    signal.throwIfAborted()
    const json = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size))
    return transcriptionResultSchema.parse(JSON.parse(json)).text
  } catch {
    // Neither the URL, a transport error nor an upstream transcript belongs in diagnostics.
    throw new Error('Transcription failed')
  }
}
