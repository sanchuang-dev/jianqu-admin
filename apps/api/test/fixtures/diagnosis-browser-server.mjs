// Explicit isolated acceptance server. No calls to real WeChat or remote callback hosts.
import { serve } from '@hono/node-server'
import { basename,dirname,join } from 'node:path'
import { writeFileSync } from 'node:fs'
import { loadConfig } from '../../dist/config.js'
import { openDatabase } from '../../dist/db/client.js'
import { createApp } from '../../dist/app.js'
import { diagnosisFixture } from './payment-diagnosis-fixture.mjs'

const config=loadConfig()
const dir=dirname(config.databasePath)
if(process.env.NODE_ENV!=='test'||config.deviceBinding?.environment!=='TEST'||
    !basename(dir).startsWith('starter-smoke-')||!config.diagnosticsEnabled||!config.rentalTestSimulated||
    config.nativeEnabled||config.nativeCredentials||config.candidateKeyFile!==join(dir,'payment-candidate.key')) {
  throw Error('Diagnosis browser fixture requires isolated TEST smoke database')
}
const fixture=diagnosisFixture()
writeFileSync(join(dir,'diagnosis-browser-input.json'),JSON.stringify(fixture.input),{mode:0o600})
let echoRequests=0
const provider=async (url,init)=>{
  if(String(url)==='https://api.mch.weixin.qq.com/v3/security/echo') {
    echoRequests++
    fixture.setMode(echoRequests===1?'permission':'verified')
  }
  return fixture.fetcher(url,init)
}
const db=await openDatabase(config)
const app=createApp(db,config,provider)
const server=serve({fetch:app.fetch,hostname:'127.0.0.1',port:config.port})
let closing=false
function shutdown(){if(!closing){closing=true;server.close(()=>db.close())}}
process.on('SIGINT',shutdown)
process.on('SIGTERM',shutdown)
