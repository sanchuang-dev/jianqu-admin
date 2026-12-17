import {and,eq,isNull} from 'drizzle-orm'
import {randomUUID} from 'node:crypto'
import {appOpsDistributionSchema,type AppOpsObservation} from '@starter/contracts'
import {appOpsDistributions,appOpsDistributionItems,appOpsTasks} from '../db/schema.js'
import type {Config} from '../config.js'
import {currentCredential,deviceRow,taskInput,type Reader,type Tx} from './task-data.js'
import {adminTask,beforePermit,terminal} from './task-state.js'

export type DistributionRow=typeof appOpsDistributions.$inferSelect
export const distributionById=(db:Reader,id:string)=>db.query.appOpsDistributions.findFirst({where:eq(appOpsDistributions.id,id)})
export const currentDistribution=(db:Reader,deviceId:string)=>db.query.appOpsDistributions.findFirst({where:and(eq(appOpsDistributions.deviceId,deviceId),isNull(appOpsDistributions.stoppedAt))})
export const distributionItems=(db:Reader,id:string)=>db.select().from(appOpsDistributionItems).where(eq(appOpsDistributionItems.distributionId,id)).orderBy(appOpsDistributionItems.ordinal)

export async function distributionAuthorized(db:Reader,config:Config,row:DistributionRow){
  const d=await deviceRow(db,row.deviceId),c=await currentCredential(db,row.deviceId)
  return !!d&&d.status==='enabled'&&d.appOpsEnabled&&d.appOpsRevision===row.revision&&
    c?.pairingCodeId===row.credentialId&&config.deviceBinding?.environment===row.environment
}
export async function activeDistribution(db:Reader,config:Config,deviceId:string,credentialId:string){
  const row=await currentDistribution(db,deviceId)
  return row&&row.credentialId===credentialId&&await distributionAuthorized(db,config,row)?row:undefined
}
export async function distributionView(db:Reader,config:Config,row:DistributionRow){
  const items=await db.select({item:appOpsDistributionItems,task:appOpsTasks}).from(appOpsDistributionItems)
    .leftJoin(appOpsTasks,eq(appOpsDistributionItems.taskId,appOpsTasks.id))
    .where(eq(appOpsDistributionItems.distributionId,row.id)).orderBy(appOpsDistributionItems.ordinal)
  return appOpsDistributionSchema.parse({distributionId:row.id,deviceId:row.deviceId,environment:row.environment,
    replaceDistributionId:row.replaceId,createdAt:row.createdAt,stoppedAt:row.stoppedAt,
    authorized:await distributionAuthorized(db,config,row),
    items:items.map(({item,task})=>({appId:item.appId,versionId:item.versionId,packageName:item.packageName,reason:item.reason,task:task?adminTask(task):null}))})
}

/** Called in the same immediate transaction as publication or explicit stop.
 * A previously authorized native submission is still reconciled by its original task. */
export async function stopDistribution(tx:Tx,row:DistributionRow,now:number){
  if(row.stoppedAt!==null)return row
  const linked=await tx.select({task:appOpsTasks}).from(appOpsDistributionItems)
    .innerJoin(appOpsTasks,eq(appOpsDistributionItems.taskId,appOpsTasks.id))
    .where(eq(appOpsDistributionItems.distributionId,row.id))
  for(const {task} of linked){
    if(terminal(task.status)||task.stopRequested)continue
    await tx.update(appOpsTasks).set({stopRequested:true,updatedAt:now,
      ...(beforePermit(task.status)?{status:'CANCELLED' as const,failureReason:'STOP_REQUESTED'}:{})}).where(eq(appOpsTasks.id,task.id))
  }
  const [stopped]=await tx.update(appOpsDistributions).set({stoppedAt:now}).where(eq(appOpsDistributions.id,row.id)).returning()
  return stopped!
}

/** Only the device poll transaction may materialize the next item, after checking
 * that no task (including an old credential's UNKNOWN) occupies the device. */
export async function materializeDistributionItem(tx:Tx,config:Config,row:DistributionRow,observations:AppOpsObservation[]){
  const items=await distributionItems(tx,row.id)
  for(const item of items){
    if(item.taskId!==null||item.reason!==null)continue
    const observation=observations.find(o=>o.packageName===item.packageName)
    if(!observation)continue
    const where=and(eq(appOpsDistributionItems.distributionId,row.id),eq(appOpsDistributionItems.appId,item.appId))
    if(observation.state==='UNKNOWN'){
      await tx.update(appOpsDistributionItems).set({reason:'STATE_UNKNOWN'}).where(where)
      continue
    }
    const input={taskId:randomUUID(),deviceId:row.deviceId,appId:item.appId,versionId:item.versionId,
      action:observation.state==='ABSENT'?'INSTALL' as const:'UPDATE' as const}
    const snapshot=await taskInput(tx,config,input,row.credentialId)
    if(!snapshot||snapshot.packageName!==item.packageName){
      await tx.update(appOpsDistributionItems).set({reason:'STOP_REQUESTED'}).where(where)
      continue
    }
    const now=Date.now()
    const [task]=await tx.insert(appOpsTasks).values({id:input.taskId,deviceId:row.deviceId,credentialId:row.credentialId,
      revision:row.revision,environment:row.environment,action:input.action,appId:item.appId,versionId:item.versionId,
      ...snapshot,status:'QUEUED',createdAt:now,updatedAt:now}).returning()
    await tx.update(appOpsDistributionItems).set({taskId:task!.id}).where(where)
    return task
  }
  return undefined
}
