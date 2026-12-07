// Explicit isolated loopback browser fixture; never a deployable runtime.
import { serve } from '@hono/node-server'
import { basename,dirname,join } from 'node:path'
import { writeFileSync } from 'node:fs'
import { loadConfig } from '../../dist/config.js'
import { openDatabase } from '../../dist/db/client.js'
import { createApp } from '../../dist/app.js'
import { managedFixture } from './payment-runtime-fixture.mjs'
const base=loadConfig(), dir=dirname(base.databasePath)
if(process.env.NODE_ENV!=='test'||base.deviceBinding?.environment!=='TEST'||
    !basename(dir).startsWith('starter-smoke-')||!base.diagnosticsEnabled||
    base.rentalTestSimulated||base.nativeCredentials||base.nativeEnabled||base.managedNative||
    base.candidateKeyFile!==join(dir,'payment-candidate.key'))throw Error('Runtime browser fixture requires isolated TEST smoke DB')
const config={...base,environment:'production',managedNative:true,nativeEnabled:true}
const fixture=managedFixture(),first=fixture.candidate(),second=fixture.candidate()
writeFileSync(join(dir,'runtime-browser-input.json'),JSON.stringify([first.input,second.input]),{mode:0o600})
const db=await openDatabase(config)
const app=createApp(db,config,fixture.fetcher)
const server=serve({fetch:app.fetch,hostname:'127.0.0.1',port:config.port})
let closing=false
function shutdown(){if(!closing){closing=true;server.close(()=>db.close())}}
process.on('SIGINT',shutdown)
process.on('SIGTERM',shutdown)
