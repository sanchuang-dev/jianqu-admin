// Test-only server. Never launched by application startup or deployment.
import { serve } from '@hono/node-server'
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { basename, dirname } from 'node:path'
import { loadConfig } from '../../dist/config.js'
import { openDatabase } from '../../dist/db/client.js'
import { createApp } from '../../dist/app.js'

if (process.env.NODE_ENV !== 'test' || process.env.DEVICE_API_ENV !== 'TEST' ||
    !basename(dirname(process.env.DATABASE_PATH ?? '')).startsWith('starter-smoke-') ||
    process.env.RENTAL_WECHAT_NATIVE_CONFIG_FILE || process.env.RENTAL_WECHAT_NATIVE_ENABLED === '1') {
  throw new Error('Native browser fixture requires an isolated smoke TEST database')
}
const base = loadConfig()
const merchant = generateKeyPairSync('rsa', { modulusLength: 2048 })
const platform = generateKeyPairSync('rsa', { modulusLength: 2048 })
const c = { appId: 'wxfixturebrowser', mchid: '1900000001', merchantSerial: 'AABB01',
  merchantPrivateKey: merchant.privateKey, trust: new Map([['PUB_KEY_ID_BROWSER', platform.publicKey]]),
  apiV3Key: randomBytes(32), notifyUrl: 'https://merchant.example.invalid/api/payments/wechat/notify' }
const config = { ...base, nativeCredentials: c, nativeEnabled: true, rentalTestSimulated: false }
const trades = new Map()
function reply(value, status = 200) {
  const raw = JSON.stringify(value)
  const ts = String(Math.floor(Date.now() / 1000)), nonce = randomBytes(16).toString('hex')
  return new Response(raw, { status, headers: {
    'Wechatpay-Timestamp': ts, 'Wechatpay-Nonce': nonce, 'Wechatpay-Serial': 'PUB_KEY_ID_BROWSER',
    'Wechatpay-Signature': sign('sha256', Buffer.from(ts + '\n' + nonce + '\n' + raw + '\n'), platform.privateKey).toString('base64')
  } })
}
// All provider I/O terminates in this fixture. No real merchant credentials,
// network, funding, or callback service. First order is paid on query, second
// remains unpaid until the channel receives a close request.
const provider = async (input, init) => {
  const url = new URL(String(input))
  if (url.origin !== 'https://api.mch.weixin.qq.com') throw new Error('Unexpected provider origin')
  if (init?.method === 'POST' && url.pathname === '/v3/pay/transactions/native') {
    const body = JSON.parse(String(init.body))
    if (body.appid !== c.appId || body.mchid !== c.mchid || body.amount.total !== 18000) throw new Error('Unexpected prepay facts')
    const row = { ...body, paid: trades.size === 0, closed: false, transactionId: String(42000000000000000000n + BigInt(trades.size + 1)) }
    trades.set(body.out_trade_no, row)
    return reply({ code_url: 'weixin://wxpay/bizpayurl?pr=browser-fixture-' + trades.size })
  }
  const match = /^\/v3\/pay\/transactions\/out-trade-no\/([a-z0-9]+)(\/close)?$/.exec(url.pathname)
  const row = match && trades.get(match[1])
  if (!row) return reply({ code: 'ORDER_NOT_EXIST' }, 404)
  if (match[2] && init?.method === 'POST' && !row.paid) {
    row.closed = true
    return new Response(null, { status: 204 })
  }
  if (init?.method !== 'GET') throw new Error('Unexpected provider method')
  return reply({ appid: c.appId, mchid: c.mchid, out_trade_no: row.out_trade_no,
    transaction_id: row.transactionId, trade_type: 'NATIVE', trade_state: row.paid ? 'SUCCESS' : row.closed ? 'CLOSED' : 'NOTPAY',
    success_time: new Date().toISOString(), amount: row.amount })
}
const database = await openDatabase(config)
const app = createApp(database, config, provider)
const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: config.port })
let closing = false
function shutdown() { if (!closing) { closing = true; server.close(() => database.close()) } }
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
