import { transcriptionResultSchema } from '@starter/contracts'

export const maxTranscriptionBytes = 16_000 * 2 * 16
const maxReplyBytes = 4096

// One validated utterance, with the caller's deadline and cancellation.
export async function transcribe(
  endpoint: { url: string; key: string }, pcm: Uint8Array, signal: AbortSignal,
): Promise<string> {
  try {
    const response = await fetch(endpoint.url, {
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
