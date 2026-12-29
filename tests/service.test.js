import test from 'node:test'
import assert from 'node:assert/strict'
import {localApp} from '../server/local.js'
import {assetTypes} from '../server/assets.js'
import {Archive} from '../server/archive.js'
import {Monitor} from '../server/monitor.js'
import {rpcClient} from '../server/chain.js'
import {status} from '../web/ledger.js'
import {network,addr,makeTx,hash} from './fixture.js'

const origin='http://127.0.0.1:4178'
test('local entry point enables SQLite and serves all declared assets without exposing private files',async()=>{
  for(const [file,type] of Object.entries(assetTypes)) {
    const response=await localApp(new Request(origin+'/'+(file==='index.html'?'':file)))
    assert.equal(response.status,200)
    assert.ok(response.headers.get('content-type').startsWith(type))
    const content=await response.text()
    assert.ok(content.length>60)
    if(file==='index.html') assert.match(content,/data-backend="sqlite"/)
  }
  for(const path of ['/.local/sepolia.sqlite','/server/monitor.js','/.env','/.git/config']) {
    assert.equal((await localApp(new Request(origin+path))).status,404)
  }
})

test('JSON-RPC transport, HTTP route and SQLite follow one transfer through a lost connection and a replacement block',async t=>{
  const node=network(),archive=new Archive(':memory:')
  let signal
  const client=rpcClient('https://fixture.invalid',async(_,opts)=>{
    const {jsonrpc,id,method,params}=JSON.parse(opts.body)
    assert.equal(jsonrpc,'2.0')
    assert.match(method,/^eth_(get|chainId)/)
    return Response.json({id,jsonrpc,result:await node.call(method,...params)})
  })
  const monitor=new Monitor(archive,client,{subscribe:handlers=>{
    signal=handlers.onHead;handlers.onStatus(true);return ()=>{}
  }})
  t.after(()=>{monitor.stop();archive.close()})
  async function request(action,extra={}) {
    const r=await localApp(new Request(origin+'/api/index',{method:'POST',
      headers:{origin,'content-type':'application/json','sec-fetch-site':'same-origin'},
      body:JSON.stringify({action,address:addr,...extra})}),monitor)
    assert.equal(r.status,200)
    return r.json()
  }
  await request('add',{label:'Test'})
  const job=monitor.jobs.get(addr)
  await job.queue
  const tx=makeTx(102)
  node.lookups.set(tx.hash,{...tx,blockNumber:null,blockHash:null})
  const pending=await request('track',{hash:tx.hash})
  assert.equal(status(pending.state.transactions[0],pending.state),'Pending')
  node.outage=101;node.head=103;node.add(102,tx)
  signal();await job.queue
  const unavailable=await request('read')
  assert.equal(unavailable.verified,false)
  assert.equal(unavailable.state.head,100)
  node.outage=null
  const included=await request('refresh')
  assert.equal(included.state.total,1)
  assert.equal(status(included.state.transactions[0],included.state),'Included')
  node.fork.set(103,hash(8853));node.fork.set(102,hash(8852))
  node.blocks.delete(102);node.add(102,{...tx,blockHash:hash(8852)})
  await request('refresh')
  await request('refresh')
  assert.equal((await request('read')).state.total,0)
  node.finalized=102
  const result=await request('refresh')
  assert.equal(result.state.total,1)
  assert.equal(result.state.transactions[0].blockHash,hash(8852))
  assert.equal(status(result.state.transactions[0],result.state),'Finalized')
  assert.equal((await request('history')).transactions.length,1)
  await request('forget')
  assert.equal((await request('list')).wallets.length,0)
})

test('only the local server offers recipient validation and the MetaMask adapter',async()=>{
  const page=await localApp(new Request(origin))
  assert.equal(page.headers.get('x-frame-options'),'DENY')
  assert.match(page.headers.get('content-security-policy'),/frame-ancestors 'none'/)
  assert.equal(assetTypes['signer.js'],undefined)
  assert.match(await (await localApp(new Request(origin+'/signer.js'))).text(),/eth_sendTransaction/)
  const url=origin+'/api/recipient'
  const post=(address,headers={})=>localApp(new Request(url,{method:'POST',
    headers:{origin,'content-type':'application/json',...headers},body:JSON.stringify({address})}))
  const address='0x52908400098527886E0F7030069857D2E4169EE7'
  const valid=await post(address.toLowerCase())
  assert.equal(valid.status,200)
  assert.equal((await valid.json()).recipient,address)
  assert.equal(valid.headers.get('cache-control'),'no-store')
  assert.equal((await post(address.replace('E','e'))).status,400)
  assert.equal((await post('a'.repeat(1024))).status,413)
  assert.equal((await post(address,{'sec-fetch-site':'cross-site'})).status,403)
  assert.equal((await post(address,{origin:'https://elsewhere.test'})).status,403)
  assert.equal((await post(address,{'content-type':'text/plain'})).status,415)
  assert.equal((await localApp(new Request(url))).status,405)
})
