// Explicitly invoked loopback lab. No real BCM DB, cloud provider or external input URL.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { streamVoiceTurn } from '../packages/api-client/dist/index.js'
import { voiceFixture } from '../apps/api/test/fixtures/voice-http.ts'

const { VOICE_LAB_DIR: lab, VOICE_TEST_DIR: temp } = process.env
if (!lab || !temp) throw new Error('Run through the local voice lab launcher')
const key = readFileSync(join(lab, 'private', 'token'), 'utf8').trim()
const f = await voiceFixture(temp, {
  provider: 'local', model: 'xiaonuan-minicpm5-2b',
  chat: { url: 'https://127.0.0.1:19327/v1/chat/completions', key },
  speech: { url: 'https://127.0.0.1:19328/speak', key },
})
const output = data => process.stdout.write(JSON.stringify(data) + '\n')
const history = []
const transport = ({ url, ...init }) => {
  if (url !== '/api/device/v1/voice/turn') throw new Error('Unexpected lab URL')
  return fetch(f.base + url.slice(4), init)
}
try {
  await f.rent()
  output({ ready: true })
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
  for await (const line of lines) {
    if (!line) {
      history.length = 0
      output({ reset: true })
      continue
    }
    let answer = ''
    try {
      const stats = await streamVoiceTurn(transport, f.identity, { text: line, history, speak: true }, event => {
        if (event.type === 'text') answer += event.delta
        output(event)
      })
      history.push({ user: line, assistant: answer })
      if (history.length > 4) history.shift()
      output({ type: 'done', stats })
    } catch (error) {
      output({ type: 'error', code: error.code ?? 'request_failed' })
    }
  }
} finally {
  await f.close()
}
