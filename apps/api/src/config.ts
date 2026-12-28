import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { z } from 'zod'
import { readFileSync } from 'node:fs'
import { loadVoiceConfig } from './voice/config.js'
import { loadLicenseSigningKey } from './devices/license-key.js'
import { loadNativeCredentials } from './wechat-pay/credentials.js'
const ports = z.object({ api: z.number().int().min(1).max(65535), admin: z.number().int().min(1).max(65535), web: z.number().int().min(1).max(65535).optional() }).parse(JSON.parse(readFileSync(new URL('../../../dev-ports.json', import.meta.url), 'utf8')))

const envSchema = z.object({
  LLM_KEY_FILE: z.string().min(1).optional(),
  COMPUTE_HOME: z.literal('/srv/bcm/compute/client').optional(),
  BUILD_ID: z.string().regex(/^[a-zA-Z0-9._-]{1,128}$/).optional(),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(ports.api),
  HOST: z.enum(['127.0.0.1', '0.0.0.0']).default('127.0.0.1'),
  DATABASE_PATH: z.string().min(1).optional(),
  TRUSTED_ORIGINS: z.string().optional(),
  DEVICE_API_ENV: z.enum(['TEST','PROD']).optional(),
  DEVICE_DB_ID: z.uuid().optional(),
  DEVICE_PAIRING_KEY: z.string().regex(/^[a-fA-F0-9]{64}$/).optional(),
  VOICE_CONFIG_FILE: z.string().min(1).optional(),
  DEVICE_LICENSE_PRIVATE_KEY_FILE: z.string().min(1).optional(),
  SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(168).default(24),
  RENTAL_WECHAT_MANAGED: z.enum(['0', '1']).default('0'),
  RENTAL_WECHAT_NATIVE_ENABLED: z.enum(['0', '1']).default('0'),
  RENTAL_WECHAT_CANDIDATE_KEY_FILE: z.string().min(1).optional(),
  RENTAL_WECHAT_NATIVE_CONFIG_FILE: z.string().min(1).optional(),
  RENTAL_TEST_SIMULATED: z.enum(['0', '1']).default('0'),
  RENTAL_ORDER_TTL_MINUTES: z.coerce.number().int().min(1).max(60).default(15),
  APP_OPS_BUILD_TOOLS_DIR: z.string().min(1).optional(),
  APP_OPS_JAVA_PATH: z.string().min(1).optional(),
  APP_OPS_STORAGE_DIR: z.string().min(1).optional(),
  APP_OPS_LAUNCHER_SIGNER_SHA256: z.string().regex(/^[a-fA-F0-9]{64}$/).transform(value => value.toLowerCase()).optional(),
})
export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const parsed = envSchema.parse(env)
  const production = parsed.NODE_ENV === 'production'
  const origins = (parsed.TRUSTED_ORIGINS ?? (production ? '' : [ports.admin, ...(ports.web === undefined ? [] : [ports.web])].map(port => 'http://127.0.0.1:' + port).join(','))).split(',').map(x => x.trim())
  if (!origins.length || origins.some(value => {
    try { const url = new URL(value); return url.origin !== value || !['http:', 'https:'].includes(url.protocol) || (production && url.protocol !== 'https:') }
    catch { return true }
  })) throw new Error('Invalid TRUSTED_ORIGINS')
  if (!production && parsed.HOST !== '127.0.0.1') throw new Error('Local API must use loopback')
  if (production && !parsed.DATABASE_PATH) throw new Error('Production DATABASE_PATH is required')
  if (parsed.DATABASE_PATH && !isAbsolute(parsed.DATABASE_PATH)) throw new Error('DATABASE_PATH must be absolute')
  const defaultPath = fileURLToPath(new URL('../../../.data/starter.sqlite', import.meta.url))
  const path = parsed.DATABASE_PATH ?? defaultPath
  const appOpsStorageDir = parsed.APP_OPS_STORAGE_DIR ?? join(dirname(path), 'app-ops')
  if (!isAbsolute(appOpsStorageDir)) throw new Error('APP_OPS_STORAGE_DIR must be absolute')
  const appOpsBuildToolsDir = parsed.APP_OPS_BUILD_TOOLS_DIR ?? null
  const appOpsJavaPath = parsed.APP_OPS_JAVA_PATH ?? null
  if (Boolean(appOpsBuildToolsDir) !== Boolean(appOpsJavaPath) || (appOpsBuildToolsDir && !isAbsolute(appOpsBuildToolsDir)) || (appOpsJavaPath && !isAbsolute(appOpsJavaPath))) throw new Error('APK tools require two absolute paths')
  const canonical = (value: string) => process.platform === 'win32' ? resolve(value).toLowerCase() : resolve(value)
  if (Boolean(parsed.DEVICE_API_ENV) !== Boolean(parsed.DEVICE_DB_ID)) throw new Error('DEVICE_API_ENV and DEVICE_DB_ID must be configured together')
  if (parsed.DEVICE_API_ENV && (!parsed.DATABASE_PATH || canonical(path) === canonical(defaultPath) || parsed.NODE_ENV === 'development' || (parsed.DEVICE_API_ENV === 'PROD' && !production))) {
    throw new Error('Device deployment requires a dedicated absolute database and compatible runtime environment')
  }
  const deviceBinding = parsed.DEVICE_API_ENV && parsed.DEVICE_DB_ID ? { environment: parsed.DEVICE_API_ENV, deploymentId: parsed.DEVICE_DB_ID } : null
  if (parsed.DEVICE_PAIRING_KEY && !deviceBinding) throw new Error('Device pairing requires database binding')
  if (parsed.RENTAL_TEST_SIMULATED === '1' && deviceBinding?.environment !== 'TEST') throw new Error('Simulated rental payments require an isolated TEST deployment')
  if (parsed.RENTAL_WECHAT_NATIVE_CONFIG_FILE && (!deviceBinding || !production || parsed.RENTAL_TEST_SIMULATED === '1')) throw new Error('Native payment credentials require a dedicated non-simulated deployment')
  const managedNative = parsed.RENTAL_WECHAT_MANAGED === '1'
  if (managedNative && (!deviceBinding || !production || parsed.RENTAL_TEST_SIMULATED === '1' || parsed.RENTAL_WECHAT_NATIVE_CONFIG_FILE)) throw new Error('Managed Native requires a dedicated non-simulated production-mode deployment without legacy file configuration')
  const nativeCredentials = parsed.RENTAL_WECHAT_NATIVE_CONFIG_FILE ? loadNativeCredentials(parsed.RENTAL_WECHAT_NATIVE_CONFIG_FILE) : null
  const nativeEnabled = parsed.RENTAL_WECHAT_NATIVE_ENABLED === '1'
  if (nativeEnabled && !nativeCredentials && !managedNative) throw new Error('Native payment enablement requires merchant credentials')
  const devicePairingKey = parsed.DEVICE_PAIRING_KEY ?? null
  if (parsed.DEVICE_LICENSE_PRIVATE_KEY_FILE && (!deviceBinding || !devicePairingKey)) throw new Error('Device license signing requires bound device pairing')
  const deviceLicenseSigningKey = parsed.DEVICE_LICENSE_PRIVATE_KEY_FILE ? loadLicenseSigningKey(parsed.DEVICE_LICENSE_PRIVATE_KEY_FILE) : null
  const metadata = z.object({ version: z.string().optional() }).parse(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')))
  const launcherPackage = deviceBinding ? (deviceBinding.environment === 'TEST' ? 'cn.sanchuang.jianqu.test' : 'cn.sanchuang.jianqu') : null
  if (parsed.COMPUTE_HOME && (!production || deviceBinding?.environment !== 'TEST' ||
    parsed.HOST !== '127.0.0.1' || path !== '/srv/bcm/data/app.sqlite' ||
    origins.length !== 1 || origins[0] !== 'https://bcm-admin.proto.3cgroup.cn')) {
    throw Error('Compute requires the dedicated Proto TEST deployment')
  }
  const voice = parsed.VOICE_CONFIG_FILE ? loadVoiceConfig(parsed.VOICE_CONFIG_FILE, devicePairingKey ? deviceBinding?.environment : undefined) : null
  let llmKey: Buffer | undefined
  if (parsed.LLM_KEY_FILE) {
    if (!deviceBinding || !devicePairingKey || !isAbsolute(parsed.LLM_KEY_FILE)) throw new Error('LLM requires a bound deployment and absolute key file')
    const hex = readFileSync(parsed.LLM_KEY_FILE, 'utf8').trim()
    if (!/^[a-f0-9]{64}$/i.test(hex) || hex.toLowerCase() === devicePairingKey.toLowerCase()) throw new Error('Invalid independent LLM key')
    llmKey = Buffer.from(hex, 'hex')
  }
  return { llmKey, computeHome: parsed.COMPUTE_HOME, voice, deviceBinding, devicePairingKey, deviceLicenseSigningKey, managedNative, candidateKeyFile: parsed.RENTAL_WECHAT_CANDIDATE_KEY_FILE ?? null, nativeCredentials, nativeEnabled, environment: parsed.NODE_ENV, appVersion: metadata.version ?? '未设置', buildId: parsed.BUILD_ID ?? null, host: parsed.HOST, port: parsed.PORT, secure: production, trustedOrigins: origins, databaseUrl: pathToFileURL(path).href, databasePath: path, sessionTtlMs: parsed.SESSION_TTL_HOURS * 3600000, rentalTestSimulated: parsed.RENTAL_TEST_SIMULATED === '1', rentalOrderTtlMs: parsed.RENTAL_ORDER_TTL_MINUTES * 60000, appOpsStorageDir, appOpsBuildToolsDir, appOpsJavaPath, launcherPackage, launcherSignerSha256: parsed.APP_OPS_LAUNCHER_SIGNER_SHA256 ?? null }
}
export type Config = ReturnType<typeof loadConfig>
