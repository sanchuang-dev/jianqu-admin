import {and,eq,isNull,notInArray,sql} from 'drizzle-orm'
import type {Database} from '../db/client.js'
import type {Config} from '../config.js'
import {appOpsApps,appOpsVersions,appOpsTasks,appOpsManaged,appOpsContacts,deviceCredentials,devices} from '../db/schema.js'
import {appOpsTargetSchema,appOpsCapabilitiesSchema,appOpsObservationSchema,type AppOpsTaskCreate,type AppOpsObservation} from '@starter/contracts'
import {z} from 'zod'
import {target,type TaskRow} from './task-state.js'

export type Tx = Parameters<Parameters<Database['transaction']>[0]>[0]
export type Reader = Tx|Database
export const activeTask = notInArray(appOpsTasks.status,['SUCCEEDED','FAILED','CANCELLED','ABANDONED'])
export const findTask = (db:Reader,id:string)=>db.query.appOpsTasks.findFirst({where:eq(appOpsTasks.id,id)})
export const currentTask = (db:Reader,id:string)=>db.query.appOpsTasks.findFirst({where:and(eq(appOpsTasks.deviceId,id),activeTask)})
export const currentCredential = (db:Reader,id:string)=>db.query.deviceCredentials.findFirst({where:and(eq(deviceCredentials.deviceId,id),isNull(deviceCredentials.revokedAt))})
export const deviceRow = (db:Reader,id:string)=>db.query.devices.findFirst({where:eq(devices.id,id)})
export const contact = (db:Reader,id:string)=>db.query.appOpsContacts.findFirst({where:eq(appOpsContacts.deviceId,id)})
export const managed = (db:Reader,id:string,credential:string,appId:string)=>db.query.appOpsManaged.findFirst({where:and(eq(appOpsManaged.deviceId,id),eq(appOpsManaged.credentialId,credential),eq(appOpsManaged.appId,appId))})
export const appRow = (db:Reader,id:string)=>db.query.appOpsApps.findFirst({where:eq(appOpsApps.id,id)})
export const versionRow = (db:Reader,id:string)=>db.query.appOpsVersions.findFirst({where:eq(appOpsVersions.id,id)})

export async function taskInput(db:Reader,config:Config,input:AppOpsTaskCreate,credential:string) {
  const app=await appRow(db,input.appId)
  if(!app||(input.action==='SELF_UPDATE')!==(app.kind==='LAUNCHER'))return null
  if(input.action==='UNINSTALL'){
    const m=await managed(db,input.deviceId,credential,app.id)
    if(!m)return null
    return {packageName:app.packageName,target:null,expectedVersion:m.versionCode,expectedSigner:m.signerSha256}
  }
  const v=input.versionId?await versionRow(db,input.versionId):null
  if(!v||v.appId!==app.id||v.status!=='APPROVED'||!app.listed)return null
  if(app.kind==='LAUNCHER'&&(app.packageName!==config.launcherPackage||v.signerSha256!==config.launcherSignerSha256))return null
  const t=appOpsTargetSchema.parse({versionCode:v.versionCode,versionName:v.versionName,sizeBytes:v.sizeBytes,sha256:v.sha256,signerSha256:v.signerSha256,minSdk:v.minSdk,abis:JSON.parse(v.abis),...(input.forcePrompt ? {forcePrompt:true} : {})})
  return {packageName:app.packageName,target:JSON.stringify(t),expectedVersion:null,expectedSigner:null}
}

