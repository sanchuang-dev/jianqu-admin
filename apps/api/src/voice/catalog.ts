import type { VoiceConfig } from './config.js'

export function serviceCatalog(voice: VoiceConfig | null) {
  if (!voice) return { chats: [], speeches: [] }
  const chats = [{ id: 'default', label: '默认对话', provider: voice.provider, model: voice.model }]
  const speeches = voice.speech ? [{ id: 'default', label: '默认合成' }] : []
  for (const { id, label, provider, model } of voice.chatOptions ?? []) chats.push({ id, label, provider, model })
  for (const { id, label } of voice.speechOptions ?? []) speeches.push({ id, label })
  const transcriptions = voice.transcriptionOptions?.map(({ id, label }) => ({ id, label }))
  return { chats, speeches, ...(transcriptions?.length ? { transcriptions } : {}) }
}

function chatById(voice: VoiceConfig, id: string) {
  return id === 'default' ? voice : voice.chatOptions?.find(o => o.id === id)
}

function speechById(voice: VoiceConfig, id: string | null) {
  return id === 'default' ? voice.speech : voice.speechOptions?.find(o => o.id === id)?.speech
}

export function transcriptionById(voice: VoiceConfig | null, id: string | null | undefined) {
  return voice?.transcriptionOptions?.find(option => option.id === id)?.transcription
}

export function serviceEndpoint(voice: VoiceConfig | null, kind: 'chat' | 'speech' | 'transcription', id: string) {
  if (!voice) return undefined
  if (kind === 'transcription') return transcriptionById(voice, id)
  return kind === 'chat' ? chatById(voice, id)?.chat : speechById(voice, id)
}

export function serviceUrl(...args: Parameters<typeof serviceEndpoint>) {
  return serviceEndpoint(...args)?.url
}

export function resolveVoice(
  voice: VoiceConfig | null,
  selected: { chatId: string | null; speechId: string | null } | null,
): VoiceConfig | null {
  if (!voice || selected?.chatId === null) return null
  // Only an unconfigured installation uses the original pair. Missing references never change providers.
  const chosen = chatById(voice, selected?.chatId ?? 'default')
  if (!chosen) return null
  const { provider, model, chat, fenPerMillion } = chosen
  const speech = speechById(voice, selected ? selected.speechId : 'default')
  return { provider, model, chat, fenPerMillion, speech }
}
