import type { VoiceEvent } from '@starter/contracts'
import type { VoiceConfig } from './config.js'
import { generate, synthesize, type Turn } from './upstream.js'

type Progress = Extract<VoiceEvent, { type: 'text' | 'audio' }>
type SynthesisUsage = { ttsCalls: number; ttsCompleted: number; ttsChars: number; pcmBytes: number }
type Stats = Extract<VoiceEvent, { type: 'done' }>['stats']

// Keep pauses inside a sentence. Wait for the next word before splitting off a
// closing quote, and keep the Windows synthesizer's 80-character limit.
export function sentences(emit: (text: string) => void) {
  let buffer = ''
  function flush() {
    if (buffer.trim()) emit(buffer.trim())
    buffer = ''
  }
  return {
    feed(delta: string) {
      for (const ch of delta) {
        if (buffer.length + ch.length > 80 ||
          (buffer.length >= 6 && /[。！？!?；\n][”’」』）"]*$/.test(buffer) && !/[。！？!?… ”’」』）"]/.test(ch))) flush()
        buffer += ch
      }
    },
    flush,
  }
}

export class SynthesisError extends Error {}

export async function runTurn(
  config: VoiceConfig, input: Turn, signal: AbortSignal,
  elapsed: () => number, emit: (event: Progress) => Promise<void>,
  synthesis: SynthesisUsage,
  onUsage?: (usage: NonNullable<Stats['usage']>) => void,
): Promise<Stats> {
  let firstTextMs: number | null = null, firstAudioMs: number | null = null
  const stop = new AbortController()
  const combined = AbortSignal.any([signal, stop.signal])
  let speech = Promise.resolve()
  const chunks = sentences(text => {
    speech = speech.then(async () => {
      if (combined.aborted) return
      synthesis.ttsCalls++
      synthesis.ttsChars += Array.from(text).length
      const pcm = await synthesize(config.speech!, text, input.speed, combined)
      // Count the validated provider result even if playback is interrupted later.
      synthesis.ttsCompleted++
      synthesis.pcmBytes += pcm.length
      // Bound the size of each NDJSON line and preserve complete 16-bit samples.
      const step = 24 * 1024
      for (let offset = 0; offset < pcm.length; offset += step) {
        combined.throwIfAborted()
        firstAudioMs ??= elapsed()
        await emit({ type: 'audio', sampleRate: 44100, pcm: pcm.subarray(offset, offset + step).toString('base64') })
      }
    }).catch(() => stop.abort(new SynthesisError()))
  })
  try {
    const usage = await generate(config, input, combined, async delta => {
      combined.throwIfAborted()
      firstTextMs ??= elapsed()
      await emit({ type: 'text', delta })
      if (input.speak) chunks.feed(delta)
    })
    if (usage) onUsage?.(usage)
    chunks.flush()
    await speech
    combined.throwIfAborted()
    if (firstTextMs === null) throw new Error('Missing answer')
    if (input.speak && firstAudioMs === null) throw new SynthesisError()
    return { firstTextMs, firstAudioMs, totalMs: elapsed(), usage }
  } catch (error) {
    stop.abort(error)
    await speech
    throw combined.reason
  }
}
