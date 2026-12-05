import { createPrivateKey, createPublicKey, type KeyObject } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { z } from 'zod'
import { NativeProtocol, type NativeCredentials } from './native-protocol.js'

// Deployment-provided files only. No fallback to the working tree, environment
// embedded PEM, a second application or test material.
const credentialFile = z.object({
  appId: z.string().regex(/^wx[A-Za-z0-9]+$/),
  mchid: z.string().regex(/^[0-9]{6,32}$/),
  merchantSerial: z.string().regex(/^[0-9A-Fa-f]{1,128}$/),
  merchantPrivateKeyPath: z.string().min(1),
  apiV3KeyPath: z.string().min(1),
  trust: z.array(z.object({ serial: z.string().regex(/^[A-Za-z0-9_]{1,128}$/), publicKeyPath: z.string().min(1) }).strict()).min(1).max(8),
  notifyUrl: z.string().url(),
}).strict()

function readProtected(path: string, maxBytes: number, secret = true) {
  if (!isAbsolute(path)) throw new Error('Absolute WeChat credential file required')
  const stat = statSync(path)
  if (!stat.isFile() || stat.size < 1 || stat.size > maxBytes) throw new Error('Invalid WeChat credential file')
  if (secret && process.platform !== 'win32' && (stat.mode & 0o077) !== 0) throw new Error('WeChat credential file must be private')
  return readFileSync(path)
}

export function loadNativeCredentials(path: string): NativeCredentials {
  // Never let errors from parsers, filesystem or crypto reveal secrets or paths
  // in startup logs. Credential failures stop startup rather than enabling mock.
  try {
    const data = credentialFile.parse(JSON.parse(readProtected(path, 32_768).toString('utf8')))
    const notifyUrl = new URL(data.notifyUrl)
    if (notifyUrl.protocol !== 'https:' || notifyUrl.pathname !== '/api/payments/wechat/notify' ||
        notifyUrl.username || notifyUrl.password || notifyUrl.search || notifyUrl.hash) throw new Error('Invalid callback')
    const privateKey = createPrivateKey(readProtected(data.merchantPrivateKeyPath, 16_384))
    const apiV3Key = readProtected(data.apiV3KeyPath, 32)
    if (privateKey.asymmetricKeyType !== 'rsa' || (privateKey.asymmetricKeyDetails?.modulusLength ?? 0) < 2048 || apiV3Key.length !== 32) throw new Error('Invalid key')
    const trust = new Map<string, KeyObject>()
    for (const item of data.trust) {
      if (trust.has(item.serial)) throw new Error('Duplicate trust anchor')
      const key = createPublicKey(readProtected(item.publicKeyPath, 16_384, false))
      if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) throw new Error('Invalid trust anchor')
      trust.set(item.serial, key)
    }
    const credentials: NativeCredentials = {
      appId: data.appId, mchid: data.mchid, merchantSerial: data.merchantSerial,
      merchantPrivateKey: privateKey, apiV3Key, trust, notifyUrl: data.notifyUrl,
    }
    // Validate protocol constraints without a single network request.
    new NativeProtocol(credentials)
    return credentials
  } catch { throw new Error('Invalid WeChat Native credential configuration') }
}
