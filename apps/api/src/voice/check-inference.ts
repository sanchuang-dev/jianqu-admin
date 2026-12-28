import { runTurn } from './turn.js'
import { withInference } from './inference.js'

// Private operator smoke only. Neither prompt nor destination is caller-controlled.
export async function checkInference(node: NonNullable<Parameters<typeof withInference>[1]>, signal: AbortSignal) {
  if (!node.ready()) return { ok: false, stage: 'node' }
  const start = performance.now()
  const usage = { ttsCalls: 0, ttsCompleted: 0, ttsChars: 0, pcmBytes: 0 }
  let deltas = 0, packets = 0, audible = false
  try {
    const stats = await runTurn(withInference(null, node), {
      text: '请用一句简短中文问好。', history: [], speak: true, speed: 1,
    }, AbortSignal.any([signal, AbortSignal.timeout(14_000)]), () => Math.round(performance.now() - start),
    async event => {
      if (event.type === 'text') deltas++
      else {
        packets++
        audible ||= Buffer.from(event.pcm, 'base64').some(b => b !== 0)
      }
    }, usage)
    return { ok: !!deltas && audible && !!stats.usage, deltas, packets, ...stats, ...usage }
  } catch {
    return { ok: false, stage: usage.ttsCalls ? 'speech' : 'chat', deltas, packets }
  }
}
