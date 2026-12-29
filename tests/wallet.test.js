import {test} from 'node:test'
import assert from 'node:assert/strict'
import {queryWallet,CHAIN_ID,WINDOW,rpcClient} from '../server/chain.js'
import {service} from '../server/index.js'
import {blank,applyPage,merge,status,eth,UNIT,direction,DEMO,demoState} from '../web/ledger.js'

import {network,addr,sender,hash,makeTx,hex} from './fixture.js'
import {inspectSepolia} from '../scripts/check-sepolia.mjs'

test('read-only Sepolia diagnostics verify a known hash outside the recent scan and count RPC requests',async()=>{
  const n=network()
  const tx=makeTx(60)
  n.add(60,tx)
  const result=await inspectSepolia(n.call,addr,tx.hash)
  assert.equal(result.transaction.status,'Finalized')
  assert.equal(result.transaction.direction,'Received')
  assert.equal(result.transaction.requestedWei,String(UNIT/20n))
  assert.equal(result.headHash,hash(100))
  assert.equal(result.rpcRequests,n.calls.length)
  assert.equal(result.checkedBlocks,6)
  assert.equal(result.transfers,0)
  assert.ok(n.calls.every(([method])=>/^eth_(chainId|get)/.test(method)))
  await assert.rejects(inspectSepolia(async(method,...args)=>{
    if(method==='eth_getBalance') n.fork.set(60,hash(800))
    return n.call(method,...args)
  },addr,tx.hash),/Chain changed/)
})

