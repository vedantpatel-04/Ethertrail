import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Archive} from '../server/archive.js'
import {Monitor} from '../server/monitor.js'
import {queryWallet,rpcClient} from '../server/chain.js'
import {inspectSepolia,inspectReferenceSepolia} from '../scripts/check-sepolia.mjs'
import {network,addr,sender,hash,makeTx,hex} from './fixture.js'

async function watching(t,n=network()) {
  const db=new Archive(':memory:')
  db.add(addr,'Test')
  const monitor=new Monitor(db,(...args)=>n.call(...args),{url:null})
  t.after(()=>{monitor.stop();db.close()})
  const run=(action,tx)=>monitor.action({address:addr,action,hash:tx?.hash})
  await monitor.sync(addr)
  return {n,db,monitor,run}
}

test('a historical transfer has its own balance, one durable row and no reads on cold open',async()=>{
  const n=network()
  const tx=makeTx(60)
  n.add(60,tx)
  n.add(60,makeTx(60,{hash:hash(866),transactionIndex:'0x1'}))
  n.balances.set(60,291n)
  const report=await inspectSepolia(n.call,addr,tx.hash)
  assert.equal(report.balanceWei,'3000000000000000001')
  assert.equal(report.transaction.balanceWeiAtBlock,'291')
  assert.equal(report.transaction.receiptStatus,'0x1')
  assert.deepEqual(report.restart.matchingRows,{before:1,reopened:1,resynced:1,repeated:1})
  assert.equal(report.restart.balanceWei,'291')
  assert.equal(report.restart.block,60)
  assert.equal(report.restart.blockHash,hash(60))
  assert.equal(report.restart.coldOpenRequests,0)
  assert.equal(report.restart.verifiedAfterSync,true)
  assert.ok(report.restart.openMs>=0 && report.restart.syncMs>=0 && report.lookupMs>=0)
})

test('the verification command refuses missing or inconsistent historical state',async()=>{
  for(const missing of [true,false]) {
    const n=network(),tx=makeTx(60)
    n.add(60,tx)
    let reads=0
    await assert.rejects(inspectSepolia((method,...args)=>{
      if(method==='eth_getBalance' && args[1]===hex(60)) return missing?null:hex(++reads)
      return n.call(method,...args)
    },addr,tx.hash),/balance/i)
  }
})

test('no mined checkpoint for pending hashes, contradictory block evidence or late receipts',async()=>{
  const n=network(),tx=makeTx(99)
  n.lookups.set(tx.hash,{...tx,blockNumber:null,blockHash:null})
  const pending=await inspectSepolia(n.call,addr,tx.hash)
  assert.equal(pending.transaction.status,'Pending')
  assert.equal(pending.restart,undefined)
  n.lookups.set(tx.hash,{...tx,blockNumber:null})
  await assert.rejects(queryWallet({address:addr,hash:tx.hash},n.call),/Inconsistent/)
  n.lookups.set(tx.hash,tx)
  await assert.rejects(inspectSepolia(n.call,addr,tx.hash),/receipt/i)
})

test('a changed header during receipt lookup cannot be accepted as canonical',async()=>{
  const n=network(),tx=makeTx(99)
  n.add(99,tx)
  await assert.rejects(queryWallet({address:addr,hash:tx.hash},async(method,...args)=>{
    const value=await n.call(method,...args)
    if(method==='eth_getTransactionReceipt') n.fork.set(99,hash(600))
    return value
  }),/changed/i)
})

test('a transfer mined during the initial lookup uses the receipt found in the subsequent scan',async()=>{
  const n=network(),tx=makeTx(100)
  n.add(100,tx)
  let first=true
  const report=await inspectSepolia((method,...args)=>{
    if(first && method==='eth_getTransactionByHash') {
      first=false
      return {...tx,blockNumber:null,blockHash:null}
    }
    return n.call(method,...args)
  },addr,tx.hash)
  assert.equal(report.transaction.status,'Included')
  assert.equal(report.restart.matchingRows.repeated,1)
})

