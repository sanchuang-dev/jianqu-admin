import { stream } from '@earendil-works/pi-ai/api/openai-completions'
import { normalizeContext } from '@earendil-works/pi-ai/utils/transcript'
import type { Model, Message, Usage } from '@earendil-works/pi-ai'
import type { Turn } from '../voice/upstream.js'
import { modelFetch } from './transport.js'

const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }

export function reportedTokens(value: Usage) {
  // Pi partitions prompt tokens into uncached, read and write. Reasoning is already in output.
  const inputTokens = value.input + value.cacheRead + value.cacheWrite
  const outputTokens = value.output
  if (![value.input, value.cacheRead, value.cacheWrite, inputTokens, outputTokens].every(
    n => Number.isSafeInteger(n) && n >= 0 && n <= 10_000_000,
  ) || !inputTokens || !outputTokens) return null
  return { inputTokens, outputTokens, estimatedCostMicroFen: null }
}

export async function complete(
  modelId: string, endpoint: { url: string; key: string }, systemPrompt: string, input: Turn,
  signal: AbortSignal, onDelta: (text: string) => Promise<void>,
) {
  const model: Model<'openai-completions'> = {
    api: 'openai-completions', provider: 'bcm', id: modelId, name: modelId, baseUrl: endpoint.url,
    reasoning: false, input: ['text'], cost, contextWindow: 8192, maxTokens: 128,
    compat: { supportsStore: false, supportsDeveloperRole: false, supportsUsageInStreaming: true,
      maxTokensField: 'max_tokens', supportsFinishReason: true },
  }
  const messages: Message[] = []
  const timestamp = Date.now()
  for (const pair of input.history) {
    messages.push({ role: 'user', content: pair.user, timestamp }, {
      role: 'assistant', api: model.api, provider: model.provider, model: model.id,
      content: [{ type: 'text', text: pair.assistant }], timestamp, stopReason: 'stop',
      usage: { ...cost, totalTokens: 0, cost: { ...cost, total: 0 } },
    })
  }
  messages.push({ role: 'user', content: input.text, timestamp })
  const stop = new AbortController()
  const events = stream(model, normalizeContext({ systemPrompt, messages }), {
    apiKey: endpoint.key, fetch: modelFetch(endpoint.url, endpoint.key), cacheRetention: 'none',
    signal: AbortSignal.any([signal, stop.signal]), maxTokens: 128, maxRetries: 0, timeoutMs: 12000,
  })
  let answer = ''
  try {
    for await (const event of events) {
      signal.throwIfAborted()
      if (event.type === 'text_delta') {
        answer += event.delta
        if (answer.length > 600 || /<think>/i.test(answer) || answer.includes(endpoint.key)) throw new Error('Invalid model text')
        if (event.delta) await onDelta(event.delta)
      } else if (event.type === 'done' && event.reason === 'stop' && answer.trim()) {
        return reportedTokens(event.message.usage)
      } else if (event.type === 'error') break
    }
    throw new Error('Incomplete model reply')
  } finally {
    stop.abort()
  }
}
