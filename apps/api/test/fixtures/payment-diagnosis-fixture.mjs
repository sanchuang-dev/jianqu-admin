import { generateKeyPairSync, sign, verify, X509Certificate } from 'node:crypto'
import assert from 'node:assert/strict'
import { candidateFixture } from './payment-candidate-fixture.mjs'

// All I/O stays within this fixture. It refuses payment operations and unexpected destinations.
export function diagnosisFixture() {
  const input = candidateFixture()
  const platform = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const wrong = generateKeyPairSync('rsa', { modulusLength: 2048 })
  input.trustPem = platform.publicKey.export({type:'spki',format:'pem'})
  input.trustId = 'PUB_KEY_ID_DIAGNOSIS_FIXTURE'
  let mode = 'verified', callbackMode = 'route_reachable', calls = 0
  let waitForRelease = null
  const fetcher = async (url, init) => {
    calls++
    const u = new URL(String(url))
    assert.equal(init.redirect,'error')
    if (u.href === 'https://bcm-api.proto.3cgroup.cn/api/payments/wechat/notify') {
      assert.equal(init.method,'HEAD')
      assert.equal(init.headers,undefined)
      if (callbackMode === 'network_error') throw new TypeError('fixture unavailable')
      return new Response(null,{status:callbackMode==='route_reachable'?204:404,
        headers:callbackMode==='route_reachable'?{'X-Jianqu-Notify-Probe':'v1-TEST'}:{}})
    }
    assert.equal(u.href,'https://api.mch.weixin.qq.com/v3/security/echo')
    assert.equal(init.method,'POST')
    const payload=JSON.parse(String(init.body))
    assert.deepEqual(Object.keys(payload),['echo_message'])
    assert.match(payload.echo_message,/^[a-f0-9]{32}$/)
    const headers = new Headers(init.headers)
    assert.equal(headers.get('Wechatpay-Serial'),input.trustId)
    const auth=Object.fromEntries([...headers.get('Authorization').matchAll(/(\w+)="([^"]+)"/g)].map(m=>[m[1],m[2]]))
    assert.equal(auth.mchid,input.mchid)
    const signedRequest=['POST','/v3/security/echo',auth.timestamp,auth.nonce_str,String(init.body),''].join('\n')
    assert.equal(verify('sha256',Buffer.from(signedRequest),new X509Certificate(input.merchantCertificate).publicKey,Buffer.from(auth.signature,'base64')),true)
    if (waitForRelease) await waitForRelease
    if (mode==='timeout') {
      await new Promise((_,reject)=>{
        if (init.signal.aborted) reject(init.signal.reason)
        else init.signal.addEventListener('abort',()=>reject(init.signal.reason),{once:true})
      })
    }
    if (mode==='network_error') throw new TypeError('fixture network error')
    const failure=['permission','unsigned','bad_signature'].includes(mode)
    const raw=JSON.stringify(failure?{code:'NO_AUTH',message:'DO_NOT_COPY_PROVIDER_BODY'}:{echo_message:mode==='wrong_echo'?'unexpected':payload.echo_message})
    const ts=String(Math.floor(Date.now()/1000)), nonce='fixture-nonce'
    const responseHeaders={'Request-ID':'diagnosis-fixture-request','Content-Type':'application/json'}
    if(mode!=='unsigned') Object.assign(responseHeaders,{
      'Wechatpay-Timestamp':ts,'Wechatpay-Nonce':nonce,'Wechatpay-Serial':input.trustId,
      'Wechatpay-Signature':sign('sha256',Buffer.from(ts+'\n'+nonce+'\n'+raw+'\n'),mode==='bad_signature'?wrong.privateKey:platform.privateKey).toString('base64')
    })
    return new Response(raw,{status:failure?403:200,headers:responseHeaders})
  }
  return {input,fetcher,get calls(){return calls},setMode(value){mode=value},setCallback(value){callbackMode=value},hold(promise){waitForRelease=promise}}
}
