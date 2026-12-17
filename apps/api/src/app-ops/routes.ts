import { Hono } from 'hono'
import { randomUUID } from 'node:crypto'
import { and, count, desc, eq, isNull, lt, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import {
  appOpsAppCreateSchema, appOpsAppEditSchema, appOpsAppListQuerySchema, appOpsAppListSchema, appOpsAppSchema,
  appOpsListingCandidatesSchema, appOpsDistributionInputSchema, appOpsVersionListQuerySchema, appOpsVersionListSchema, appOpsVersionSchema,
  appOpsVersionStatusInputSchema, appOpsFunctionalCategoryInputSchema, appOpsFunctionalCategorySchema, appOpsFunctionalCategoryListSchema,
} from '@starter/contracts'
import { actorGuard, readSession, validWrite } from '../auth/session.js'
import { appOpsApps, appOpsUploadLimits, appOpsVersions, appOpsFunctionalCategories } from '../db/schema.js'
import type { Database } from '../db/client.js'
import type { connectionGate } from '../db/connection-gate.js'
import type { Config } from '../config.js'
import { fail, invalidInput, jsonInput, type Env } from '../http.js'
import { auditFailures, auditSuccess } from '../audit/service.js'
import { ApkValidationError, ApkToolsUnavailable, inspectApk, type ApkMetadata } from './apk.js'
import { appOpsAssetPath, publishApk, receiveApkUpload, removeApk, UploadError } from './storage.js'

const uuid = z.uuid()
const UPLOAD_LIMIT = 20
const UPLOAD_WINDOW_MS = 10 * 60 * 1000
const KNOWN_LAUNCHER_PACKAGES: Record<string, true> = { 'cn.sanchuang.jianqu': true, 'cn.sanchuang.jianqu.test': true }
type AppRow = typeof appOpsApps.$inferSelect
type VersionRow = typeof appOpsVersions.$inferSelect

const STATE_CONFLICT_MESSAGES = [
  'invalid app version', 'invalid version status transition', 'version approval is immutable',
  'current version must be approved', 'current version cannot be withdrawn',
]

function duplicate(error: unknown, target: string) {
  for (let current = error, depth = 0; current instanceof Error && depth < 5; current = current.cause, depth++) {
    if (current.message.includes('UNIQUE constraint failed: ' + target)) return true
  }
  return false
}

function stateConflict(error: unknown) {
  for (let current = error, depth = 0; current instanceof Error && depth < 5; current = current.cause, depth++) {
    if (STATE_CONFLICT_MESSAGES.some(message => current.message.includes(message))) return true
  }
  return false
}

function publicApp(row: AppRow) {
  return appOpsAppSchema.parse({
    appId: row.id, packageName: row.packageName, kind: row.kind, displayName: row.displayName,
    iconUrl: row.iconUrl, description: row.description, category: row.category, functionalCategoryId:row.functionalCategoryId, sortOrder: row.sortOrder,
    source: row.source, distributionAuthorization: row.distributionAuthorization, listed: row.listed,
    currentVersionId: row.currentVersionId, createdAt: row.createdAt, updatedAt: row.updatedAt,
  })
}

function publicVersion(row: VersionRow) {
  return appOpsVersionSchema.parse({
    versionId: row.id, appId: row.appId, packageName: row.packageName, versionCode: row.versionCode,
    versionName: row.versionName, sizeBytes: row.sizeBytes, sha256: row.sha256, signerSha256: row.signerSha256,
    minSdk: row.minSdk, abis: JSON.parse(row.abis), status: row.status, createdAt: row.createdAt, approvedAt: row.approvedAt,
  })
}

function matchesMetadata(meta: ApkMetadata, row: VersionRow) {
  return meta.packageName === row.packageName
    && meta.versionCode === row.versionCode
    && meta.versionName === row.versionName
    && meta.sizeBytes === row.sizeBytes
    && meta.sha256 === row.sha256
    && meta.signerSha256 === row.signerSha256
    && meta.minSdk === row.minSdk
    && JSON.stringify(meta.abis) === row.abis
}

function uploadedFailure(c: Parameters<typeof fail>[0], error: UploadError) {
  return error.code === 'too_large'
    ? fail(c, 'body_too_large')
    : fail(c, 'invalid_input', [{ field: 'file', message: '上传内容无效' }])
}

export function appOpsRoutes(db: Database, config: Config, run: ReturnType<typeof connectionGate>) {
  const routes = new Hono<Env>()
  const readApp = async (id: string) => (await db.select().from(appOpsApps).where(eq(appOpsApps.id, id)).limit(1))[0]
  const readVersion = async (id: string) => (await db.select().from(appOpsVersions).where(eq(appOpsVersions.id, id)).limit(1))[0]

  const launcherReady = (row: { packageName: string; kind: 'LAUNCHER' | 'THIRD_PARTY'; signerSha256?: string }) => {
    if (row.kind !== 'LAUNCHER') return true
    return Boolean(config.launcherPackage && config.launcherSignerSha256
      && row.packageName === config.launcherPackage
      && (row.signerSha256 === undefined || row.signerSha256 === config.launcherSignerSha256))
  }

  routes.post('/categories',auditFailures(db,'app.category.create','app','none',run))
  routes.put('/categories/:id',auditFailures(db,'app.category.edit','app','param',run))
  routes.delete('/categories/:id',auditFailures(db,'app.category.delete','app','param',run))
  routes.post('/apps', auditFailures(db, 'app.create', 'app', 'none', run))
  routes.put('/apps/:appId', auditFailures(db, 'app.edit', 'app', 'none', run))
  routes.post('/apps/:appId/versions', auditFailures(db, 'app.version.upload', 'app', 'none', run))
  routes.put('/versions/:versionId/status', auditFailures(db, 'app.version.status', 'app', 'none', run))
  routes.put('/apps/:appId/distribution', auditFailures(db, 'app.distribution', 'app', 'none', run))
  routes.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    const actor = await run(false, () => readSession(c, db))
    if (!actor) return fail(c, 'unauthenticated')
    if (c.req.method !== 'GET' && !validWrite(c, config, actor.token)) return fail(c, 'csrf_denied')
    const longIo = (c.req.method === 'POST' && /\/apps\/[^/]+\/versions$/.test(c.req.path)) || (c.req.method === 'PUT' && /\/versions\/[^/]+\/status$/.test(c.req.path))
    if (longIo) await next()
    else await run(c.req.method === 'PUT' && c.req.path.endsWith('/distribution'), next)
  })

  const categories=appOpsFunctionalCategories
  const categoryView=(row:typeof categories.$inferSelect)=>appOpsFunctionalCategorySchema.parse({categoryId:row.id,name:row.name,column:row.column,sortOrder:row.sortOrder})
  function categoryConflict(error:unknown){
    for(let e=error,depth=0;e instanceof Error&&depth<5;e=e.cause,depth++){
      if(/UNIQUE constraint failed: app_ops_functional_categories.name|FOREIGN KEY constraint failed/.test(e.message))return true
    }
    return false
  }
  routes.get('/categories',async c=>{
    const rows=await db.select().from(categories).orderBy(categories.sortOrder,categories.id)
    return c.json(appOpsFunctionalCategoryListSchema.parse({rows:rows.map(categoryView)}))
  })
  routes.post('/categories',async c=>{
    const actor=await readSession(c,db)
    if(!actor)return fail(c,'unauthenticated')
    if(actor.user.role!=='admin')return fail(c,'forbidden')
    const input=appOpsFunctionalCategoryInputSchema.safeParse(await jsonInput(c))
    if(!input.success)return invalidInput(c,input.error.issues)
    const id=randomUUID()
    try {
      const [r]=await db.batch([
        db.run(sql`insert into app_ops_functional_categories (id,name,"column",sort_order) select ${id},${input.data.name},${input.data.column},${input.data.sortOrder} where ${actorGuard(actor)}`),
        auditSuccess(db,c,actor,{action:'app.category.create',resourceType:'app',resourceId:id}),
      ])
      if(!r.rowsAffected)return fail(c,'forbidden')
      return c.json(categoryView({id,...input.data}),201)
    }catch(e){if(categoryConflict(e))return fail(c,'conflict');throw e}
  })
  routes.put('/categories/:id',async c=>{
    const actor=await readSession(c,db)
    if(!actor)return fail(c,'unauthenticated')
    if(actor.user.role!=='admin')return fail(c,'forbidden')
    const id=uuid.safeParse(c.req.param('id'))
    if(!id.success)return fail(c,'invalid_input')
    const input=appOpsFunctionalCategoryInputSchema.safeParse(await jsonInput(c))
    if(!input.success)return invalidInput(c,input.error.issues)
    try{
      const [[row]]=await db.batch([
        db.update(categories).set(input.data).where(and(eq(categories.id,id.data),actorGuard(actor))).returning(),
        auditSuccess(db,c,actor,{action:'app.category.edit',resourceType:'app',resourceId:id.data}),
      ])
      return row?c.json(categoryView(row)):fail(c,'not_found')
    }catch(e){if(categoryConflict(e))return fail(c,'conflict');throw e}
  })
  routes.delete('/categories/:id',async c=>{
    const actor=await readSession(c,db)
    if(!actor)return fail(c,'unauthenticated')
    if(actor.user.role!=='admin')return fail(c,'forbidden')
    const id=uuid.safeParse(c.req.param('id'))
    if(!id.success)return fail(c,'invalid_input')
    try{
      const [r]=await db.batch([
        db.delete(categories).where(and(eq(categories.id,id.data),actorGuard(actor))),
        auditSuccess(db,c,actor,{action:'app.category.delete',resourceType:'app',resourceId:id.data}),
      ])
      return r.rowsAffected?c.body(null,204):fail(c,'not_found')
    }catch(e){if(categoryConflict(e))return fail(c,'conflict');throw e}
  })

  routes.get('/listing-candidates', async c => {
    const parsed = appOpsVersionListQuerySchema.safeParse(c.req.query())
    if (!parsed.success) return invalidInput(c, parsed.error.issues)
    const { page, pageSize } = parsed.data
    const a = appOpsApps, v = appOpsVersions
    const eligible = and(eq(a.listed, false), eq(a.kind, 'THIRD_PARTY'), eq(v.status, 'APPROVED'))
    const [[total], rows] = await db.batch([
      db.select({ total: count() }).from(a).innerJoin(v, eq(v.appId,a.id)).where(eligible),
      db.select({ appId:a.id, displayName:a.displayName, packageName:a.packageName,
        versionId:v.id, versionName:v.versionName, versionCode:v.versionCode })
        .from(a).innerJoin(v, eq(v.appId,a.id)).where(eligible)
        .orderBy(a.displayName,a.id,desc(v.versionCode),v.id).limit(pageSize).offset((page-1)*pageSize),
    ])
    return c.json(appOpsListingCandidatesSchema.parse({rows,total:total?.total ?? 0}))
  })

  routes.get('/apps', async c => {
    const parsed = appOpsAppListQuerySchema.safeParse(c.req.query())
    if (!parsed.success) return invalidInput(c, parsed.error.issues)
    const { page, pageSize, search, functionalCategoryId } = parsed.data
    const pattern = '%' + (search ?? '').replace(/[\\%_]/g, char => '\\' + char) + '%'
    const searchWhere = search ? or(sql`${appOpsApps.packageName} like ${pattern} escape '\\'`, sql`${appOpsApps.displayName} like ${pattern} escape '\\'`) : undefined
    const where=and(searchWhere,functionalCategoryId==='UNCLASSIFIED'?and(eq(appOpsApps.kind,'THIRD_PARTY'),isNull(appOpsApps.functionalCategoryId)):functionalCategoryId?eq(appOpsApps.functionalCategoryId,functionalCategoryId):undefined)
    const [[total], rows] = await db.batch([
      db.select({ total: count() }).from(appOpsApps).where(where),
      db.select().from(appOpsApps).where(where).orderBy(desc(appOpsApps.createdAt), desc(appOpsApps.id)).limit(pageSize).offset((page - 1) * pageSize),
    ])
    return c.json(appOpsAppListSchema.parse({ total: total?.total ?? 0, rows: rows.map(publicApp) }))
  })

  routes.post('/apps', async c => {
    const actor = await readSession(c, db)
    if (!actor) return fail(c, 'unauthenticated')
    if (actor.user.role !== 'admin') return fail(c, 'forbidden')
    const parsed = appOpsAppCreateSchema.safeParse(await jsonInput(c))
    if (!parsed.success) return invalidInput(c, parsed.error.issues)
    const input = parsed.data
    if (input.iconUrl !== null) return invalidInput(c, [{ path: ['iconUrl'], code: 'custom' }])
    if (input.kind === 'LAUNCHER') {
      if (!config.launcherPackage || !config.launcherSignerSha256) return fail(c, 'not_found')
      if (input.packageName !== config.launcherPackage || input.category !== null || input.functionalCategoryId!==null) return invalidInput(c, [{ path: ['packageName'], code: 'custom' }])
    } else if (Object.hasOwn(KNOWN_LAUNCHER_PACKAGES, input.packageName) || input.packageName === config.launcherPackage) {
      return invalidInput(c, [{ path: ['packageName'], code: 'custom' }])
    }
    const id = randomUUID(), now = Date.now()
    try {
      const [result] = await db.batch([
        db.run(sql`insert into app_ops_apps (id,package_name,kind,display_name,icon_url,description,category,functional_category_id,sort_order,source,distribution_authorization,listed,current_version_id,created_at,updated_at)
          select ${id},${input.packageName},${input.kind},${input.displayName},${input.iconUrl},${input.description},${input.category},${input.functionalCategoryId},${input.sortOrder},${input.source},${input.distributionAuthorization},0,null,${now},${now} where ${actorGuard(actor)}`),
        auditSuccess(db, c, actor, { action: 'app.create', resourceType: 'app', resourceId: id }, { listed: false }),
      ])
      if (!result.rowsAffected) return fail(c, 'forbidden')
      return c.json(publicApp((await readApp(id))!), 201)
    } catch (error) {
      if (duplicate(error, 'app_ops_apps.package_name') || categoryConflict(error)) return fail(c, 'conflict')
      throw error
    }
  })

  routes.put('/apps/:appId', async c => {
    const id = uuid.safeParse(c.req.param('appId'))
    if (!id.success) return fail(c, 'invalid_input')
    const actor = await readSession(c, db)
    if (!actor) return fail(c, 'unauthenticated')
    if (actor.user.role !== 'admin') return fail(c, 'forbidden')
    const parsed = appOpsAppEditSchema.safeParse(await jsonInput(c))
    if (!parsed.success) return invalidInput(c, parsed.error.issues)
    if (parsed.data.iconUrl !== undefined && parsed.data.iconUrl !== null) return invalidInput(c, [{ path: ['iconUrl'], code: 'custom' }])
    const current = await readApp(id.data)
    if (!current) return fail(c, 'not_found')
    if (current.kind === 'LAUNCHER' && (parsed.data.category != null || parsed.data.functionalCategoryId != null)) return invalidInput(c, [{ path: ['category'], code: 'custom' }])
    try {
    const [[row]] = await db.batch([
      db.update(appOpsApps).set({ ...parsed.data, updatedAt: Date.now() }).where(and(eq(appOpsApps.id, id.data), actorGuard(actor))).returning(),
      auditSuccess(db, c, actor, { action: 'app.edit', resourceType: 'app', resourceId: id.data }),
    ])
    if (!row && !await readSession(c, db)) return fail(c, 'unauthenticated')
    return row ? c.json(publicApp(row)) : fail(c, 'not_found')
    } catch(e){if(categoryConflict(e))return fail(c,'conflict');throw e}
  })

  routes.get('/apps/:appId/versions', async c => {
    const id = uuid.safeParse(c.req.param('appId'))
    if (!id.success) return fail(c, 'invalid_input')
    if (!await readApp(id.data)) return fail(c, 'not_found')
    const parsed = appOpsVersionListQuerySchema.safeParse(c.req.query())
    if (!parsed.success) return invalidInput(c, parsed.error.issues)
    const { page, pageSize } = parsed.data
    const [[total], rows] = await db.batch([
      db.select({ total: count() }).from(appOpsVersions).where(eq(appOpsVersions.appId, id.data)),
      db.select().from(appOpsVersions).where(eq(appOpsVersions.appId, id.data)).orderBy(desc(appOpsVersions.createdAt), desc(appOpsVersions.id)).limit(pageSize).offset((page - 1) * pageSize),
    ])
    return c.json(appOpsVersionListSchema.parse({ total: total?.total ?? 0, rows: rows.map(publicVersion) }))
  })

  routes.post('/apps/:appId/versions', async c => {
    const id = uuid.safeParse(c.req.param('appId'))
    if (!id.success) return fail(c, 'invalid_input')
    const actor = await run(false, () => readSession(c, db))
    if (!actor) return fail(c, 'unauthenticated')
    if (actor.user.role !== 'admin') return fail(c, 'forbidden')
    const app = await run(false, () => readApp(id.data))
    if (!app) return fail(c, 'not_found')
    const retryAfter = await run(true, () => db.transaction(async tx => {
      const now = Date.now(), window = Math.floor(now / UPLOAD_WINDOW_MS)
      await tx.delete(appOpsUploadLimits).where(lt(appOpsUploadLimits.window, window - 1))
      const [row] = await tx.insert(appOpsUploadLimits).values({ key: actor.user.id, window, attempts: 1 })
        .onConflictDoUpdate({ target: appOpsUploadLimits.key, set: { window, attempts: sql`case when ${appOpsUploadLimits.window}=${window} then ${appOpsUploadLimits.attempts}+1 else 1 end` } })
        .returning({ attempts: appOpsUploadLimits.attempts })
      return (row?.attempts ?? UPLOAD_LIMIT + 1) > UPLOAD_LIMIT ? Math.max(1, Math.ceil(((window + 1) * UPLOAD_WINDOW_MS - now) / 1000)) : null
    }, { behavior: 'immediate' }))
    if (retryAfter !== null) {
      c.header('Retry-After', String(retryAfter))
      return fail(c, 'rate_limited')
    }
    let uploaded
    try {
      uploaded = await receiveApkUpload(c.req.raw, config)
    } catch (error) {
      if (error instanceof UploadError) return uploadedFailure(c, error)
      throw error
    }
    try {
      let meta: ApkMetadata
      try {
        meta = await inspectApk(uploaded.tempPath, config, app.kind === 'LAUNCHER')
      } catch (error) {
        if (error instanceof ApkToolsUnavailable) return fail(c, 'apk_tools_unavailable')
      if (error instanceof ApkValidationError) return fail(c, 'apk_invalid')
        throw error
      }
      if (meta.packageName !== app.packageName) return fail(c, 'apk_invalid')
      if (app.kind === 'LAUNCHER') {
        if (!config.launcherPackage || !config.launcherSignerSha256) return fail(c, 'not_found')
        if (meta.signerSha256 !== config.launcherSignerSha256 || app.packageName !== config.launcherPackage) return fail(c, 'apk_invalid')
      }
      const existing = await run(false, () => db.select({ versionCode: appOpsVersions.versionCode, status: appOpsVersions.status, approvedAt: appOpsVersions.approvedAt }).from(appOpsVersions).where(eq(appOpsVersions.appId, app.id)))
      if (existing.length > 0) {
        const trusted = existing.filter(row => row.status !== 'WITHDRAWN' || row.approvedAt !== null)
        if (trusted.some(row => row.versionCode === meta.versionCode)) return fail(c, 'conflict')
        if (trusted.some(row => row.versionCode > meta.versionCode)) return fail(c, 'conflict')
      }
      const newVersionId = randomUUID(), now = Date.now()
      const target = appOpsAssetPath(config, app.id, newVersionId)
      const abis = JSON.stringify(meta.abis)
      let published = false, inserted = false
      try {
        await publishApk(uploaded.tempPath, target)
        published = true
        try {
          const [result] = await run(false, () => db.batch([
            db.run(sql`insert into app_ops_versions (id,app_id,package_name,version_code,version_name,size_bytes,sha256,signer_sha256,min_sdk,abis,status,created_at,approved_at)
              select ${newVersionId},${app.id},${meta.packageName},${meta.versionCode},${meta.versionName},${meta.sizeBytes},${meta.sha256},${meta.signerSha256},${meta.minSdk},${abis},'STAGED',${now},null where ${actorGuard(actor)}`),
            auditSuccess(db, c, actor, { action: 'app.version.upload', resourceType: 'app', resourceId: app.id }, { versionStatus: 'STAGED' }),
          ]))
          inserted = Boolean(result.rowsAffected)
        } catch (error) {
          if (published) await removeApk(target)
          if (duplicate(error, 'app_ops_versions.app_id, app_ops_versions.version_code') || stateConflict(error)) return fail(c, 'conflict')
          throw error
        }
        if (!inserted) {
          await removeApk(target)
          return fail(c, 'forbidden')
        }
        return c.json(publicVersion((await run(false, () => readVersion(newVersionId)))!), 201)
      } catch (error) {
        if (published && !inserted) await removeApk(target)
        throw error
      }
    } finally {
      await uploaded.cleanup()
    }
  })

  routes.put('/versions/:versionId/status', async c => {
    const id = uuid.safeParse(c.req.param('versionId'))
    if (!id.success) return fail(c, 'invalid_input')
    const actor = await run(false, () => readSession(c, db))
    if (!actor) return fail(c, 'unauthenticated')
    if (actor.user.role !== 'admin') return fail(c, 'forbidden')
    const parsed = appOpsVersionStatusInputSchema.safeParse(await jsonInput(c))
    if (!parsed.success) return invalidInput(c, parsed.error.issues)
    const row = await run(false, () => readVersion(id.data))
    if (!row) return fail(c, 'not_found')
    if (parsed.data.status === row.status) return c.json(publicVersion(row))
    if (row.status === 'WITHDRAWN') return fail(c, 'conflict')
    if (parsed.data.status === 'WITHDRAWN') {
      const app = await run(false, () => readApp(row.appId))
      if (app?.currentVersionId === row.id) return fail(c, 'conflict')
      try {
        const [[updated]] = await run(false, () => db.batch([
          db.update(appOpsVersions).set({ status: 'WITHDRAWN' }).where(and(eq(appOpsVersions.id, row.id), eq(appOpsVersions.status, 'APPROVED'), actorGuard(actor))).returning(),
          auditSuccess(db, c, actor, { action: 'app.version.status', resourceType: 'app', resourceId: row.appId }, { versionStatus: 'WITHDRAWN' }),
        ]))
        if (!updated) {
          const [[staged]] = await run(false, () => db.batch([
            db.update(appOpsVersions).set({ status: 'WITHDRAWN' }).where(and(eq(appOpsVersions.id, row.id), eq(appOpsVersions.status, 'STAGED'), actorGuard(actor))).returning(),
            auditSuccess(db, c, actor, { action: 'app.version.status', resourceType: 'app', resourceId: row.appId }, { versionStatus: 'WITHDRAWN' }),
          ]))
          if (!staged) return fail(c, 'conflict')
          return c.json(publicVersion(staged))
        }
        return c.json(publicVersion(updated))
      } catch (error) {
        if (stateConflict(error)) return fail(c, 'conflict')
        throw error
      }
    }
    if (row.status !== 'STAGED') return fail(c, 'conflict')
    const app = await run(false, () => readApp(row.appId))
    if (!app) return fail(c, 'not_found')
    if (app.kind === 'LAUNCHER' && !launcherReady({ ...row, packageName: app.packageName, kind: app.kind })) return fail(c, 'not_found')
    try {
      const meta = await inspectApk(appOpsAssetPath(config, row.appId, row.id), config, app.kind === 'LAUNCHER')
      if (!matchesMetadata(meta, row)) return fail(c, 'apk_invalid')
    } catch (error) {
      if (error instanceof ApkToolsUnavailable) return fail(c, 'apk_tools_unavailable')
        if (error instanceof ApkValidationError) return fail(c, 'apk_invalid')
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return fail(c, 'apk_invalid')
      throw error
    }
    try {
      const [[updated]] = await run(false, () => db.batch([
        db.update(appOpsVersions).set({ status: 'APPROVED', approvedAt: Date.now() }).where(and(eq(appOpsVersions.id, row.id), eq(appOpsVersions.status, 'STAGED'), actorGuard(actor))).returning(),
        auditSuccess(db, c, actor, { action: 'app.version.status', resourceType: 'app', resourceId: row.appId }, { versionStatus: 'APPROVED' }),
      ]))
      if (!updated) return fail(c, 'conflict')
      return c.json(publicVersion(updated))
    } catch (error) {
      if (stateConflict(error)) return fail(c, 'conflict')
      throw error
    }
  })

  routes.put('/apps/:appId/distribution', async c => {
    const id = uuid.safeParse(c.req.param('appId'))
    if (!id.success) return fail(c, 'invalid_input')
    const actor = await readSession(c, db)
    if (!actor) return fail(c, 'unauthenticated')
    if (actor.user.role !== 'admin') return fail(c, 'forbidden')
    const parsed = appOpsDistributionInputSchema.safeParse(await jsonInput(c))
    if (!parsed.success) return invalidInput(c, parsed.error.issues)
    const app = await readApp(id.data)
    if (!app) return fail(c, 'not_found')
    if (parsed.data.requireUnlisted && (app.listed || app.kind !== 'THIRD_PARTY' || !parsed.data.listed)) return fail(c, 'conflict')
    if (parsed.data.listed && parsed.data.currentVersionId === null) return fail(c, 'conflict')
    if (parsed.data.currentVersionId !== null) {
      const version = await readVersion(parsed.data.currentVersionId)
      if (!version || version.appId !== id.data || version.status !== 'APPROVED' || !launcherReady({ ...version, kind: app.kind })) return fail(c, 'conflict')
    }
    try {
      const [[row]] = await db.batch([
        db.update(appOpsApps).set({ listed: parsed.data.listed, currentVersionId: parsed.data.currentVersionId, updatedAt: Date.now() }).where(and(eq(appOpsApps.id, id.data), actorGuard(actor))).returning(),
        auditSuccess(db, c, actor, { action: 'app.distribution', resourceType: 'app', resourceId: id.data }, { listed: parsed.data.listed }),
      ])
      if (!row && !await readSession(c, db)) return fail(c, 'unauthenticated')
      return row ? c.json(publicApp(row)) : fail(c, 'not_found')
    } catch (error) {
      if (stateConflict(error)) return fail(c, 'conflict')
      throw error
    }
  })

  return routes
}
