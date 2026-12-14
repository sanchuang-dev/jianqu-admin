import { createHash } from 'node:crypto'
import { SignJWT } from 'jose'
import { deviceLicenseClaimsSchema, deviceLicenseMaxAgeMs, deviceLicenseIssuer, deviceLicenseAudience, deviceLicenseType, type ServerErrorCode } from '@starter/contracts'
import type { Database } from '../db/client.js'
import type { Config } from '../config.js'
import { admissionSnapshot } from './identity-service.js'


// Domain separation: this digest is not a bearer or the database token hash.
export function licenseCredentialBinding(token: string) {
  return createHash('sha256').update('jianqu-lease-v1:' + token).digest('hex')
}

const deny = (code: ServerErrorCode) => ({ ok: false, code } as const)
export async function issueDeviceLicense(db: Database, config: Config, token: string, nonce: string) {
  if (!config.deviceBinding || !config.devicePairingKey) return deny('not_found')
  const result = await admissionSnapshot(db, config.deviceBinding, token)
  if (!result.ok) return result
  const { snapshot, installationId, credentialIssuedAt, deviceUpdatedAt } = result.value
  if (snapshot.serverTime < Math.max(credentialIssuedAt, deviceUpdatedAt)) return deny('device_license_unavailable')
  if (snapshot.accessState !== 'ACTIVE') return { ok: true, value: { admission: snapshot, nonce, license: null } } as const
  const signing = config.deviceLicenseSigningKey
  if (!signing || snapshot.leaseExpiresAt === null) return deny('device_license_unavailable')
  // NumericDate is whole seconds; round down the expiry so it cannot exceed
  // the actual lease or 24h. A sub-second remainder cannot mint a usable JWT.
  const exp = Math.floor(Math.min(snapshot.serverTime + deviceLicenseMaxAgeMs, snapshot.leaseExpiresAt) / 1000)
  if (exp * 1000 <= snapshot.serverTime) return deny('device_license_unavailable')
  const claims = deviceLicenseClaimsSchema.parse({
    iss: deviceLicenseIssuer, aud: deviceLicenseAudience, sub: snapshot.deviceId,
    installationId, environment: snapshot.environment, credentialBinding: licenseCredentialBinding(token),
    nonce, revision: snapshot.revision, serverTime: snapshot.serverTime,
    leaseExpiresAt: snapshot.leaseExpiresAt, iat: Math.floor(snapshot.serverTime / 1000), exp,
  })
  const license = await new SignJWT(claims)
    .setProtectedHeader({ alg: 'ES256', typ: deviceLicenseType, kid: signing.kid })
    .sign(signing.key)
  return { ok: true, value: { admission: snapshot, nonce, license } } as const
}
