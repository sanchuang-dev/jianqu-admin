import type { Call } from '../compute/transport.js'
import type { VoiceConfig, VoiceEndpoint } from './config.js'

export type Inference = { call: Call, ready(): boolean }

// These endpoints are created in process only. File configuration remains HTTPS-only.
export function withInference(existing: VoiceConfig | null, node?: Inference): VoiceConfig {
  function endpoint(kind: 'chat' | 'speech'): VoiceEndpoint {
    return {
      url: kind === 'chat' ? 'compute:chat' as const : 'compute:speech' as const,
      ready: () => node?.ready() ?? false,
      async post(body: string, signal: AbortSignal) {
        if (!node) throw new Error('Compute unavailable')
        return node.call('inference/' + kind, 'POST', { media: 'application/json', body, signal })
      },
    }
  }
  const chat = { provider: 'local' as const, model: 'xiaonuan-minicpm5-2b', chat: endpoint('chat') }
  const speech = endpoint('speech')
  if (!existing) return { ...chat, speech }
  const chats = existing.chatOptions ?? []
  const speeches = existing.speechOptions ?? []
  // Preserve every configured provider, including a disabled or missing selection.
  if (chats.length >= 32 || speeches.length >= 32 || chats.some(c => c.id === 'compute-chat') ||
    speeches.some(s => s.id === 'compute-d')) return existing
  return {
    ...existing,
    chatOptions: [...chats, { ...chat, id: 'compute-chat', label: '工作机 MiniCPM5-2B' }],
    speechOptions: [...speeches, { speech, id: 'compute-d', label: '工作机 D' }],
  }
}

