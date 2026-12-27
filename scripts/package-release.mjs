import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const [target, sha] = process.argv.slice(2)
assert(target && /^[a-f0-9]{40}$/.test(sha ?? ''), 'Expected release directory and full source SHA')
assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(), sha)
const bundle = resolve(target)
assert.notEqual(bundle, resolve(root), 'Release directory must not be the project root')
const api = join(bundle, 'apps/api')
assert(existsSync(join(api, 'node_modules/@starter/contracts/dist/index.js')), 'Deploy the built API production dependency graph first')
const version = JSON.parse(readFileSync(join(root, 'apps/api/package.json'), 'utf8')).version
assert.equal(JSON.parse(readFileSync(join(api, 'package.json'), 'utf8')).version, version)
assert.match(version, /^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/)
for (const name of ['dist/index.js', 'dist/cli.js', 'dist/db-maintenance.js', 'db/migrations/meta/_journal.json']) {
  assert(existsSync(join(api, name)), 'Missing packaged runtime file: ' + name)
}
// pnpm deploy can copy package sources, scripts and tests; only ship runtime files.
for (const name of readdirSync(api)) {
  if (!['dist', 'db', 'node_modules', 'package.json'].includes(name)) rmSync(join(api, name), { recursive: true, force: true })
}
for (const name of readdirSync(join(api, 'db'))) {
  if (name !== 'migrations') rmSync(join(api, 'db', name), { recursive: true, force: true })
}
const admin = join(bundle, 'apps/admin/dist')
assert(!existsSync(admin), 'Use a fresh release directory')
mkdirSync(admin, { recursive: true })
cpSync(join(root, 'apps/admin/dist'), admin, { recursive: true })
assert(existsSync(join(admin, 'index.html')))
cpSync(join(root, 'dev-ports.json'), join(bundle, 'dev-ports.json'))
const metadata = { version, sourceSha: sha, nodeVersion: process.version, platform: process.platform, architecture: process.arch }
const json = JSON.stringify(metadata, null, 2) + '\n'
writeFileSync(join(bundle, 'release-meta.json'), json)
writeFileSync(join(admin, 'build-meta.json'), json)
const verification = join(bundle, 'verification')
mkdirSync(join(verification, 'apk'), { recursive: true })
for (const name of ['verify-release.mjs', 'app-ops-assets.mjs', 'verify-compute.mjs',
  'compute-resident.mjs', 'compute-cloud.mjs', 'compute-trial.mjs', 'compute-mixed.mjs']) {
  cpSync(join(root, 'scripts', name), join(verification, name))
}
// Existing inert, test-signed samples only; never ship signing keys or app test suites.
for (const name of ['valid-third-party.apk', 'broken.apk']) {
  cpSync(join(root, 'apps/api/test/fixtures/apk', name), join(verification, 'apk', name))
}
console.log('RELEASE_PACKAGE_SHA=' + sha + ' VERSION=' + version)