export async function liveTask(db:Reader,config:Config,row:TaskRow) {
  const d=await deviceRow(db,row.deviceId),c=await currentCredential(db,row.deviceId)
  if(!d?.appOpsEnabled||d.status!=='enabled'||d.appOpsRevision!==row.revision||c?.pairingCodeId!==row.credentialId||config.deviceBinding?.environment!==row.environment||row.stopRequested)return false
  const a=await appRow(db,row.appId)
  if(!a)return false
  if(row.action==='UNINSTALL'){
    const m=await managed(db,row.deviceId,row.credentialId,row.appId)
    return a.kind==='THIRD_PARTY'&&m?.versionCode===row.expectedVersion&&m?.signerSha256===row.expectedSigner
  }
  const v=row.versionId?await versionRow(db,row.versionId):null
  return !!v&&a.listed&&v.status==='APPROVED'&&v.appId===a.id&&
    (row.action!=='SELF_UPDATE'||(a.packageName===config.launcherPackage&&v.signerSha256===config.launcherSignerSha256))
}
export async function allowedObservationNames(db:Reader,id:string,credential:string,row:TaskRow|undefined){
  const names=await db.select({name:appOpsApps.packageName}).from(appOpsApps).where(and(eq(appOpsApps.listed,true),eq(appOpsApps.kind,'THIRD_PARTY'),eq(appOpsApps.category,'LIFE_BENEFITS')))
  const known=await db.select({name:appOpsApps.packageName}).from(appOpsManaged).innerJoin(appOpsApps,eq(appOpsApps.id,appOpsManaged.appId)).where(and(eq(appOpsManaged.deviceId,id),eq(appOpsManaged.credentialId,credential)))
  return new Set([...names,...known].map(v=>v.name).concat(row?[row.packageName]:[]))
}
export async function recordContact(tx:Tx,id:string,credential:string,capabilities:unknown,observations:AppOpsObservation[],now:number){
  const values={credentialId:credential,contactedAt:now,capabilities:JSON.stringify(appOpsCapabilitiesSchema.parse(capabilities)),observations:JSON.stringify(observations)}
  await tx.insert(appOpsContacts).values({deviceId:id,...values}).onConflictDoUpdate({target:appOpsContacts.deviceId,set:values})
  const rows=await tx.select({appId:appOpsManaged.appId,versionCode:appOpsManaged.versionCode,signer:appOpsManaged.signerSha256,packageName:appOpsApps.packageName}).from(appOpsManaged).innerJoin(appOpsApps,eq(appOpsApps.id,appOpsManaged.appId)).where(and(eq(appOpsManaged.deviceId,id),eq(appOpsManaged.credentialId,credential)))
  for(const m of rows){
    const o=observations.find(o=>o.packageName===m.packageName)
    if(o&&o.state!=='UNKNOWN'&&(o.state!=='INSTALLED'||o.versionCode!==m.versionCode||o.signerSha256!==m.signer)){
      await tx.delete(appOpsManaged).where(and(eq(appOpsManaged.deviceId,id),eq(appOpsManaged.credentialId,credential),eq(appOpsManaged.appId,m.appId)))
    }
  }
}
export function observed(c:Awaited<ReturnType<typeof contact>>,packageName:string){
  return c?.observations?z.array(appOpsObservationSchema).parse(JSON.parse(c.observations)).find(o=>o.packageName===packageName):undefined
}
export async function mayAuthorize(db:Reader,config:Config,row:TaskRow){
  if(!await liveTask(db,config,row))return false
  const c=await contact(db,row.deviceId)
  if(!c||c.credentialId!==row.credentialId||!c.capabilities)return false
  const cap=appOpsCapabilitiesSchema.parse(JSON.parse(c.capabilities))
  const o=c.contactedAt>row.updatedAt?observed(c,row.packageName):row.lastObserved?appOpsObservationSchema.parse(JSON.parse(row.lastObserved)):undefined
  const t=target(row)
  if(row.action==='UNINSTALL')return o?.state==='INSTALLED'&&o.versionCode===row.expectedVersion&&o.signerSha256===row.expectedSigner
  if(!t||t.minSdk>cap.androidApi||(t.abis.length&&!t.abis.some(a=>cap.abis.includes(a))))return false
  if(row.action==='SELF_UPDATE'&&(!cap.owner||!cap.home||cap.launcherVersionCode>=t.versionCode))return false
  if(row.action==='INSTALL')return o?.state==='ABSENT'
  return o?.state==='INSTALLED'&&o.versionCode!==null&&o.versionCode<t.versionCode&&(row.action!=='SELF_UPDATE'||o.signerSha256===t.signerSha256)
}
export const allowedActor = async(db:Reader,guard:ReturnType<typeof import('../auth/session.js').actorGuard>)=>(await db.get<{allowed:number}>(sql`select case when ${guard} then 1 else 0 end as allowed`))?.allowed===1
