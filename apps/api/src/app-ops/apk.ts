import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { access, readFile, stat } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import type { Config } from '../config.js'

export const MAX_APK_BYTES = 268435456
export const MAX_VERSION_CODE = 2100000000

export class ApkValidationError extends Error {
  constructor(readonly reason: string) { super(reason); this.name = 'ApkValidationError' }
}
export class ApkToolsUnavailable extends Error {}

export type ApkMetadata = {
  packageName: string
  versionCode: number
  versionName: string
  minSdk: number
  sizeBytes: number
  sha256: string
  signerSha256: string
  abis: string[]
}

const execute = promisify(execFile)
const options = { timeout: 60_000, maxBuffer: 2 * 1024 * 1024, windowsHide: true, encoding: 'utf8' as const }
function invalid(reason: string): never { throw new ApkValidationError(reason) }
function missingTool(error: unknown): boolean {
  return ['ENOENT', 'EACCES', 'EPERM'].includes(String((error as NodeJS.ErrnoException).code))
}
async function tool(executable: string, args: string[]) {
  try {
    return (await execute(executable, args, options)).stdout
  } catch (error) {
    if (missingTool(error)) throw new ApkToolsUnavailable('APK validation tool unavailable')
    return invalid('official APK tool rejected input')
  }
}
async function noRotation(java: string, jar: string, path: string) {
  try {
    await execute(java, ['-jar', jar, 'lineage', '--in', path, '--print-certs'], options)
  } catch (error) {
    if (missingTool(error)) throw new ApkToolsUnavailable('APK validation tool unavailable')
    const result = error as { code?: number; stdout?: string; stderr?: string }
    // Pinned apksigner 35.0.0 explicitly reports absence of a lineage.
    if (result.code === 1 && (result.stdout + '\n' + result.stderr).includes('The provided APK does not contain a valid lineage.')) return
    return invalid('could not establish absence of signing lineage')
  }
  return invalid('signing rotation is unsupported')
}

export async function inspectApk(path: string, config: Config): Promise<ApkMetadata> {
  const info = await stat(path)
  if (!info.isFile() || info.size < 22 || info.size > MAX_APK_BYTES) return invalid('invalid APK file size')
  if (!config.appOpsBuildToolsDir || !config.appOpsJavaPath) throw new ApkToolsUnavailable('APK tools not configured')
  const aapt = join(config.appOpsBuildToolsDir, process.platform === 'win32' ? 'aapt2.exe' : 'aapt2')
  const jar = join(config.appOpsBuildToolsDir, 'lib', 'apksigner.jar')
  const java = config.appOpsJavaPath
  try {
    await Promise.all([access(java), access(aapt), access(jar)])
    const version = await readFile(join(config.appOpsBuildToolsDir, 'source.properties'), 'utf8')
    if (!/^Pkg\.Revision=35\.0\.0\s*$/m.test(version)) throw new Error('Unexpected Build Tools revision')
  } catch { throw new ApkToolsUnavailable('Pinned Android APK tools unavailable') }
  // Never execute user-provided filenames through a shell; paths are server-generated.
  const badging = await tool(aapt, ['dump', 'badging', path])
  const manifest = await tool(aapt, ['dump', 'xmltree', path, '--file', 'AndroidManifest.xml'])
  const pkg = /^package: name='([A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+)' versionCode='(\d+)' versionName='([^'\r\n]+)'(.*)$/m.exec(badging)
  if (!pkg || [...badging.matchAll(/^package:/gm)].length !== 1 || pkg[1]!.length > 255 || pkg[3]!.length > 160) return invalid('invalid package metadata')
  const versionCode = Number(pkg[2])
  if (!Number.isSafeInteger(versionCode) || versionCode < 1 || versionCode > MAX_VERSION_CODE) return invalid('invalid versionCode')
  if (/\bsplit=/.test(pkg[4]!) || /^\s*E: uses-split\b/m.test(manifest) ||
      /^\s*A: (?:\S*:)?(?:split|isSplitRequired|versionCodeMajor)(?:\([^)]*\))?=/m.test(manifest)) return invalid('split or extended version code is unsupported')
  if (/^testOnly=/m.test(badging) || /^\s*A: \S*:testOnly(?:\([^)]*\))?=(?!false\s*$)/m.test(manifest)) return invalid('testOnly APK is unsupported')
  const minLine = /^minSdkVersion:'(\d+)'/m.exec(badging)
  if (!minLine && /^minSdkVersion:/m.test(badging)) return invalid('invalid minSdk')
  const minSdk = minLine ? Number(minLine[1]) : 1
  if (!Number.isSafeInteger(minSdk) || minSdk < 1) return invalid('invalid minSdk')
  const verified = await tool(java, ['-jar', jar, 'verify', '--min-sdk-version', String(Math.max(30, minSdk)), '--verbose', '--print-certs', path])
  const signer = /^Signer #1 certificate SHA-256 digest: ([0-9a-f]{64})\s*$/m.exec(verified)
  if ([...verified.matchAll(/^Number of signers:/gm)].length !== 1 || [...verified.matchAll(/^Signer #\d+ certificate SHA-256 digest:/gm)].length !== 1 || !/^Number of signers: 1\s*$/m.test(verified) || !signer ||
      !/^Verified using v[23] scheme .*: true\s*$/m.test(verified) ||
      /^Verified using v3\.1 scheme .*: true\s*$/m.test(verified)) return invalid('unsupported signing scheme or signer count')
  await noRotation(java, jar, path)
  const abiLine = /^native-code:\s*(.*)$/m.exec(badging)
  const abis = [...new Set([...((abiLine?.[1] ?? '').matchAll(/'([A-Za-z0-9_-]{1,32})'/g))].map(match => match[1]!))].sort()
  if (abis.length > 16 || (abiLine && !abis.length)) return invalid('invalid native ABI')
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return { packageName: pkg[1]!, versionCode, versionName: pkg[3]!, minSdk, sizeBytes: info.size, sha256: hash.digest('hex'), signerSha256: signer[1]!, abis }
}
