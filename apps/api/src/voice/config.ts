import { readFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { z } from 'zod'
import { voiceChatServiceSchema, voiceServiceSchema } from '@starter/contracts'

const endpoint = z.strictObject({
  url: z.url().refine(value => {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash && url.href === value
  }),
  key: z.string().regex(/^[!-~]{1,2048}$/),
})
const price = z.int().min(0).max(1_000_000)
export const isManagedChat = (id: string) => id.startsWith('llm-') && z.uuid().safeParse(id.slice(4)).success
const chatOption = z.strictObject({
  ...voiceChatServiceSchema.shape,
  id: voiceChatServiceSchema.shape.id.refine(id => !isManagedChat(id)),
  provider: voiceChatServiceSchema.shape.provider.exclude(['openai-compatible']),
  chat: endpoint.refine(({ url }) => new URL(url).pathname.endsWith('/chat/completions')),
  fenPerMillion: z.strictObject({ input: price, output: price }).optional(),
})
const speechOption = z.strictObject({ ...voiceServiceSchema.shape, speech: endpoint })
const transcriptionOption = z.strictObject({ ...voiceServiceSchema.shape, transcription: endpoint })
const uniqueIds = (options: { id: string }[]) => new Set(['default', ...options.map(o => o.id)]).size === options.length + 1
const schema = chatOption.omit({ id: true, label: true }).extend({
  speech: endpoint.optional(),
  chatOptions: z.array(chatOption).max(32).refine(uniqueIds).optional(),
  speechOptions: z.array(speechOption).max(32).refine(uniqueIds).optional(),
  transcriptionOptions: z.array(transcriptionOption).max(32).refine(uniqueIds).optional(),
})
type FileConfig = z.infer<typeof schema>
export type VoiceEndpoint = z.infer<typeof endpoint> | {
  url: 'compute:chat' | 'compute:speech'
  post(body: string, signal: AbortSignal): Promise<Response>
  ready(): boolean
}
export type VoiceConfig = Omit<FileConfig, 'provider' | 'chat' | 'speech' | 'chatOptions' | 'speechOptions'> & {
  provider: z.infer<typeof voiceChatServiceSchema>['provider']
  chat: VoiceEndpoint
  speech?: VoiceEndpoint
  chatOptions?: (Omit<z.infer<typeof chatOption>, 'chat'> & { chat: VoiceEndpoint })[]
  speechOptions?: (Omit<z.infer<typeof speechOption>, 'speech'> & { speech: VoiceEndpoint })[]
}

export function loadVoiceConfig(file: string, environment?: 'TEST' | 'PROD'): VoiceConfig {
  if (!environment || !isAbsolute(file)) throw new Error('Voice requires device pairing and an absolute configuration path')
  // Never include file contents, credentials or Zod issues in startup errors.
  try {
    const config = schema.parse(JSON.parse(readFileSync(file, 'utf8')))
    const localChats = [config, ...(config.chatOptions ?? [])].filter(o => o.provider === 'local')
    if (localChats.length) {
      // Any speech endpoint can be paired with a local chat service.
      const endpoints = [...localChats.map(o => o.chat), config.speech,
        ...(config.speechOptions ?? []).map(o => o.speech), ...(config.transcriptionOptions ?? []).map(o => o.transcription)]
      if (environment !== 'TEST' || endpoints.some(e => e && new URL(e.url).hostname !== '127.0.0.1')) throw new Error()
    }
    return config
  } catch {
    throw new Error('Invalid voice configuration')
  }
}
