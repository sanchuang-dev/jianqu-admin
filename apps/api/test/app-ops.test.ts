import { afterEach, describe, expect, it } from 'vitest'
import { copyFile, mkdir, mkdtemp, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'
import { createClient, type Client } from '@libsql/client'
import { migrate } from 'drizzle-orm/libsql/migrator'
import { serve } from '@hono/node-server'
import { sessionSchema, appOpsAppSchema, appOpsAppListSchema, appOpsVersionSchema, appOpsVersionListSchema, auditListSchema } from '@starter/contracts'
import { createApp } from '../src/app.js'
import { bootstrapAdmin } from '../src/auth/bootstrap.js'
import { loadConfig } from '../src/config.js'
import { databaseFor, openDatabase } from '../src/db/client.js'

const fixtures = fileURLToPath(new URL('./fixtures/apk/', import.meta.url))
const signerA = '8cf874a66d261d97c8ce64dbc1afc82ce06aea29ecec2248a43340e2412bbe99'
const launcherPackage = 'cn.sanchuang.jianqu.test'

describe('APP-OPS-03 app asset registry on real SQLite and HTTP', () => {
  let client: Client | undefined
  let server: ReturnType<typeof serve> | undefined
  afterEach(async () => {
    if (server) {
      const active = server
      server = undefined
      const { promise, resolve, reject } = Promise.withResolvers<void>()
      active.close(error => error ? reject(error) : resolve())
      await promise
    }
    client?.close()
    client = undefined
  })

  async function setup(toolsEnabled = true) {
    const root = process.env.STARTER_TEST_DIR
    if (!root) throw new Error('Run via isolated runner')
    const dir = await mkdtemp(join(root, 'app-ops-'))
    const config = loadConfig({
      NODE_ENV: 'test',
      DATABASE_PATH: join(dir, 'test.sqlite'),
      DEVICE_API_ENV: 'TEST',
      DEVICE_DB_ID: randomUUID(),
      APP_OPS_LAUNCHER_SIGNER_SHA256: signerA,
      APP_OPS_BUILD_TOOLS_DIR: toolsEnabled ? process.env.APP_OPS_BUILD_TOOLS_DIR : undefined,
      APP_OPS_JAVA_PATH: toolsEnabled ? process.env.APP_OPS_JAVA_PATH : undefined,
    })
    client = await openDatabase(config)
    const password = 'test-only-' + randomUUID()
    await bootstrapAdmin(databaseFor(client), { username: 'appops-admin', password })
    const app = createApp(client, config)
    const listening = Promise.withResolvers<number>()
    server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 }, info => listening.resolve(info.port))
    const port = await listening.promise
    const base = 'http://127.0.0.1:' + port
    const request = (path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) => fetch(base + path, {
      method,
      headers: { origin: config.trustedOrigins[0]!, connection: 'close', ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    async function login(username: string) {
      const response = await request('/auth/login', 'POST', { username, password })
      expect(response.status).toBe(200)
      return { cookie: response.headers.get('set-cookie')!.split(';')[0]!, 'x-csrf-token': sessionSchema.parse(await response.json()).csrfToken }
    }
    const auth = await login('appops-admin')
    const account = await request('/accounts', 'POST', { username: 'appops-operator', password, role: 'operator', nickname: null, avatarUrl: null }, auth)
    expect(account.status).toBe(201)
    const operator = await login('appops-operator')
    const upload = async (appId: string, fixture: string, headers: Record<string, string>) => {
      const form = new FormData()
      form.append('file', new Blob([await readFile(join(fixtures, fixture))], { type: 'application/vnd.android.package-archive' }), fixture)
      return fetch(base + '/app-ops/apps/' + appId + '/versions', {
        method: 'POST',
        headers: { origin: config.trustedOrigins[0]!, connection: 'close', cookie: headers.cookie!, 'x-csrf-token': headers['x-csrf-token']! },
        body: form,
      })
    }
    return { config, request, auth, operator, upload, base }
  }

  it('registers verified versions, enforces permission and protects approved distribution', async () => {
    const { config, request, auth, operator, upload } = await setup()
    const appInput = {
      packageName: 'com.example.appops', kind: 'THIRD_PARTY', displayName: 'App Ops Fixture',
      iconUrl: null, description: 'isolated fixture', category: 'LIFE_BENEFITS', sortOrder: 10,
      source: 'isolated fixture', distributionAuthorization: 'internal test only',
    }
    expect((await request('/app-ops/apps')).status).toBe(401)
    expect((await request('/app-ops/apps', 'POST', appInput, operator)).status).toBe(403)
    expect((await request('/app-ops/apps', 'POST', appInput, { cookie: auth.cookie })).status).toBe(403)
    expect((await request('/app-ops/apps', 'POST', appInput, { ...auth, origin: 'https://untrusted.example' })).status).toBe(403)
    expect((await request('/app-ops/apps', 'POST', { ...appInput, packageName: 'bad package' }, auth)).status).toBe(400)
    expect((await request('/app-ops/apps', 'POST', { ...appInput, packageName: launcherPackage }, auth)).status).toBe(400)
    expect((await request('/app-ops/apps', 'POST', { ...appInput, iconUrl: 'https://example.com/icon.png' }, auth)).status).toBe(400)
    const created = await request('/app-ops/apps', 'POST', appInput, auth)
    expect(created.status).toBe(201)
    const app = appOpsAppSchema.parse(await created.json())
    expect(app).toMatchObject({ packageName: appInput.packageName, kind: 'THIRD_PARTY', listed: false, currentVersionId: null })
    expect((await request('/app-ops/apps', 'POST', appInput, auth)).status).toBe(409)
    const edited = await request('/app-ops/apps/' + app.appId, 'PUT', { displayName: 'App Ops Fixture Edited', description: 'updated' }, auth)
    expect(edited.status).toBe(200)
    expect(appOpsAppSchema.parse(await edited.json())).toMatchObject({ displayName: 'App Ops Fixture Edited', packageName: appInput.packageName })
    expect((await request('/app-ops/apps/' + app.appId, 'PUT', { packageName: 'com.example.changed' }, auth)).status).toBe(400)
    expect((await request('/app-ops/apps/' + app.appId, 'PUT', { displayName: 'operator edit' }, operator)).status).toBe(403)
    const listed = appOpsAppListSchema.parse(await (await request('/app-ops/apps?search=appops', 'GET', undefined, operator)).json())
    expect(listed).toMatchObject({ total: 1, rows: [{ appId: app.appId }] })

    expect((await upload(app.appId, 'valid-third-party.apk', { cookie: auth.cookie, 'x-csrf-token': '' })).status).toBe(403)
    expect((await request('/app-ops/apps/' + app.appId + '/versions', 'POST', {}, auth)).status).toBe(400)
    expect((await upload(app.appId, 'valid-third-party.apk', operator)).status).toBe(403)
    const firstUpload = await upload(app.appId, 'valid-third-party.apk', auth)
    expect(firstUpload.status).toBe(201)
    const first = appOpsVersionSchema.parse(await firstUpload.json())
    expect(first).toMatchObject({
      appId: app.appId, packageName: 'com.example.appops', versionCode: 101, versionName: '1.0.1',
      sizeBytes: 8536, signerSha256: signerA, minSdk: 30, abis: [], status: 'STAGED', approvedAt: null,
    })
    expect(first.sha256).toBe('3a55c943bd7d0a33efd2c724392ac0774c30450d01659cbb40f48ed2150b2557')
    const asset = join(config.appOpsStorageDir, 'TEST', app.appId, first.versionId + '.apk')
    expect((await stat(asset)).size).toBe(first.sizeBytes)

    for (const fixture of ['wrong-package.apk', 'test-only.apk', 'split.apk', 'broken.apk']) {
      const rejected = await upload(app.appId, fixture, auth)
      expect(rejected.status, fixture).toBe(400)
      expect((await rejected.json()).error.code, fixture).toBe('apk_invalid')
    }
    expect((await upload(app.appId, 'lower-version.apk', auth)).status).toBe(409)
    expect((await upload(app.appId, 'valid-third-party.apk', auth)).status).toBe(409)
    const concurrent = await Promise.all([upload(app.appId, 'valid-third-party-v2.apk', auth), upload(app.appId, 'valid-third-party-v2.apk', auth)])
    expect(concurrent.map(response => response.status).sort()).toEqual([201, 409])
    const second = appOpsVersionSchema.parse(await concurrent.find(response => response.status === 201)!.json())
    expect(second).toMatchObject({ versionCode: 102, versionName: '1.0.2', abis: ['arm64-v8a'], status: 'STAGED' })
    expect((await readdir(join(config.appOpsStorageDir, 'TEST', app.appId))).sort()).toEqual([first.versionId + '.apk', second.versionId + '.apk'].sort())
    const versions = appOpsVersionListSchema.parse(await (await request('/app-ops/apps/' + app.appId + '/versions', 'GET', undefined, operator)).json())
    expect(versions).toMatchObject({ total: 2, rows: [{ versionId: second.versionId }, { versionId: first.versionId }] })

    expect((await request('/app-ops/versions/' + first.versionId + '/status', 'PUT', { status: 'APPROVED' }, operator)).status).toBe(403)
    const approved = await request('/app-ops/versions/' + first.versionId + '/status', 'PUT', { status: 'APPROVED' }, auth)
    expect(approved.status).toBe(200)
    const approvedVersion = appOpsVersionSchema.parse(await approved.json())
    expect(approvedVersion.status).toBe('APPROVED')
    expect(approvedVersion.approvedAt).not.toBeNull()
    expect((await request('/app-ops/versions/' + first.versionId + '/status', 'PUT', { status: 'APPROVED' }, auth)).status).toBe(200)

    expect((await request('/app-ops/apps/' + app.appId + '/distribution', 'PUT', { listed: true, currentVersionId: first.versionId }, operator)).status).toBe(403)
    expect((await request('/app-ops/apps/' + app.appId + '/distribution', 'PUT', { listed: true, currentVersionId: randomUUID() }, auth)).status).toBe(409)
    const distributed = await request('/app-ops/apps/' + app.appId + '/distribution', 'PUT', { listed: true, currentVersionId: first.versionId }, auth)
    expect(distributed.status).toBe(200)
    expect(appOpsAppSchema.parse(await distributed.json())).toMatchObject({ listed: true, currentVersionId: first.versionId })
    expect((await request('/app-ops/versions/' + first.versionId + '/status', 'PUT', { status: 'WITHDRAWN' }, auth)).status).toBe(409)
    expect((await request('/app-ops/apps/' + app.appId + '/distribution', 'PUT', { listed: false, currentVersionId: null }, auth)).status).toBe(200)
    expect((await request('/app-ops/versions/' + first.versionId + '/status', 'PUT', { status: 'WITHDRAWN' }, auth)).status).toBe(200)
    expect((await upload(app.appId, 'valid-third-party.apk', auth)).status).toBe(409)
    expect((await request('/app-ops/versions/' + first.versionId + '/status', 'PUT', { status: 'APPROVED' }, auth)).status).toBe(409)
    expect((await request('/app-ops/apps/' + app.appId + '/distribution', 'PUT', { listed: true, currentVersionId: first.versionId }, auth)).status).toBe(409)
    const secondApproved = await request('/app-ops/versions/' + second.versionId + '/status', 'PUT', { status: 'APPROVED' }, auth)
    expect(secondApproved.status).toBe(200)
    expect((await request('/app-ops/apps/' + app.appId + '/distribution', 'PUT', { listed: true, currentVersionId: second.versionId }, auth)).status).toBe(200)

    const next = await upload(app.appId, 'different-signer.apk', auth)
    expect(next.status).toBe(201)
    const third = appOpsVersionSchema.parse(await next.json())
    expect(third.versionCode).toBe(103)
    expect(third.signerSha256).not.toBe(signerA)
    expect((await request('/app-ops/versions/' + third.versionId + '/status', 'PUT', { status: 'APPROVED' }, auth)).status).toBe(200)

    const audit = auditListSchema.parse(await (await request('/system/audit?action=app.version.upload&pageSize=100', 'GET', undefined, auth)).json())
    expect(audit.total).toBeGreaterThanOrEqual(2)
    expect(audit.rows.every(row => row.resourceType === 'app')).toBe(true)
    const denied = auditListSchema.parse(await (await request('/system/audit?action=app.version.upload&outcome=denied&pageSize=100', 'GET', undefined, auth)).json())
    expect(denied.total).toBeGreaterThanOrEqual(1)
  }, 60_000)

  it('releases the database gate while a multipart upload remains incomplete', async () => {
    const { base, config, request, auth } = await setup()
    const created = await request('/app-ops/apps', 'POST', {
      packageName: 'com.example.appops', kind: 'THIRD_PARTY', displayName: 'Slow upload fixture',
      source: 'isolated fixture', distributionAuthorization: 'internal test only',
    }, auth)
    const app = appOpsAppSchema.parse(await created.json())
    const boundary = 'slow-upload-boundary'
    const pending = httpRequest(base + '/app-ops/apps/' + app.appId + '/versions', {
      method: 'POST', headers: { ...auth, origin: config.trustedOrigins[0]!,
        'content-type': 'multipart/form-data; boundary=' + boundary, 'transfer-encoding': 'chunked' },
    })
    pending.on('error', () => undefined)
    pending.write('--' + boundary + '\r\nContent-Disposition: form-data; name="file"; filename="partial.apk"\r\nContent-Type: application/octet-stream\r\n\r\npartial')
    try {
      const root = join(config.appOpsStorageDir, '.tmp')
      let started = false
      for (let attempt = 0; attempt < 40; attempt++) {
        if ((await readdir(root).catch(() => [])).length > 0) { started = true; break }
        await sleep(50)
      }
      expect(started).toBe(true)
      const result = await fetch(base + '/devices/' + randomUUID() + '/revoke', {
        method: 'POST', headers: { ...auth, origin: config.trustedOrigins[0]! }, signal: AbortSignal.timeout(2000),
      })
      expect(result.status).toBe(404)
    } finally {
      pending.destroy()
    }
    let cleaned = false
    for (let attempt = 0; attempt < 40; attempt++) {
      const files = await readdir(join(config.appOpsStorageDir, '.tmp')).catch(() => [])
      const audit = auditListSchema.parse(await (await request('/system/audit?action=app.version.upload&outcome=failed', 'GET', undefined, auth)).json())
      if (!files.length && audit.total > 0) { cleaned = true; break }
      await sleep(50)
    }
    expect(cleaned).toBe(true)
  }, 15_000)

  it('withdraws an unapproved higher version without pinning future versions', async () => {
    const { request, auth, upload } = await setup()
    const created = await request('/app-ops/apps', 'POST', {
      packageName: 'com.example.appops', kind: 'THIRD_PARTY', displayName: 'Recovery fixture',
      source: 'isolated fixture', distributionAuthorization: 'internal test only',
    }, auth)
    const app = appOpsAppSchema.parse(await created.json())
    const wrong = await upload(app.appId, 'different-signer.apk', auth)
    expect(wrong.status).toBe(201)
    const version = appOpsVersionSchema.parse(await wrong.json())
    expect((await upload(app.appId, 'valid-third-party.apk', auth)).status).toBe(409)
    expect((await request('/app-ops/versions/' + version.versionId + '/status', 'PUT', { status: 'WITHDRAWN' }, auth)).status).toBe(200)
    const corrected = await upload(app.appId, 'valid-third-party.apk', auth)
    expect(corrected.status).toBe(201)
    const discarded = appOpsVersionSchema.parse(await corrected.json())
    expect(discarded.signerSha256).toBe(signerA)
    expect((await request('/app-ops/versions/' + discarded.versionId + '/status', 'PUT', { status: 'WITHDRAWN' }, auth)).status).toBe(200)
    const replacement = await upload(app.appId, 'valid-third-party.apk', auth)
    expect(replacement.status).toBe(201)
    const accepted = appOpsVersionSchema.parse(await replacement.json())
    expect(accepted.versionId).not.toBe(discarded.versionId)
    expect(accepted.versionCode).toBe(discarded.versionCode)
    expect((await request('/app-ops/versions/' + accepted.versionId + '/status', 'PUT', { status: 'APPROVED' }, auth)).status).toBe(200)
    expect((await upload(app.appId, 'different-signer.apk', auth)).status).toBe(201)
  }, 30_000)

  it('accepts real V2-only, V3 rotation and SDK-targeted V3.1 signatures', async () => {
    const { request, auth, upload } = await setup()
    const created = await request('/app-ops/apps', 'POST', {
      packageName: 'com.example.appops.rotation', kind: 'THIRD_PARTY', displayName: 'Signature regression',
      source: 'isolated fixture', distributionAuthorization: 'internal test only',
    }, auth)
    expect(created.status).toBe(201)
    const app = appOpsAppSchema.parse(await created.json())
    const versions = []
    for (const fixture of ['signature-v2.apk', 'signature-rotation.apk', 'signature-v31.apk']) {
      const response = await upload(app.appId, fixture, auth)
      expect(response.status, fixture).toBe(201)
      const version = appOpsVersionSchema.parse(await response.json())
      expect((await request('/app-ops/versions/' + version.versionId + '/status', 'PUT', { status: 'APPROVED' }, auth)).status, fixture).toBe(200)
      versions.push(version)
    }
    expect(versions.map(v => v.versionCode)).toEqual([101, 102, 103])
    expect(versions[0]!.signerSha256).not.toBe(versions[1]!.signerSha256)
    expect(versions[2]!.signerSha256).toBe(versions[0]!.signerSha256)
  }, 60_000)

  it('fails closed when the official APK tools are not configured', async () => {
    const { config, request, auth, upload } = await setup(false)
    const created = await request('/app-ops/apps', 'POST', {
      packageName: 'com.example.appops', kind: 'THIRD_PARTY', displayName: 'Missing tool fixture',
      source: 'isolated fixture', distributionAuthorization: 'internal test only',
    }, auth)
    const app = appOpsAppSchema.parse(await created.json())
    const result = await upload(app.appId, 'valid-third-party.apk', auth)
    expect(result.status).toBe(503)
    expect((await result.json()).error.code).toBe('apk_tools_unavailable')
    expect(await readdir(join(config.appOpsStorageDir, '.tmp'))).toEqual([])
  })

  it('rejects additional form parts and does not retain files', async () => {
    const { base, config, request, auth } = await setup()
    const created = await request('/app-ops/apps', 'POST', {
      packageName: 'com.example.appops', kind: 'THIRD_PARTY', displayName: 'Multipart fixture',
      source: 'isolated fixture', distributionAuthorization: 'internal test only',
    }, auth)
    const app = appOpsAppSchema.parse(await created.json())
    const bytes = await readFile(join(fixtures, 'valid-third-party.apk'))
    const form = new FormData()
    form.append('file', new Blob([bytes]), 'first.apk')
    form.append('file', new Blob([bytes]), 'second.apk')
    const rejected = await fetch(base + '/app-ops/apps/' + app.appId + '/versions', {
      method: 'POST', headers: { ...auth, origin: config.trustedOrigins[0]! }, body: form,
    })
    expect(rejected.status).toBe(400)
    expect(await readdir(join(config.appOpsStorageDir, '.tmp'))).toEqual([])
  })

  it('re-verifies the stored APK before approval', async () => {
    const { config, request, auth, upload } = await setup()
    const created = await request('/app-ops/apps', 'POST', {
      packageName: 'com.example.appops', kind: 'THIRD_PARTY', displayName: 'Tamper Fixture',
      iconUrl: null, description: '', category: null, sortOrder: 0,
      source: 'isolated fixture', distributionAuthorization: 'internal test only',
    }, auth)
    const app = appOpsAppSchema.parse(await created.json())
    const uploaded = await upload(app.appId, 'valid-third-party.apk', auth)
    const version = appOpsVersionSchema.parse(await uploaded.json())
    const asset = join(config.appOpsStorageDir, 'TEST', app.appId, version.versionId + '.apk')
    const bytes = await readFile(asset)
    bytes[100] = bytes[100]! ^ 0xff
    await writeFile(asset, bytes)
    const approval = await request('/app-ops/versions/' + version.versionId + '/status', 'PUT', { status: 'APPROVED' }, auth)
    expect(approval.status).toBe(400)
    expect((await approval.json()).error.code).toBe('apk_invalid')
  }, 30_000)

  it('requires the configured environment signer for Launcher versions', async () => {
    const { request, auth, upload } = await setup()
    const launcherInput = {
      packageName: launcherPackage, kind: 'LAUNCHER', displayName: 'Launcher Fixture',
      iconUrl: null, description: '', category: null, sortOrder: 0,
      source: 'isolated fixture', distributionAuthorization: 'internal test only',
    }
    expect((await request('/app-ops/apps', 'POST', { ...launcherInput, kind: 'THIRD_PARTY' }, auth)).status).toBe(400)
    expect((await request('/app-ops/apps', 'POST', { ...launcherInput, category: 'LIFE_BENEFITS' }, auth)).status).toBe(400)
    const created = await request('/app-ops/apps', 'POST', launcherInput, auth)
    expect(created.status).toBe(201)
    const app = appOpsAppSchema.parse(await created.json())
    const untrusted = await upload(app.appId, 'launcher-untrusted.apk', auth)
    expect(untrusted.status).toBe(400)
    expect((await untrusted.json()).error.code).toBe('apk_invalid')
    const trusted = await upload(app.appId, 'launcher-trusted.apk', auth)
    expect(trusted.status).toBe(201)
    const version = appOpsVersionSchema.parse(await trusted.json())
    expect(version).toMatchObject({ packageName: launcherPackage, versionCode: 10174, signerSha256: signerA })
    expect((await request('/app-ops/versions/' + version.versionId + '/status', 'PUT', { status: 'APPROVED' }, auth)).status).toBe(200)
  }, 30_000)

  it('limits repeated upload attempts per administrator', async () => {
    const { request, auth, upload } = await setup()
    const created = await request('/app-ops/apps', 'POST', {
      packageName: 'com.example.appops', kind: 'THIRD_PARTY', displayName: 'Rate Limit Fixture',
      iconUrl: null, description: '', category: null, sortOrder: 0,
      source: 'isolated fixture', distributionAuthorization: 'internal test only',
    }, auth)
    const app = appOpsAppSchema.parse(await created.json())
    for (let attempt = 0; attempt < 20; attempt++) expect((await upload(app.appId, 'broken.apk', auth)).status).toBe(400)
    const limited = await upload(app.appId, 'valid-third-party.apk', auth)
    expect(limited.status).toBe(429)
    expect(limited.headers.get('retry-after')).toMatch(/^\d+$/)
  }, 30_000)

  it('upgrades a v12 database without losing audit history', async () => {
    const root = process.env.STARTER_TEST_DIR
    if (!root) throw new Error('Run via isolated runner')
    const dir = await mkdtemp(join(root, 'app-ops-upgrade-'))
    const original = fileURLToPath(new URL('../db/migrations/', import.meta.url))
    const old = join(dir, 'old-migrations')
    await mkdir(join(old, 'meta'), { recursive: true })
    const journal = JSON.parse(await readFile(join(original, 'meta/_journal.json'), 'utf8'))
    journal.entries = journal.entries.slice(0, 13)
    for (const entry of journal.entries) await copyFile(join(original, entry.tag + '.sql'), join(old, entry.tag + '.sql'))
    await writeFile(join(old, 'meta/_journal.json'), JSON.stringify(journal))
    const config = loadConfig({ NODE_ENV: 'test', DATABASE_PATH: join(dir, 'test.sqlite') })
    const initial = createClient({ url: config.databaseUrl, concurrency: 1 })
    const auditId = randomUUID(), deviceId = randomUUID(), requestId = randomUUID()
    try {
      await migrate(databaseFor(initial), { migrationsFolder: old })
      await initial.execute({ sql: "INSERT INTO devices (id,asset_code,display_name,status,revision,created_at,updated_at) VALUES (?,?,'legacy device','enabled',1,1,1)", args: [deviceId, 'LEGACY-1'] })
      await initial.execute({ sql: "INSERT INTO audit_events (id,occurred_at,action,resource_type,resource_id,outcome,request_id) VALUES (?,1,'device.create','device',?,'success',?)", args: [auditId, deviceId, requestId] })
    } finally { initial.close() }
    const upgraded = await openDatabase(config)
    try {
      const history = await upgraded.execute({ sql: 'select resource_type from audit_events where id=?', args: [auditId] })
      expect(history.rows[0]?.resource_type).toBe('device')
      const tables = await upgraded.execute("select name from sqlite_schema where type='table' and name in ('app_ops_apps','app_ops_versions') order by name")
      expect(tables.rows.map(row => row.name)).toEqual(['app_ops_apps', 'app_ops_versions'])
    } finally { upgraded.close() }
  })
})
