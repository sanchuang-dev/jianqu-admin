import { createCipheriv,generateKeyPairSync,randomBytes,sign,verify,X509Certificate } from 'node:crypto'
import assert from 'node:assert/strict'
import { candidateFixture } from './payment-candidate-fixture.mjs'

// Every request is intercepted. No credentials, callbacks or funds leave this fixture.
export function managedFixture() {
  const merchants=new Map(), trades=new Map()
  let submits=0
  function candidate() {
    const input=candidateFixture(), platform=generateKeyPairSync('rsa',{modulusLength:2048})
    input.trustId='PUB_KEY_ID_RUNTIME_'+randomBytes(5).toString('hex')
    input.trustPem=platform.publicKey.export({type:'spki',format:'pem'})
    const fixture={input,platform}
    merchants.set(input.trustId,fixture)
    return fixture
  }
  function signed(f,raw) {
    const ts=String(Math.floor(Date.now()/1000)),nonce=randomBytes(16).toString('hex')
    return {'Wechatpay-Timestamp':ts,'Wechatpay-Nonce':nonce,'Wechatpay-Serial':f.input.trustId,
      'Wechatpay-Signature':sign('sha256',Buffer.from(ts+'\n'+nonce+'\n'+raw+'\n'),f.platform.privateKey).toString('base64')}
  }
  function reply(f,body,status=200) {
    const raw=JSON.stringify(body)
    return new Response(raw,{status,headers:signed(f,raw)})
  }
  function paid(trade) {
    return {appid:trade.body.appid,mchid:trade.body.mchid,out_trade_no:trade.body.out_trade_no,
      transaction_id:trade.transactionId,trade_type:'NATIVE',trade_state:'SUCCESS',
      success_time:new Date().toISOString(),amount:trade.body.amount}
  }
  function notice(trade,f=trade.fixture) {
    const nonce=randomBytes(6).toString('hex'),aad='transaction'
    const cipher=createCipheriv('aes-256-gcm',Buffer.from(f.input.apiV3Key,'ascii'),Buffer.from(nonce))
    cipher.setAAD(Buffer.from(aad))
    const encrypted=Buffer.concat([cipher.update(JSON.stringify(paid(trade)),'utf8'),cipher.final(),cipher.getAuthTag()])
    const body=JSON.stringify({id:'fixture-'+trade.transactionId,event_type:'TRANSACTION.SUCCESS',resource_type:'encrypt-resource',
      resource:{algorithm:'AEAD_AES_256_GCM',original_type:'transaction',nonce,associated_data:aad,ciphertext:encrypted.toString('base64')}})
    return {body,headers:signed(f,body)}
  }
  const fetcher=async(url,init)=>{
    const u=new URL(String(url)),h=new Headers(init.headers)
    if(u.href==='https://bcm-api.proto.3cgroup.cn/api/payments/wechat/notify'){
      assert.equal(init.method,'HEAD');return new Response(null,{status:204,headers:{'X-Jianqu-Notify-Probe':'v1-TEST'}})
    }
    assert.equal(u.origin,'https://api.mch.weixin.qq.com')
    const f=merchants.get(h.get('Wechatpay-Serial'))
    assert.ok(f,'unknown fixture trust anchor')
    const a=Object.fromEntries([...h.get('Authorization').matchAll(/(\w+)="([^"]+)"/g)].map(m=>[m[1],m[2]]))
    assert.equal(a.mchid,f.input.mchid)
    assert.equal(verify('sha256',Buffer.from([init.method,u.pathname+u.search,a.timestamp,a.nonce_str,String(init.body??''),''].join('\n')),new X509Certificate(f.input.merchantCertificate).publicKey,Buffer.from(a.signature,'base64')),true)
    if(u.pathname==='/v3/security/echo'){assert.equal(init.method,'POST');return reply(f,JSON.parse(init.body))}
    if(u.pathname==='/v3/pay/transactions/native'){
      assert.equal(init.method,'POST')
      const body=JSON.parse(init.body);submits++
      assert.equal(body.appid,f.input.appId);assert.equal(body.mchid,f.input.mchid)
      trades.set(body.out_trade_no,{fixture:f,body,state:'NOTPAY',transactionId:String(42000000000000000000n+BigInt(submits))})
      return reply(f,{code_url:'weixin://wxpay/bizpayurl?pr=managed-fixture-'+submits})
    }
    const match=/^\/v3\/pay\/transactions\/out-trade-no\/([a-z0-9]+)(\/close)?$/.exec(u.pathname)
    assert.ok(match)
    const trade=trades.get(match[1])
    if(!trade)return reply(f,{code:'ORDER_NOT_EXIST'},404)
    assert.equal(f,trade.fixture,'order must use its own credential version')
    if(match[2]){assert.equal(init.method,'POST');if(trade.state==='NOTPAY')trade.state='CLOSED';return new Response(null,{status:204})}
    assert.equal(init.method,'GET')
    return reply(f,{...paid(trade),trade_state:trade.state})
  }
  return {candidate,fetcher,trades,notice,get submits(){return submits}}
}
