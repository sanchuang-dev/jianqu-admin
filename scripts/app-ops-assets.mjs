import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { copyFile, lstat, mkdir, readFile, realpath, statfs, writeFile } from 'node:fs/promises'
import { isAbsolute, join, resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'

// The existing DB backup remains the source of truth. The asset companion is
// made only after all writers stop, from the exact snapshot's version rows.
const [command, releaseArg, bundleArg] = process.argv.slice(2)
assert(['capacity', 'backup', 'verify', 'verify-live'].includes(command), 'Expected capacity / backup / verify / verify-live')
assert(isAbsolute(releaseArg ?? '') && isAbsolute(bundleArg ?? ''), 'Use absolute release and backup paths')
const root = resolve(releaseArg)
const bundle = resolve(bundleArg)
const { loadConfig } = await import(pathToFileURL(join(root, 'apps/api/dist/config.js')).href)
const { appOpsAssetPath } = await import(pathToFileURL(join(root, 'apps/api/dist/app-ops/storage.js')).href)
const config = loadConfig()
assert(config.deviceBinding, 'Dedicated device environment required')
const environment = config.deviceBinding.environment
const companion = { ...config, appOpsStorageDir: join(bundle, 'app-ops') }
const dbPath = join(bundle, 'database.sqlite')
const manifestPath = join(bundle, 'app-ops-assets.json')
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i

async function directory(path) {
  assert((await lstat(path)).isDirectory(), 'Expected ordinary directory')
}
async function fileDigest(path) {
  const info = await lstat(path)
  assert(info.isFile() && info.nlink === 1, 'Expected ordinary unlinked file')
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return { bytes: info.size, sha256: hash.digest('hex') }
}
async function checkAsset(storage, row) {
  const path = appOpsAssetPath(storage, row.appId, row.versionId)
  const storageRoot = resolve(storage.appOpsStorageDir)
  assert(path.startsWith(storageRoot + sep))
  await directory(storageRoot)
  await directory(join(storageRoot, environment))
  await directory(join(storageRoot, environment, row.appId))
  assert.equal(await realpath(path), join(await realpath(storageRoot), environment, row.appId, row.versionId + '.apk'))
  const actual = await fileDigest(path)
  assert.deepEqual(actual, { bytes: row.bytes, sha256: row.sha256 }, 'APK asset checksum/length mismatch')
  return path
}
await directory(bundle)
const dbManifest = JSON.parse(await readFile(join(bundle, 'manifest.json'), 'utf8'))
const dbDigest = await fileDigest(dbPath)
assert.deepEqual(dbDigest, { bytes: dbManifest.bytes, sha256: dbManifest.sha256 }, 'Database snapshot checksum mismatch')
const db = new DatabaseSync(dbPath, { readOnly: true })
let rows
try {
  const binding = db.prepare('SELECT environment,deployment_id FROM device_database_binding WHERE singleton=1').get()
  assert.equal(binding?.environment, environment)
  assert.equal(binding?.deployment_id, config.deviceBinding.deploymentId, 'Snapshot belongs to another deployment')
  rows = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='app_ops_versions'").get()
    ? db.prepare('SELECT app_id AS appId,id AS versionId,size_bytes AS bytes,sha256 FROM app_ops_versions ORDER BY app_id,id').all().map(row => ({...row}))
    : []
} finally { db.close() }
for (const row of rows) {
  assert(uuid.test(row.appId) && uuid.test(row.versionId))
  assert(Number.isSafeInteger(row.bytes) && row.bytes > 0 && /^[a-f0-9]{64}$/.test(row.sha256))
}
const expected = { format: 1, environment, databaseSha256: dbDigest.sha256, assets: rows }
if (command === 'capacity') {
  assert.equal(environment, 'TEST')
  const { bavail, bsize } = await statfs(bundle, { bigint: true })
  assert(bsize > 0n && bavail >= 0n)
  const allocated = bytes => ((BigInt(bytes) + bsize - 1n) / bsize) * bsize
  const apkBytes = rows.reduce((total, row) => total + allocated(row.bytes), 0n)
  const free = bavail * bsize
  const mib = 1024n * 1024n
  const needed = allocated(dbDigest.bytes) + apkBytes + 512n * mib
  console.log('BCM_TEST_BACKUP_FREE_MIB=' + (free / mib) +
    ' REQUIRED_MIB=' + ((needed + mib - 1n) / mib) + ' APK_MIB=' + ((apkBytes + mib - 1n) / mib))
  assert(free >= needed, 'Insufficient TEST backup space. Current API kept running.')
} else if (command === 'backup') {
  // Never overwrite a partial or complete companion. On failure no completion
  // marker is written, and the existing database snapshot is retained.
  await mkdir(companion.appOpsStorageDir, { mode: 0o700 })
  await mkdir(join(companion.appOpsStorageDir, environment), { mode: 0o700 })
  for (const row of rows) {
    const source = await checkAsset(config, row)
    await mkdir(join(companion.appOpsStorageDir, environment, row.appId), { mode: 0o700, recursive: true })
    const target = appOpsAssetPath(companion, row.appId, row.versionId)
    await copyFile(source, target, constants.COPYFILE_EXCL)
    await checkAsset(companion, row)
  }
  await writeFile(manifestPath, JSON.stringify(expected, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
} else {
  assert.deepEqual(JSON.parse(await readFile(manifestPath, 'utf8')), expected, 'Asset companion belongs to another snapshot')
  for (const row of rows) await checkAsset(command === 'verify' ? companion : config, row)
}
console.log('BCM_APP_OPS_ASSETS_' + command.toUpperCase().replace('-', '_') + '=PASS COUNT=' + rows.length)
