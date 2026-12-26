import { readFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { z } from 'zod'

const endpoint = z.strictObject({
  url: z.url().refine(value => {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash && url.href === value
  }),
  key: z.string().regex(/^[!-~]{1,2048}$/),
})
const price = z.int().min(0).max(1_000_000)
const schema = z.strictObject({
  provider: z.enum(['deepseek', 'minimax', 'local']),
  model: z.string().regex(/^[a-zA-Z0-9_.:/-]{1,128}$/),
  chat: endpoint,
  speech: endpoint.optional(),
  fenPerMillion: z.strictObject({ input: price, output: price }).optional(),
})
export type VoiceConfig = z.infer<typeof schema>

export function loadVoiceConfig(file: string, environment?: 'TEST' | 'PROD'): VoiceConfig {
  if (!environment || !isAbsolute(file)) throw new Error('Voice requires device pairing and an absolute configuration path')
  // Never include file contents, credentials or Zod issues in startup errors.
  try {
    const config = schema.parse(JSON.parse(readFileSync(file, 'utf8')))
    if (!new URL(config.chat.url).pathname.endsWith('/chat/completions')) throw new Error()
    if (config.provider === 'local') {
      const local = [config.chat, config.speech].every(endpoint => !endpoint || new URL(endpoint.url).hostname === '127.0.0.1')
      if (environment !== 'TEST' || !local) throw new Error()
    }
    return config
  } catch {
    throw new Error('Invalid voice configuration')
  }
}
