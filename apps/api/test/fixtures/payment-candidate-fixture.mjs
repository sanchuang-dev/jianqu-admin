// Test-only self-signed RSA certificate generated in-process; no real credentials.
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto'
const asn = (tag, ...parts) => {
  const body = Buffer.concat(parts)
  let length = Buffer.from([body.length])
  if (body.length >= 128) {
    const bytes = []
    for (let n = body.length; n; n >>= 8) bytes.unshift(n & 255)
    length = Buffer.from([128 | bytes.length, ...bytes])
  }
  return Buffer.concat([Buffer.from([tag]), length, body])
}
const seq = (...parts) => asn(0x30, ...parts)
const oid = hex => asn(6, Buffer.from(hex, 'hex'))
const algorithm = seq(oid('2a864886f70d01010b'), asn(5))
const name = seq(asn(0x31, seq(oid('550403'), asn(0x0c, Buffer.from('TEST-only merchant')))))
const time = ms => asn(0x17, Buffer.from(new Date(ms).toISOString().slice(2,19).replace(/[-:T]/g, '') + 'Z'))
export function candidateFixture({ expired = false } = {}) {
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const platform = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const now = Date.now()
  const tbs = seq(asn(0xa0, asn(2, Buffer.from([2]))), asn(2, Buffer.from([1, 35, 69])), algorithm, name,
    seq(time(now - 3 * 86400000), time(now + (expired ? -1 : 1) * 86400000)), name,
    pair.publicKey.export({ type: 'spki', format: 'der' }))
  const cert = seq(tbs, algorithm, asn(3, Buffer.from([0]), sign('sha256', tbs, pair.privateKey)))
  const pem = '-----BEGIN CERTIFICATE-----\n' + cert.toString('base64').match(/.{1,64}/g).join('\n') + '\n-----END CERTIFICATE-----\n'
  return {
    baseVersion: null, mchid: '1900000001', appId: 'wxfixture123', merchantCertificate: pem,
    merchantPrivateKey: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }),
    apiV3Key: randomBytes(16).toString('hex'), trustMode: 'public_key', trustId: 'PUB_KEY_ID_FIXTURE',
    trustPem: platform.publicKey.export({ type: 'spki', format: 'pem' }),
  }
}
