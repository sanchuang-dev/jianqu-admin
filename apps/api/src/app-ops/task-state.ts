import { appOpsDeviceTaskSchema,appOpsTaskSchema,appOpsTargetSchema,appOpsObservationSchema,type AppOpsReceipt,type AppOpsTaskStatus,type AppOpsTarget } from '@starter/contracts'
import { appOpsTasks } from '../db/schema.js'

export type TaskRow = typeof appOpsTasks.$inferSelect
export const terminal = (s: AppOpsTaskStatus) => ['SUCCEEDED','FAILED','CANCELLED','ABANDONED'].includes(s)
export const beforePermit = (s: AppOpsTaskStatus) => ['QUEUED','CLAIMED','DOWNLOADING','READY'].includes(s)
export function target(row:TaskRow):AppOpsTarget|null {return row.target===null?null:appOpsTargetSchema.parse(JSON.parse(row.target))}
export function deviceTask(row:TaskRow) {
  return appOpsDeviceTaskSchema.parse({taskId:row.id,action:row.action,appId:row.appId,packageName:row.packageName,versionId:row.versionId,target:target(row),
    expectedInstalledVersionCode:row.expectedVersion,expectedSignerSha256:row.expectedSigner,status:row.status,stopRequested:row.stopRequested,lastEventSeq:row.lastEventSeq,createdAt:row.createdAt,updatedAt:row.updatedAt})
}
export function adminTask(row:TaskRow) {
  return appOpsTaskSchema.parse({...deviceTask(row),deviceId:row.deviceId,environment:row.environment,claimedAt:row.claimedAt,
    lastObserved:row.lastObserved===null?null:appOpsObservationSchema.parse(JSON.parse(row.lastObserved)),failureReason:row.failureReason})
}

const transitions:Partial<Record<AppOpsTaskStatus,AppOpsTaskStatus[]>>={
  CLAIMED:['DOWNLOADING','READY','FAILED','CANCELLED'],
  DOWNLOADING:['READY','FAILED','CANCELLED'],
  READY:['FAILED','CANCELLED','SUCCEEDED'],
  AUTHORIZED:['SUBMITTED','AWAITING_USER','FAILED','CANCELLED','UNKNOWN'],
  AWAITING_USER:['SUBMITTED','FAILED','CANCELLED','UNKNOWN'],
  SUBMITTED:['VERIFYING','AWAITING_USER','FAILED','UNKNOWN'],
  VERIFYING:['SUCCEEDED','FAILED','UNKNOWN'],
  UNKNOWN:['VERIFYING','SUCCEEDED','FAILED','CANCELLED'],
}
export function validateReceipt(row:TaskRow,r:AppOpsReceipt):boolean {
  if(!transitions[row.status]?.includes(r.status)||r.eventSeq!==row.lastEventSeq+1)return false
  if(r.observation&&r.observation.packageName!==row.packageName)return false
  if(r.health&&row.action!=='SELF_UPDATE')return false
  if(row.sessionId!==null&&r.sessionId!==null&&row.sessionId!==r.sessionId)return false
  if(r.status==='DOWNLOADING'&&row.action==='UNINSTALL')return false
  if(r.status==='READY'&&(!r.observation||r.observation.state==='UNKNOWN'))return false
  if(r.status==='READY'&&r.sessionId!==null)return false
  if(r.status==='AWAITING_USER'&&r.sessionId===null)return false
  if(r.status==='SUBMITTED'&&row.status==='AWAITING_USER'&&r.sessionId!==row.sessionId)return false
  // An expired/stopped permit cannot be reissued. Late factual receipts are accepted.
  if(r.status==='CANCELLED'&&!beforePermit(row.status)){
    if(r.systemStatus===0||r.reason==='SYSTEM_FAILURE')return false
    if(row.status==='AUTHORIZED'&&r.sessionId!==null)return false
    if(row.status==='UNKNOWN'&&(row.sessionId!==null||r.sessionId!==null||r.observation===null||r.observation.state==='UNKNOWN'))return false
  }
  if(r.status==='FAILED'&&!beforePermit(row.status)&&r.systemStatus===0)return false
  if(r.status!=='SUCCEEDED')return true
  if(r.reason==='NO_CHANGE'&&(row.status!=='READY'||row.action==='UNINSTALL'||r.sessionId!==null))return false
  if(r.reason!=='NO_CHANGE'&&(!['VERIFYING','UNKNOWN'].includes(row.status)||row.permitId===null))return false
  const o=r.observation,t=target(row)
  if(!o)return false
  if(r.reason!=='NO_CHANGE'&&r.systemStatus!==null&&r.systemStatus!==0)return false
  if(row.action==='UNINSTALL')return o.state==='ABSENT'&&row.expectedSigner!==null&&row.expectedVersion!==null
  if(!t||o.state!=='INSTALLED'||o.versionCode!==t.versionCode)return false
  // The exact approved bytes were submitted to Android. A native success can report the
  // effective signer for this OS; a no-op or self-update must still match the recorded signer.
  if(o.signerSha256!==t.signerSha256&&(r.reason==='NO_CHANGE'||row.action==='SELF_UPDATE'||r.systemStatus!==0||row.sessionId===null||r.sessionId!==row.sessionId))return false
  if(row.action==='SELF_UPDATE'){
    const h=r.health
    return r.reason!=='NO_CHANGE'&&row.sessionId!==null&&r.sessionId===row.sessionId&&!!h&&h.launcherVersionCode===t.versionCode&&h.owner&&h.home&&h.credentialUsable&&h.recoveredTaskId===row.id
  }
  return true
}
