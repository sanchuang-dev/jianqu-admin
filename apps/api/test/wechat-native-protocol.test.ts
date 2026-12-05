import { createCipheriv, generateKeyPairSync, randomBytes, randomUUID, sign, verify } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { NativeProtocol, stableNativeTradeNo, type NativeCredentials } from '../src/wechat-pay/native-protocol.js'

const now = Date.parse('2026-12-05T08:00:00Z')
const merchant = generateKeyPairSync('rsa', { modulusLength: 2048 })
const platform = generateKeyPairSync('rsa', { modulusLength: 2048 })
const c: NativeCredentials = {
  appId: 'wxfixture123', mchid: '1900000001', merchantSerial: 'AABB01',
  merchantPrivateKey: merchant.privateKey,
  trust: new Map([['PUB_KEY_ID_FIXTURE', platform.publicKey]]),
  apiV3Key: randomBytes(32), notifyUrl: 'https://merchant.example.com/api/payments/wechat/notify',
}
const order = { outTradeNo: stableNativeTradeNo(randomUUID()), amountCents: 18000 }
const transaction = {
  appid: c.appId, mchid: c.mchid, out_trade_no: order.outTradeNo,
  transaction_id: '42000000000000000001', trade_type: 'NATIVE', trade_state: 'SUCCESS',
  success_time: '2026-12-05T16:00:00+08:00', amount: { total: order.amountCents, currency: 'CNY' },
}
function headers(raw: string, timestamp = String(now / 1000), serial = 'PUB_KEY_ID_FIXTURE') {
  const nonce = 'test-nonce'
  return new Headers({
    'Wechatpay-Timestamp': timestamp, 'Wechatpay-Nonce': nonce, 'Wechatpay-Serial': serial,
    'Wechatpay-Signature': sign('sha256', Buffer.from(timestamp + '\n' + nonce + '\n' + raw + '\n'), platform.privateKey).toString('base64'),
  })
}
function response(payload: unknown, status = 200) {
  const raw = JSON.stringify(payload)
  return new Response(raw, { status, headers: headers(raw) })
}
function notification(payload: unknown, key = c.apiV3Key) {
  const nonce = '0123456789ab'
  const aad = 'transaction'
  const cipher = createCipheriv('aes-256-gcm', key, Buffer.from(nonce))
  cipher.setAAD(Buffer.from(aad))
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload)), cipher.final(), cipher.getAuthTag()]).toString('base64')
  return JSON.stringify({ id: 'EV-fixture', event_type: 'TRANSACTION.SUCCESS', resource_type: 'encrypt-resource',
    resource: { algorithm: 'AEAD_AES_256_GCM', original_type: 'transaction', nonce, associated_data: aad, ciphertext } })
}
const neverFetch: typeof fetch = async () => { throw new Error('unexpected network request') }