test('the command rejects two balances for the same head and block hash',async()=>{
  const n=network(),tx=makeTx(100)
  n.add(100,tx)
  let reads=0
  await assert.rejects(inspectSepolia((method,...args)=>{
    if(method==='eth_getBalance') return ++reads===1?'0x1':'0x2'
    return n.call(method,...args)
  },addr,tx.hash),/balance/i)
})

test('a hash lookup never attaches a replacement block to a saved balance',async t=>{
  const {n,db,run}=await watching(t)
  const before=db.snapshot(addr)
  n.fork.set(100,hash(600))
  const replaced=makeTx(100,{blockHash:hash(600)})
  n.add(100,replaced)
  await assert.rejects(run('track',replaced),/block/i)
  assert.deepEqual(db.snapshot(addr),before)
})

test('manual tracking waits for finality outside the saved chain window',async t=>{
  const n=network()
  n.head=160
  n.finalized=100
  const {monitor,run}=await watching(t,n)
  const tx=makeTx(132)
  n.add(132,tx)
  await assert.rejects(run('track',tx),/finality|earlier/i)
  n.finalized=140
  await monitor.sync(addr)
  assert.equal((await run('track',tx)).state.total,1)
})

test('lookup-only receipt delays and provider outages preserve the pending row and saved balance',async t=>{
  for(const success of [true,false]) {
    const {n,db,run}=await watching(t)
    const tx=makeTx(60,{from:addr,to:sender})
    n.lookups.set(tx.hash,{...tx,blockNumber:null,blockHash:null})
    const before=(await run('track',tx)).state
    n.head++
    n.add(60,tx,success)
    const receipt=n.receipts.get(tx.hash)
    n.receipts.delete(tx.hash)
    for(let i=0;i<2;i++) {
      const result=await run('refresh')
      assert.equal(result.verified,false)
      assert.match(result.error,/receipt/i)
      assert.deepEqual(db.snapshot(addr),before)
    }
    n.outage=60
    assert.equal((await run('refresh')).verified,false)
    assert.deepEqual(db.snapshot(addr),before)
    n.outage=null
    n.receipts.set(tx.hash,receipt)
    const recovered=await run('refresh')
    assert.equal(recovered.verified,true)
    assert.equal(recovered.state.total,1)
    assert.equal(recovered.state.transactions[0].failed,!success)
    assert.equal(recovered.state.transactions[0].block,60)
    assert.equal(recovered.state.head,101)
  }
})

test('a conflicting finalized hash cannot promote a saved transfer on an unchanged head',async t=>{
  const {n,db,run}=await watching(t)
  n.head=102
  n.add(101,makeTx(101))
  const before=(await run('refresh')).state
  n.finalized=101
  const original=n.call
  n.call=async(method,...args)=>{
    const response=await original(method,...args)
    return args[0]==='finalized'?{...response,hash:hash(500)}:response
  }
  const result=await run('refresh')
  assert.equal(result.verified,false)
  assert.deepEqual(db.snapshot(addr),before)
})

test('stopping invalidates unfinished reads before closing the archive',async t=>{
  const {n,db,monitor}=await watching(t)
  const before=db.snapshot(addr)
  let release,entered
  const started=new Promise(resolve=>{entered=resolve})
  const gate=new Promise(resolve=>{release=resolve})
  const original=n.call
  n.head++
  n.call=async(...args)=>{entered();await gate;return original(...args)}
  let signals=0
  monitor.notify=()=>signals++
  const job=monitor.sync(addr)
  await started
  monitor.stop()
  release()
  await job
  assert.deepEqual(db.snapshot(addr),before)
  assert.equal(signals,0)
})