test('wei stays exact above the safe integer range and down to one wei',()=>{
  assert.equal(eth('3000000000000000001'),'3.000000000000000001')
  assert.equal(eth('1',6),'<0.000001')
  assert.equal(eth('0'),'0')
})
test('first scan filters zero, unrelated and contract creation correctly',async()=>{
  const n=network()
  n.add(96,makeTx(96,{to:sender}))
  n.add(97,makeTx(97,{value:'0x0'}))
  n.add(98,makeTx(98,{from:addr,to:null}))
  n.add(99,makeTx(99,{from:addr}))
  n.add(100,makeTx(100,{to:'0x'+'AB'.repeat(20)}))
  const s=await n.sync(blank(addr))
  assert.equal(s.first.number,101-WINDOW)
  assert.deepEqual(s.transactions.map(t=>direction(t,addr)),['Received','Self','Sent'])
  assert.equal(s.balance,'3000000000000000001')
  assert.deepEqual(n.calls.find(c=>c[0]==='eth_getBalance'),['eth_getBalance',addr,'0x64'])
})
test('dropped connection replays each missing height and deduplicates subsequent scans',async()=>{
  const n=network()
  let s=await n.sync(blank(addr))
  n.head=116;n.finalized=109
  for(let i=101;i<=116;i++) n.add(i,makeTx(i))
  n.outage=104
  await assert.rejects(n.sync(s),/Network lost/)
  assert.equal(s.trail.at(-1).number,100)
  n.outage=null
  for(let i=0;i<4;i++) s=await n.sync(JSON.parse(JSON.stringify(s)))
  assert.equal(s.transactions.length,16)
  assert.deepEqual(s.transactions.map(t=>t.block),Array.from({length:16},(_,i)=>116-i))
  assert.equal(s.trail.at(-1).number,116)
  assert.equal(s.trail[0].number,109)
})
test('long catch-up needs only current balance state and never shows a balance from the wrong height',async()=>{
  const n=network()
  let s=await n.sync(blank(addr))
  n.head=251;n.finalized=190
  n.add(104,makeTx(104));n.add(246,makeTx(246))
  const call=async(method,...params)=>{
    if(method==='eth_getBalance' && params[1]!==hex(n.head)) throw Error('Historical state unavailable')
    return n.call(method,...params)
  }
  for(let page=0;page<26;page++) {
    s=applyPage(s,await queryWallet({address:addr,cursor:s.trail.at(-1)},call))
    if(s.trail.at(-1).number<n.head) assert.equal(s.balance,null)
  }
  assert.equal(s.trail.at(-1).number,251)
  assert.equal(s.balance,'3000000000000000001')
  assert.deepEqual(s.transactions.map(tx=>tx.block),[246,104])
})
test('tracked pending hash becomes included once, then follows finalized tag',async()=>{
  const n=network()
  const tx=makeTx(101)
  n.lookups.set(tx.hash,{...tx,blockNumber:null,blockHash:null})
  let s=await n.sync(blank(addr))
  const lookup=async()=> (await queryWallet({address:addr,hash:tx.hash},n.call)).transaction
  s=merge(s,[await lookup()])
  assert.equal(status(s.transactions[0],s),'Pending')
  n.head=101;n.add(101,tx)
  s=await n.sync(s)
  s=merge(s,[await lookup()])
  assert.equal(s.transactions.length,1)
  assert.equal(status(s.transactions[0],s),'Included')
  n.finalized=101
  s=await n.sync(s)
  assert.equal(status(s.transactions[0],s),'Finalized')
})
test('reverted transaction remains failed even when finalized',async()=>{
  const n=network()
  n.add(99,makeTx(99),false);n.finalized=100
  const s=await n.sync(blank(addr))
  assert.equal(status(s.transactions[0],s),'Failed')
})
test('mined rows use the receipt gas usage and actual price even for a reverted transaction',async()=>{
  const n=network()
  for(const height of [99,100]) {
    const tx=makeTx(height)
    n.add(height,tx,height===99)
    Object.assign(n.receipts.get(tx.hash),{gasUsed:hex(21000),effectiveGasPrice:hex(9876543210987n)})
  }
  const s=await n.sync(blank(addr))
  assert.deepEqual(s.transactions.map(t=>t.executionFee),Array(2).fill(String(21000n*9876543210987n)))
  assert.equal(s.transactions[0].failed,true)
})
test('no advancement on a missing or mismatched receipt',async()=>{
  const n=network()
  const tx=makeTx(98)
  n.add(98,tx)
  n.receipts.get(tx.hash).blockHash=hash(1327)
  await assert.rejects(n.sync(blank(addr)),/Inconsistent/)
  n.receipts.clear()
  await assert.rejects(n.sync(blank(addr)),/receipt/)
})
test('same-height reorg removes orphan and follows the replacement',async()=>{
  const n=network()
  n.add(100,makeTx(100))
  let s=await n.sync(blank(addr))
  n.fork.set(100,hash(1100));n.blocks.delete(100)
  n.add(100,makeTx(100,{blockHash:hash(1100),hash:hash(991)}))
  s=await n.sync(s)
  assert.equal(s.transactions.length,0)
  assert.equal(s.balance,null)
  s=await n.sync(s)
  assert.deepEqual(s.transactions.map(t=>t.hash),[hash(991)])
})
test('different parent on the next block rewinds, finalized history is protected',async()=>{
  const n=network()
  let s=await n.sync(blank(addr))
  n.head=101;n.fork.set(100,hash(1200))
  s=await n.sync(s)
  assert.equal(s.trail.at(-1).number,99)
  s=await n.sync(s)
  assert.equal(s.trail.at(-1).number,101)
  assert.throws(()=>applyPage({...s,finalized:101},{rewind:true}),/Finalized checkpoint/)
})
test('replacing the entire first window preserves its start during a long disconnect',async()=>{
  const n=network()
  let s=await n.sync(blank(addr))
  n.head=123
  for(let i=95;i<=100;i++) n.fork.set(i,hash(i+1000))
  n.add(95,makeTx(95,{blockHash:hash(1095)}))
  for(let i=0;i<6;i++) s=await n.sync(s)
  assert.equal(s.restart,95)
  s=await n.sync(s)
  assert.equal(s.first.number,95)
  assert.equal(s.transactions[0].block,95)
})
test('manual historical scan extends the range without moving the live cursor',async()=>{
  const n=network()
  n.add(91,makeTx(91))
  let s=await n.sync(blank(addr))
  const earlier=await queryWallet({address:addr,before:s.first},n.call)
  s=applyPage(s,earlier,true)
  assert.equal(s.transactions[0].block,91)
  assert.equal(s.first.number,89)
  assert.equal(s.trail.at(-1).number,100)
  await assert.rejects(queryWallet({address:addr,before:{...s.first,parent:hash(4)}},n.call),/Chain changed/)
})
test('stale RPC cannot lower finality, head or change network',async()=>{
  const n=network()
  const s=await n.sync(blank(addr))
  n.finalized=93
  await assert.rejects(n.sync(s),/Stale/)
  n.head=99
  await assert.rejects(n.sync(s),/Inconsistent/)
  await assert.rejects(queryWallet({address:addr},async()=> '0x1'),/Wrong network/)
})
test('unknown, unrelated and malformed hashes are rejected',async()=>{
  const n=network()
  n.add(99,makeTx(99,{to:sender}))
  await assert.rejects(queryWallet({address:addr,hash:hash(1)},n.call),/not found/)
  await assert.rejects(queryWallet({address:addr,hash:makeTx(99).hash},n.call),/not a native/)
  await assert.rejects(queryWallet({address:addr,hash:'0x1234'},n.call),/Invalid/)
})
test('HTTP endpoint validates requests before making network calls',async()=>{
  const n=network()
  const server=service({},()=>n.call)
  const post=(input,extra={})=>server.fetch(new Request('https://app.test/api/watch',{method:'POST',
    headers:{'Content-Type':'application/json',...extra},body:JSON.stringify(input)}))
  assert.equal((await post({address:'not an address'})).status,400)
  assert.equal((await post({address:addr,cursor:{number:-1,hash:hash(2)}})).status,400)
  assert.equal((await post({address:addr},{'Sec-Fetch-Site':'cross-site'})).status,403)
  assert.equal(n.calls.length,0)
  const response=await post({address:addr})
  assert.equal(response.status,200)
  assert.equal((await response.json()).head,100)
  assert.equal(response.headers.get('Cache-Control'),'no-store')
})
test('RPC request rejects rate limiting and incorrect response IDs',async()=>{
  await assert.rejects(rpcClient('https://rpc.test',async()=>new Response(null,{status:429}))('eth_chainId'),/rate limit/)
  await assert.rejects(rpcClient('https://rpc.test',async()=>Response.json({id:2,result:'0x1'}))('eth_chainId'),/provider/)
})
test('simulation changes balance at inclusion only and reaches finality',()=>{
  const start=100000
  const results=[1000,10000,20000].map(t=>demoState(start,[start+1000],start+t))
  assert.deepEqual(results.map(s=>status(s.transactions[0],s)),['Pending','Included','Finalized'])
  assert.equal(BigInt(results[0].balance)-BigInt(results[1].balance),UNIT/20n)
  assert.equal(results[1].balance,results[2].balance)
  assert.equal(DEMO.length,42)
})
