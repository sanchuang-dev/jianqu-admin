import { z } from 'zod'
import type { voiceTurnSchema, voiceStatsSchema } from '@starter/contracts'
import type { VoiceConfig } from './config.js'

export type Turn = z.output<typeof voiceTurnSchema>
type Usage = z.infer<typeof voiceStatsSchema>['usage']
const persona = '你是小暖，像一位温暖的朋友。先听懂对方的情绪，再用一两句口语中文回应。每次不超过六十字，不用表情符号和 Markdown。你没有设备控制、外呼、提醒或实时查询工具，不要声称已执行这些操作。'
const tokens = z.int().min(0).max(10_000_000)
const frame = z.object({
  choices: z.array(z.object({
    index: z.literal(0).optional(),
    delta: z.object({ content: z.string().nullish() }).optional(),
    finish_reason: z.literal('stop').nullish(),
  })).max(1),
  usage: z.object({ prompt_tokens: tokens, completion_tokens: tokens }).nullish(),
})

async function post(endpoint: VoiceConfig['chat'], body: object, mime: string, signal: AbortSignal) {
  const response = 'post' in endpoint
    ? await endpoint.post(JSON.stringify(body), signal)
    : await fetch(endpoint.url, {
    method: 'POST', redirect: 'error', signal,
    headers: { Accept: mime, 'Content-Type': 'application/json', Authorization: 'Bearer ' + endpoint.key },
    body: JSON.stringify(body),
  })
  if (response.status !== 200 || !response.body || response.headers.get('content-type')?.split(';')[0]?.trim() !== mime) {
    await response.body?.cancel()
    throw new Error('Invalid upstream response')
  }
  return response
}

// HTTP packets can split a UTF-8 character, CRLF or a complete SSE event.
async function* events(body: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const reader = body.getReader()
  let buffer = '', bytes = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) throw new Error('Truncated event stream')
      bytes += value.byteLength
      if (bytes > 512 * 1024) throw new Error('Oversize event stream')
      buffer += decoder.decode(value, { stream: true })
      let boundary
      while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
        const lines = buffer.slice(0, boundary.index).split(/\r?\n/)
        buffer = buffer.slice(boundary.index + boundary[0].length)
        const data = lines.filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n')
        if (data === '[DONE]') return
        if (data) yield frame.parse(JSON.parse(data))
      }
    }
  } finally {
    await reader.cancel()
  }
}

export async function generate(config: VoiceConfig, input: Turn, signal: AbortSignal, onDelta: (text: string) => Promise<void>): Promise<Usage> {
  if (config.provider === 'openai-compatible') {
    if (!('key' in config.chat)) throw new Error('Missing compatible endpoint')
    const { complete } = await import('../llm/completions.js')
    return complete(config.model, config.chat, persona, input, signal, onDelta)
  }
  const messages = [
    { role: 'system', content: persona },
    ...input.history.flatMap(pair => [
      { role: 'user', content: pair.user }, { role: 'assistant', content: pair.assistant },
    ]),
    { role: 'user', content: input.text },
  ]
  const response = await post(config.chat, {
    model: config.model, messages, stream: true, stream_options: { include_usage: true }, max_tokens: 128,
    ...(config.provider === 'deepseek' && config.model === 'deepseek-v4.1-flash-1214'
      ? { thinking: { type: 'disabled' } } : {}),
    ...(config.provider === 'minimax' ? { reasoning_split: true } : {}),
  }, 'text/event-stream', signal)
  let stopped = false, text = ''
  let usage: Usage = null
  for await (const chunk of events(response.body!)) {
    signal.throwIfAborted()
    const choice = chunk.choices[0]
    if (choice && stopped && (choice.delta?.content || !chunk.usage)) throw new Error('Unexpected choice after stop')
    const delta = choice?.delta?.content
    if (delta) {
      text += delta
      if (text.length > 600 || /<think>/i.test(text)) throw new Error('Invalid spoken text')
      await onDelta(delta)
    }
    if (choice?.finish_reason === 'stop') stopped = true
    if (chunk.usage) {
      const { prompt_tokens: inputTokens, completion_tokens: outputTokens } = chunk.usage
      const price = config.fenPerMillion
      usage = { inputTokens, outputTokens, estimatedCostMicroFen: price ? inputTokens * price.input + outputTokens * price.output : null }
    }
  }
  if (!stopped || !text.trim()) throw new Error('Incomplete generation')
  return usage
}

export async function synthesize(endpoint: VoiceConfig['chat'], text: string, speed: number, signal: AbortSignal) {
  const response = await post(endpoint, { text, speed }, 'application/octet-stream', signal)
  const size = Number(response.headers.get('content-length'))
  if (response.headers.get('x-sample-rate') !== '44100' || !Number.isSafeInteger(size) || size <= 0 || size % 2 || size > 44100 * 2 * 30) {
    await response.body!.cancel()
    throw new Error('Invalid audio headers')
  }
  const pcm = Buffer.allocUnsafe(size)
  let offset = 0
  for await (const part of response.body!) {
    if (offset + part.length > size) throw new Error('Oversize audio')
    pcm.set(part, offset)
    offset += part.length
  }
  if (offset !== size) throw new Error('Truncated audio')
  return pcm
}