function referenceFixture(height=10049383,overrides={},success=true) {
  const n=network()
  const to='0xC3B5Be6Ca6384beF8A09F9C4B4B87187006e96E6'
  const tx=makeTx(height,{to,from:'0x159cA92b12F67E5676d82C238f4906692618A555',
    hash:'0x0a41027fbb6cbff4f50de18f7a61e3e90e0441f92430e29616b69809ce6e128c',
    transactionIndex:hex(61),...overrides})
  n.head=height+100
  n.finalized=height+20
  n.balances.set(height,1050000000000000000n)
  n.add(height,tx,success)
  Object.assign(n.receipts.get(tx.hash),{gasUsed:hex(21000),effectiveGasPrice:hex(3646069393)})
  return {n,tx}
}

test('offline replay of public Sepolia transfer fields with synthetic blocks and balances',async t=>{
  const {n,tx}=referenceFixture()
  const client=rpcClient('https://fixture.invalid',async(_,options)=>{
    const {id,method,params}=JSON.parse(options.body)
    assert.match(method,/^eth_(get|chainId)/)
    return Response.json({jsonrpc:'2.0',id,result:await n.call(method,...params)})
  })
  const result=await inspectReferenceSepolia(client)
  assert.equal(result.chainId,11155111)
  assert.equal(result.verifiedAtUtc,new Date(result.verifiedAtUtc).toISOString())
  assert.equal(result.explorerUrl,'https://sepolia.etherscan.io/tx/'+tx.hash)
  assert.equal(result.transaction.hash,tx.hash)
  assert.equal(result.transaction.from,tx.from.toLowerCase())
  assert.equal(result.transaction.to,tx.to.toLowerCase())
  assert.equal(result.transaction.block,10049383)
  assert.equal(result.transaction.blockHash,hash(10049383))
  assert.equal(result.transaction.senderExecutionFeeWei,'76567457253000')
  assert.equal(result.transaction.requestedWei,'50000000000000000')
  assert.equal(result.transaction.receiptStatus,'0x1')
  assert.equal(result.transaction.direction,'Received')
  assert.equal(result.restart.blockHash,result.transaction.blockHash)
  assert.equal(result.restart.balanceWei,'1050000000000000000')
  assert.deepEqual(result.restart.matchingRows,{before:1,reopened:1,resynced:1,repeated:1})
  assert.equal(result.rpcRequests,n.calls.length)
  t.diagnostic('Offline fixture only. '+JSON.stringify({lookupMs:result.lookupMs,elapsedMs:result.elapsedMs,
    rpcRequests:result.rpcRequests,...result.restart}))
})

test('the reference check rejects pending, failed and inconsistent transfers',async()=>{
  const pending=referenceFixture()
  pending.n.lookups.set(pending.tx.hash,{...pending.tx,blockNumber:null,blockHash:null})
  const failed=referenceFixture(undefined,{},false)
  for(const {n} of [pending,failed])
    await assert.rejects(inspectReferenceSepolia(n.call),/successful mined receipt/i)
  for(const {n} of [referenceFixture(10049384),referenceFixture(undefined,{value:'0x1'}),
    referenceFixture(undefined,{from:sender})])
    await assert.rejects(inspectReferenceSepolia(n.call),/documented reference transfer/i)
})

test('a restart fails if the provider goes down or changes the block before resync',async()=>{
  for(const outage of [true,false]) {
    const n=network(),tx=makeTx(60)
    n.add(60,tx)
    let reads=0
    await assert.rejects(inspectSepolia((method,...args)=>{
      if(method==='eth_chainId' && ++reads===4) {
        if(outage) throw Error('network lost')
        n.fork.set(60,hash(333))
      }
      return n.call(method,...args)
    },addr,tx.hash),/unavailable|checkpoint/i)
  }
})

test('the restart check finds its row beyond the 500 most recent transfers',async()=>{
  const n=network(),tx=makeTx(60)
  n.add(60,tx)
  for(let i=1;i<=501;i++) n.add(60,makeTx(60,{hash:hash(i),transactionIndex:hex(i)}))
  const result=await inspectSepolia(n.call,addr,tx.hash)
  assert.deepEqual(result.restart.matchingRows,{before:1,reopened:1,resynced:1,repeated:1})
})
