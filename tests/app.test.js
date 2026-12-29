import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {EventEmitter} from 'node:events'
import {Archive} from '../server/archive.js'
import {Monitor} from '../server/monitor.js'
import {localApp} from '../server/local.js'
import {network,makeTx,addr,sender,hex} from './fixture.js'

async function dashboard(t) {
  const markup=await readFile(new URL('../web/index.html',import.meta.url),'utf8')
  const elements=new Map()
  function element(dataset={}) {
    return {dataset,value:'',innerHTML:'',textContent:'',setAttribute(k,v){this[k]=v},
      close(){this.open=false},showModal(){this.open=true},focus(){}}
  }
  for(const [,id] of markup.matchAll(/\bid="(\w+)"/g)) elements.set(id,{...element(),id})
  const get=id=>elements.get(id)
  let body='',dynamic=[]
  Object.defineProperty(get('content'),'innerHTML',{get(){return body},set(markup){
    for(const id of dynamic) elements.delete(id)
    dynamic=[]
    body=markup
    for(const [,id] of markup.matchAll(/\bid="(\w+)"/g)) {
      elements.set(id,{...element(),id})
      dynamic.push(id)
    }
  }})
  const tabs=['All','Received','Sent'].map(type=>element({type}))
  const classes=new Set()
  globalThis.document={getElementById:get,querySelectorAll:s=>s==='[data-type]'?tabs:[],
    documentElement:{classList:{toggle:key=>classes.add(key),contains:key=>classes.has(key)}},
    addEventListener(){}}
  globalThis.window=new EventTarget()
  globalThis.localStorage={getItem:()=>null,setItem(){}}
  const original=globalThis.setInterval
  globalThis.setInterval=()=>({unref(){}})
  t.after(()=>{
    globalThis.setInterval=original
    delete globalThis.document;delete globalThis.window;delete globalThis.localStorage
  })
  return {get,tabs}
}

test('dashboard controller starts in demo mode, filters, hides values and starts a transfer',async t=>{
  const {get,tabs}=await dashboard(t)
  await import('../web/app.js')
  assert.equal(get('balance').textContent,'2.4862')
  assert.equal(get('health').textContent,'Simulated')
  assert.equal(get('count').textContent,12)
  tabs[2].onclick()
  assert.doesNotMatch(get('rows').innerHTML,/>Received</)
  assert.match(get('rows').innerHTML,/>Sent</)
  get('privacy').onclick()
  assert.equal(get('export').disabled,true)
  assert.equal(get('balance').textContent,'••••')
  get('privacy').onclick()
  get('action').onclick()
  assert.equal(get('modal').open,true)
  assert.equal(get('connect').hidden,true)
  assert.equal(get('sendEth').hidden,true)
  assert.equal(get('paymentValue').value,'0.05')
  const submit=()=>get('paymentForm').onsubmit({preventDefault(){}})
  get('paymentValue').value='3'
  await submit()
  assert.match(get('checkoutError').textContent,/balance/)
  get('paymentValue').value='0.123456789012345678'
  await submit()
  assert.equal(get('dialogTitle').textContent,'Review simulation')
  assert.match(get('content').innerHTML,/0\.123456789012345678 ETH/)
  assert.equal(get('count').textContent,5)
  get('editTransfer').onclick()
  assert.equal(get('paymentValue').value,'0.123456789012345678')
  get('paymentValue').value='0.05'
  await submit()
  const confirm=get('confirmTransfer')
  await confirm.onclick()
  await confirm.onclick()
  assert.match(get('content').innerHTML,/Pending/)
  assert.match(get('content').innerHTML,/0\.05 ETH/)
  assert.equal(get('count').textContent,13)
  assert.equal(get('balance').textContent,'2.4862')
})

