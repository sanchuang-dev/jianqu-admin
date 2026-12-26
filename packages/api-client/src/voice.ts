import { voiceEventSchema, type VoiceEvent } from '@starter/contracts'

export type VoiceProgress = Extract<VoiceEvent, { type: 'text' | 'audio' }>
type Terminal = Extract<VoiceEvent, { type: 'done' | 'error' }>

export async function readVoiceStream(
  response: Response, identity: { deviceId: string; environment: string }, speak: boolean,
  onProgress: (event: VoiceProgress) => void, signal: AbortSignal,
): Promise<Terminal> {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('No response stream')
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let buffer = '', chars = 0, started = false, audio = false
  let terminal: Terminal | undefined
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    if (response.redirected || response.headers.get('content-type')?.split(';')[0] !== 'application/x-ndjson') throw new Error('Invalid voice response')
    while (true) {
      signal.throwIfAborted()
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let end
      while ((end = buffer.indexOf('\n')) >= 0) {
        signal.throwIfAborted()
        if (terminal || end > 65536) throw new Error('Unexpected voice frame')
        const event = voiceEventSchema.parse(JSON.parse(buffer.slice(0, end)))
        buffer = buffer.slice(end + 1)
        if (!started) {
          if (event.type !== 'start' || event.deviceId !== identity.deviceId || event.environment !== identity.environment ||
            event.requestId !== response.headers.get('x-request-id')) throw new Error('Mismatched voice response')
          started = true
        } else if (event.type === 'text') {
          chars += event.delta.length
          if (chars > 600) throw new Error('Oversize answer')
          onProgress(event)
        } else if (event.type === 'audio') {
          if (!speak || !chars) throw new Error('Unexpected audio')
          audio = true
          onProgress(event)
        } else if (event.type === 'error' || event.type === 'done') {
          if (event.type === 'done' && (!chars || audio !== speak || audio !== (event.stats.firstAudioMs !== null))) throw new Error('Incomplete voice response')
          terminal = event
        } else throw new Error('Duplicate start')
      }
      if (buffer.length > 65536) throw new Error('Oversize voice frame')
    }
    signal.throwIfAborted()
    if (!terminal || buffer || decoder.decode()) throw new Error('Unfinished voice response')
    return terminal
  } finally {
    signal.removeEventListener('abort', cancel)
    await reader.cancel()
  }
}
