import { createHash, createPrivateKey, createPublicKey, type KeyObject } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'

export type LicenseSigningKey = { key: KeyObject; kid: string }
export function loadLicenseSigningKey(file: string): LicenseSigningKey {
  if (!isAbsolute(file)) throw new Error('DEVICE_LICENSE_PRIVATE_KEY_FILE must be absolute')
  try {
    const key = createPrivateKey(readFileSync(file))
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new Error('invalid key')
    const publicDer = createPublicKey(key).export({ type: 'spki', format: 'der' })
    return { key, kid: createHash('sha256').update(publicDer).digest('base64url') }
  } catch { throw new Error('Device license signing key must be a readable P-256 private key') }
}

