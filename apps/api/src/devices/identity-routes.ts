import { Hono, type MiddlewareHandler } from 'hono'
import { getConnInfo } from '@hono/node-server/conninfo'
import { deviceEnvironmentSchema, deviceEnrollInputSchema, deviceEnrollSchema, deviceAdmissionSchema, deviceTokenSchema, deviceLicenseSchema, deviceLicenseNonceSchema } from '@starter/contracts'
import { miniCheckInputSchema, miniCheckSchema, miniEnrollInputSchema } from '@starter/contracts'
import type { Database } from '../db/client.js'
import type { Config } from '../config.js'
import { fail, invalidInput, jsonInput, type Env } from '../http.js'
import { issueDeviceLicense } from './lease-license.js'
import { admission, enroll, enrollLimit, miniPairingStatus } from './identity-service.js'

export function deviceEnvironmentGuard(config:Config): MiddlewareHandler<Env> {
  return async(c,next)=>{
    c.header('Cache-Control','no-store')
    if(!config.deviceBinding||!config.devicePairingKey)return fail(c,'not_found')
    const expected=deviceEnvironmentSchema.safeParse(c.req.header('X-Jianqu-Environment'))
    if(!expected.success)return fail(c,'invalid_input')
    if(expected.data!==config.deviceBinding.environment)return fail(c,'environment_mismatch')
    await next()
  }
}

export function deviceIdentityRoutes(db:Database,config:Config){
  const routes=new Hono<Env>()
  const binding=config.deviceBinding, key=config.devicePairingKey
  routes.post('/enroll',async c=>{
    if(!binding||!key)return fail(c,'not_found')
    // Never trust arbitrary forwarded headers. Behind ingress, the direct peer
    // is a shared conservative bucket until a trusted proxy contract is deployed.
    let source='unknown'
    try{source=getConnInfo(c).remote.address??source}catch{/* In-process integration tests share one conservative bucket. */}
    const body = await jsonInput(c)
    const check = miniCheckInputSchema.safeParse(body)
    const proof = miniEnrollInputSchema.safeParse(body)
    if ((check.success || proof.success) && binding.environment !== 'TEST') return fail(c, 'not_found')
    const retry=await enrollLimit(db, source, check.success ? 'mini-check' : 'enroll')
    if(retry!==null){c.header('Retry-After',String(retry));return fail(c,'rate_limited')}
    if (check.success) {
      const status = await miniPairingStatus(db, key, { challenge: check.data.miniCheck, expires: check.data.expires })
      return c.json(miniCheckSchema.parse({ ready: status?.state === 'waiting' }))
    }
    const input = proof.success ? proof : deviceEnrollInputSchema.safeParse(body)
    if(!input.success)return invalidInput(c,input.error.issues)
    const result=await enroll(db,binding,key,input.data,c.get('requestId'))
    return result.ok?c.json(deviceEnrollSchema.parse(result.value),201):fail(c,result.code)
  })
  routes.get('/admission',async c=>{
    if(!binding||!key)return fail(c,'not_found')
    const token=deviceTokenSchema.safeParse(/^Bearer ([A-Za-z0-9_-]+)$/i.exec(c.req.header('Authorization')??'')?.[1])
    if(!token.success)return fail(c,'device_credential_invalid')
    const result=await admission(db,binding,token.data)
    return result.ok?c.json(deviceAdmissionSchema.parse(result.value)):fail(c,result.code)
  })
  routes.get('/lease-license',async c=>{
    if(!binding||!key)return fail(c,'not_found')
    const token=deviceTokenSchema.safeParse(/^Bearer ([A-Za-z0-9_-]+)$/i.exec(c.req.header('Authorization')??'')?.[1])
    if(!token.success)return fail(c,'device_credential_invalid')
    const nonce=deviceLicenseNonceSchema.safeParse(c.req.header('X-Jianqu-License-Nonce'))
    if(!nonce.success)return fail(c,'invalid_input')
    const result=await issueDeviceLicense(db,config,token.data,nonce.data)
    return result.ok?c.json(deviceLicenseSchema.parse(result.value)):fail(c,result.code)
  })
  return routes
}
