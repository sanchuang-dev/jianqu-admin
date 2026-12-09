import { randomUUID, createHash } from 'node:crypto'
import { loadConfig } from '../../src/config.js'
import { openDatabase } from '../../src/db/client.js'

const client = await openDatabase(loadConfig())
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
try {
  const now = Date.now(), active = randomUUID(), pending = randomUUID(), consumed = randomUUID(), unused = randomUUID()
  const appId=randomUUID(),versionId=randomUUID(),taskId=randomUUID(),eventId=randomUUID(),sha='a'.repeat(64),pkg='com.example.restorefixture'
  const target=JSON.stringify({versionCode:101,versionName:'1.0.1',sizeBytes:1024,sha256:sha,signerSha256:sha,minSdk:30,abis:[]})
  await client.batch([
    { sql: "INSERT INTO devices (id,asset_code,display_name,status,revision,created_at,updated_at) VALUES (?,?,'active fixture','enabled',1,?,?)", args: [active,'FIX-A',now,now] },
    { sql: "INSERT INTO devices (id,asset_code,display_name,status,revision,created_at,updated_at) VALUES (?,?,'pending fixture','enabled',1,?,?)", args: [pending,'FIX-B',now,now] },
    { sql: 'INSERT INTO device_pairing_codes (id,device_id,code_hash,issued_at,expires_at,consumed_at) VALUES (?,?,?,?,?,?)', args: [consumed,active,digest(randomUUID()),now,now+600000,now] },
    { sql: 'INSERT INTO device_credentials (token_hash,device_id,pairing_code_id,installation_id,issued_at) VALUES (?,?,?,?,?)', args: [digest(randomUUID()),active,consumed,randomUUID(),now] },
    { sql: 'INSERT INTO device_pairing_codes (id,device_id,code_hash,issued_at,expires_at) VALUES (?,?,?,?,?)', args: [unused,pending,digest(randomUUID()),now,now+600000] },
    {sql:'INSERT INTO app_ops_apps (id,package_name,kind,display_name,source,distribution_authorization,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',args:[appId,pkg,'THIRD_PARTY','Restore fixture','test','test',now,now]},
    {sql:'INSERT INTO app_ops_versions (id,app_id,package_name,version_code,version_name,size_bytes,sha256,signer_sha256,min_sdk,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',args:[versionId,appId,pkg,101,'1.0.1',1024,sha,sha,30,now]},
    {sql:"UPDATE app_ops_versions SET status='APPROVED',approved_at=? WHERE id=?",args:[now,versionId]},
    {sql:'UPDATE app_ops_apps SET listed=1,current_version_id=? WHERE id=?',args:[versionId,appId]},
    {sql:'UPDATE devices SET app_ops_enabled=1 WHERE id=?',args:[active]},
    {sql:'INSERT INTO app_ops_tasks (id,device_id,credential_id,revision,environment,action,app_id,package_name,version_id,target,status,created_at,updated_at,claimed_at,permit_id,permit_expires_at,permit_seq) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',args:[taskId,active,consumed,1,'TEST','INSTALL',appId,pkg,versionId,target,'AUTHORIZED',now,now,now,eventId,now+60000,0]},
    {sql:'INSERT INTO app_ops_events (id,task_id,kind,payload,received_at) VALUES (?,?,?,?,?)',args:[eventId,taskId,'AUTHORIZE',JSON.stringify({eventId,expectedEventSeq:0}),now]},
  ], 'write')
} finally { client.close() }