test('local dashboard follows one approved payment through HTTP handlers, SQLite and event notifications',async t=>{
  const {get}=await dashboard(t)
  const n=network()
  const ledger=new Archive(':memory:')
  const monitor=new Monitor(ledger,(...args)=>n.call(...args),{url:null})
  const tx=makeTx(101,{from:addr,to:sender})
  let requests=0,feed
  const priorFeed=globalThis.EventSource
  globalThis.EventSource=class {
    constructor(url) {assert.equal(url,'/api/events');feed=this}
  }
  t.after(()=>{
    monitor.stop()
    ledger.close()
    if(priorFeed) globalThis.EventSource=priorFeed
    else delete globalThis.EventSource
  })
  const extension=Object.assign(new EventEmitter(),{isMetaMask:true,async request({method,params}){
    if(method==='eth_requestAccounts'||method==='eth_accounts') return [addr]
    if(method==='eth_getBlockByNumber') return {baseFeePerGas:'0x64'}
    if(method==='eth_getCode') return '0x'
    if(method==='eth_maxPriorityFeePerGas') return '0x3'
    if(method==='eth_estimateGas') return hex(21000)
    if(method==='eth_sendTransaction') {
      requests++
      assert.equal(params[0].from,addr)
      assert.equal(params[0].to,sender)
      assert.equal(params[0].value,tx.value)
      return tx.hash
    }
    return n.call(method,...params)
  }})
  Object.assign(window,{ethereum:extension,top:window,self:window,isSecureContext:true})
  document.documentElement.dataset={backend:'sqlite'}
  t.mock.method(globalThis,'fetch',(url,opts)=>{
    assert.ok(['/api/index','/api/recipient'].includes(url))
    return localApp(new Request('http://127.0.0.1:4178'+url,opts),monitor)
  })
  const settle=()=>new Promise(resolve=>setImmediate(resolve))
  await import('../web/app.js?sqlite')
  await settle()
  get('connect').onclick()
  await get('approveConnect').onclick()
  const refresh=async()=>{
    await monitor.jobs.get(addr).queue
    await feed.onmessage({data:addr})
    await settle()
  }
  await refresh()
  assert.equal(get('health').textContent,'Live')
  assert.equal(get('sendEth').disabled,false)
  get('sendEth').onclick()
  get('recipient').value=sender
  get('paymentValue').value='0.05'
  await get('paymentForm').onsubmit({preventDefault(){}})
  assert.equal(requests,0)
  await get('confirmTransfer').onclick()
  await refresh()
  assert.equal(get('liveReceipt').textContent,'Waiting for provider')
  assert.equal(get('count').textContent,0)
  n.lookups.set(tx.hash,{...tx,blockNumber:null,blockHash:null})
  monitor.wake(true)
  await refresh()
  assert.equal(get('liveReceipt').textContent,'Pending')
  assert.equal(get('balance').textContent,'3')
  n.head=101
  n.add(101,tx)
  Object.assign(n.receipts.get(tx.hash),{gasUsed:hex(21000),effectiveGasPrice:hex(1000000000)})
  const receipt=n.receipts.get(tx.hash)
  n.receipts.delete(tx.hash)
  n.balances.set(101,2949979000000000000n)
  monitor.wake(true)
  await refresh()
  assert.equal(get('health').textContent,'Sync paused')
  assert.equal(get('balanceLabel').textContent,'Saved balance at #100')
  assert.equal(get('balance').textContent,'3')
  assert.equal(get('liveReceipt').textContent,'Waiting for sync')
  assert.match(get('notice').textContent,/receipt for block 101/)
  n.receipts.set(tx.hash,receipt)
  await monitor.sync(addr)
  await refresh()
  assert.equal(get('liveReceipt').textContent,'Included')
  assert.equal(get('balance').textContent,'2.949979')
  assert.equal(get('balanceLabel').textContent,'Balance at #101')
  get('viewTransfer').onclick()
  assert.match(get('content').innerHTML,/0\.000021 ETH/)
  n.finalized=101
  monitor.wake(true)
  await refresh()
  assert.match(get('content').innerHTML,/pill finalized/)
  assert.equal(get('count').textContent,1)
  assert.equal(requests,1)
})
