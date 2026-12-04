import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
const options = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }
function derive(password: string, salt: string) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 64, options, (error, key) => error ? reject(error) : resolve(key))
  })
}
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex')
export const csrfFor = (token: string) => hashToken('csrf:v1:' + token)
export const randomToken = () => randomBytes(32).toString('hex')
export async function hashPassword(password: string) {
  const salt = randomBytes(16).toString('hex')
  const key = await derive(password, salt)
  return 'scrypt-v1:' + salt + ':' + key.toString('hex')
}
const dummy = 'scrypt-v1:' + '0'.repeat(32) + ':' + '0'.repeat(128)
export async function verifyPassword(password: string, stored?: string) {
  const [version, salt, hash] = (stored ?? dummy).split(':')
  if (version !== 'scrypt-v1' || !salt || !hash || !/^[a-f0-9]{32}$/.test(salt) || !/^[a-f0-9]{128}$/.test(hash)) throw new Error('Invalid password hash')
  const actual = await derive(password, salt)
  return timingSafeEqual(actual, Buffer.from(hash, 'hex')) && stored !== undefined
}
export function equalToken(a: string, b: string) {
  return /^[a-f0-9]{64}$/.test(a) && /^[a-f0-9]{64}$/.test(b) && timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'))
}