describe('PAY-01 Native protocol without external money or secrets', () => {
  it('signs the exact Native request and returns only a verified payment code', async () => {
    const fetcher: typeof fetch = async (input, init) => {
      expect(String(input)).toBe('https://api.mch.weixin.qq.com/v3/pay/transactions/native')
      expect(init?.method).toBe('POST')
      expect(init?.redirect).toBe('error')
      const raw = String(init?.body)
      expect(JSON.parse(raw)).toEqual({ appid: c.appId, mchid: c.mchid, description: '设备月租',
        out_trade_no: order.outTradeNo, time_expire: '2026-12-05T16:15:00+08:00',
        notify_url: c.notifyUrl, amount: { total: 18000, currency: 'CNY' } })
      const auth = new Headers(init?.headers).get('Authorization')!
      expect(auth.startsWith('WECHATPAY2-SHA256-RSA2048 ')).toBe(true)
      const value = (key: string) => new RegExp(key + '="([^"]+)"').exec(auth)![1]!
      expect(value('mchid')).toBe(c.mchid)
      expect(value('serial_no')).toBe(c.merchantSerial)
      const message = ['POST', '/v3/pay/transactions/native', value('timestamp'), value('nonce_str'), raw, ''].join('\n')
      expect(verify('sha256', Buffer.from(message), merchant.publicKey, Buffer.from(value('signature'), 'base64'))).toBe(true)
      return response({ code_url: 'weixin://wxpay/bizpayurl?pr=fixture' })
    }
    expect(await new NativeProtocol(c, fetcher, () => now).create({ ...order, description: '设备月租', expiresAt: now + 900_000 }))
      .toEqual({ kind: 'code', codeUrl: 'weixin://wxpay/bizpayurl?pr=fixture' })
  })

  it('does not accept unsigned, invalid or ambiguous prepay results', async () => {
    const payload = { ...order, description: '设备月租', expiresAt: now + 900_000 }
    const raw = JSON.stringify({ code_url: 'weixin://wxpay/bizpayurl?pr=fixture' })
    const cases: (typeof fetch)[] = [
      async () => new Response(raw),
      async () => new Response(raw, { headers: headers(raw, String(now / 1000 - 301)) }),
      async () => new Response(raw, { headers: headers(raw, String(now / 1000), 'UNKNOWN') }),
      async () => new Response(raw + ' ', { headers: headers(raw) }),
      async () => response({ code_url: 'https://example.com/fake' }),
      async () => response({ code: 'OUT_TRADE_NO_USED' }, 403),
      neverFetch,
    ]
    for (const fetcher of cases) expect(await new NativeProtocol(c, fetcher, () => now).create(payload)).toEqual({ kind: 'uncertain' })
  })

  it('queries the same merchant order; only matching Native SUCCESS yields payment evidence', async () => {
    const fetcher: typeof fetch = async (input, init) => {
      expect(String(input)).toBe('https://api.mch.weixin.qq.com/v3/pay/transactions/out-trade-no/' + order.outTradeNo + '?mchid=' + c.mchid)
      expect(init?.method).toBe('GET')
      expect(init?.body).toBeUndefined()
      return response(transaction)
    }
    const expected = { outTradeNo: order.outTradeNo, transactionId: transaction.transaction_id, amountCents: 18000, paidAt: now }
    expect(await new NativeProtocol(c, fetcher, () => now).query(order)).toEqual({ kind: 'paid', evidence: expected })
    for (const data of [{ ...transaction, mchid: '1900000002' }, { ...transaction, appid: 'wxother' },
      { ...transaction, out_trade_no: stableNativeTradeNo(randomUUID()) }, { ...transaction, trade_type: 'JSAPI' },
      { ...transaction, amount: { total: 1, currency: 'CNY' } }]) {
      expect(await new NativeProtocol(c, async () => response(data), () => now).query(order)).toEqual({ kind: 'uncertain' })
    }
    expect(await new NativeProtocol(c, async () => response({ ...transaction, trade_state: 'NOTPAY' }), () => now).query(order)).toEqual({ kind: 'pending', state: 'NOTPAY' })
  })

  it('verifies original callback bytes then decrypts and binds payment to the stored order', () => {
    const protocol = new NativeProtocol(c, neverFetch, () => now)
    const raw = notification(transaction)
    expect(protocol.notification(Buffer.from(raw), headers(raw), order)).toEqual({
      eventId: 'EV-fixture', evidence: { outTradeNo: order.outTradeNo, transactionId: transaction.transaction_id, amountCents: 18000, paidAt: now },
    })
    expect(protocol.notification(Buffer.from(raw + ' '), headers(raw), order)).toBeNull()
    expect(protocol.notification(Buffer.from(raw), headers(raw), { ...order, amountCents: 1 })).toBeNull()
    expect(protocol.notification(Buffer.from(raw), headers(raw, String(now / 1000 - 301)), order)).toBeNull()
    expect(protocol.notification(Buffer.from(raw), headers(raw, String(now / 1000), 'UNKNOWN'), order)).toBeNull()
    const wrongKey = notification(transaction, randomBytes(32))
    expect(protocol.notification(Buffer.from(wrongKey), headers(wrongKey), order)).toBeNull()
    const wrongMerchant = notification({ ...transaction, mchid: '1900000002' })
    expect(protocol.notification(Buffer.from(wrongMerchant), headers(wrongMerchant), order)).toBeNull()
  })
})
