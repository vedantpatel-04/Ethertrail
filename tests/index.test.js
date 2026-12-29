import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Archive} from '../server/archive.js'
import {Monitor,localIndex} from '../server/monitor.js'
import {queryWallet} from '../server/chain.js'
import {network,addr,sender,hash,makeTx} from './fixture.js'

function setup(t,n=network()) {
  const db=new Archive(':memory:')
  const monitor=new Monitor(db,n.call,{url:null})
  t.after(()=>{monitor.stop();db.close()})
  const request=(action,fields={})=>monitor.action({action,address:addr,...fields})
  return {db,monitor,request,n}
}

test('SQLite reopens the durable cursor, transactions and address label after restart',async t=>{
  const folder=mkdtempSync(join(tmpdir(),'ethertrail-'))
  const path=join(folder,'restart.sqlite')
  let db=new Archive(path)
  t.after(()=>{db.close();rmSync(folder,{recursive:true,force:true})})
  const n=network()
  db.add(addr,'Faucet')
  n.add(99,makeTx(99))
  db.commit(addr,await queryWallet({address:addr},n.call))
  db.close()
  n.head=107
  n.add(102,makeTx(102))
  n.add(107,makeTx(107))
  db=new Archive(path)
  const worker=new Monitor(db,n.call,{url:null})
  assert.equal(db.list()[0].label,'Faucet')
  assert.equal(worker.read(addr).verified,false)
  await worker.sync(addr)
  assert.equal(db.snapshot(addr).trail.at(-1).number,106)
  await worker.sync(addr)
  assert.deepEqual(db.snapshot(addr).transactions.map(x=>x.block),[107,102,99])
  worker.stop()
})

test('transaction rollback keeps both transfers and checkpoint unchanged after a write failure',async t=>{
  const {db,n}=setup(t)
  db.add(addr,'demo')
  n.add(96,makeTx(96));n.add(97,makeTx(97))
  const page=await queryWallet({address:addr},n.call)
  db.db.exec("CREATE TRIGGER inject BEFORE INSERT ON transfers WHEN NEW.height=97 BEGIN SELECT RAISE(ABORT,'test failure'); END")
  assert.throws(()=>db.commit(addr,page),/test failure/)
  assert.equal(db.snapshot(addr).total,0)
  assert.equal(db.checkpoint(addr).first,null)
  db.db.exec('DROP TRIGGER inject')
  db.commit(addr,page)
  assert.equal(db.snapshot(addr).total,2)
})

test('server watches two wallets without an open client and reuses shared RPC calls',async t=>{
  const {db,n,monitor}=setup(t)
  n.add(100,makeTx(100))
  for(const address of [addr,sender]) {
    db.add(address,'test')
    monitor.attach(address)
  }
  monitor.start()
  await Promise.all([...monitor.jobs.values()].map(j=>j.queue))
  assert.equal(n.calls.filter(c=>c[0]==='eth_getBlockByNumber' && c[2]===true).length,6)
  assert.equal(n.calls.filter(c=>c[0]==='eth_getBalance').length,2)
  assert.equal(db.snapshot(addr).total,1)
  assert.equal(db.snapshot(sender).total,1)
  n.head=105;n.add(104,makeTx(104))
  monitor.wake(true)
  await Promise.all([...monitor.jobs.values()].map(j=>j.queue))
  assert.equal(db.snapshot(sender).total,2)
  await monitor.action({action:'forget',address:addr})
  assert.equal(db.history(addr).transactions.length,0)
  assert.equal(db.snapshot(sender).total,2)
})

test('offline retry preserves ledger and does not report a cached balance as live',async t=>{
  const {n,request,monitor}=setup(t)
  await request('add')
  await monitor.jobs.get(addr).queue
  const initial=await request('read')
  n.head=105;n.outage=103
  const offline=await request('refresh')
  assert.equal(offline.verified,false)
  assert.deepEqual(offline.state,initial.state)
  assert.match(offline.error,/unavailable/)
  n.outage=null
  const recovered=await request('refresh')
  assert.equal(recovered.verified,true)
  assert.equal(recovered.state.head,105)
})

test('older scans, renaming and same-height replacements preserve the right history',async t=>{
  const {n,request,monitor,db}=setup(t)
  n.add(90,makeTx(90));n.add(100,makeTx(100))
  await request('add',{label:'Original'})
  await monitor.jobs.get(addr).queue
  await request('older')
  await request('add',{label:'Renamed'})
  assert.equal(db.list()[0].label,'Renamed')
  assert.deepEqual(db.snapshot(addr).transactions.map(tx=>tx.block),[100,90])
  n.fork.set(100,hash(200));n.blocks.delete(100)
  await request('refresh')
  assert.equal(db.snapshot(addr).balance,null)
  await request('refresh')
  assert.deepEqual(db.snapshot(addr).transactions.map(tx=>tx.block),[90])
})

test('pending rows update in place, untracking never removes a mined row',async t=>{
  const {n,monitor,request}=setup(t)
  await request('add')
  await monitor.jobs.get(addr).queue
  const tx=makeTx(101)
  n.lookups.set(tx.hash,{...tx,blockNumber:null,blockHash:null})
  const pending=await request('track',{hash:tx.hash})
  assert.equal(pending.state.transactions[0].block,null)
  n.head=101;n.add(101,tx)
  const mined=await request('refresh')
  assert.equal(mined.state.total,1)
  assert.equal(mined.state.transactions[0].block,101)
  const retained=await request('untrack',{hash:tx.hash})
  assert.equal(retained.state.total,1)
})

test('archive keyset pagination keeps 621 transfers including many at one height',async t=>{
  const {db,request,monitor}=setup(t)
  await request('add',{label:'Busy account'})
  await monitor.jobs.get(addr).queue
  for(let i=0;i<621;i++) db.store(addr,{hash:hash(i),block:123,index:i,value:String(i+1)})
  assert.equal(db.snapshot(addr).transactions.length,500)
  const items=[]
  let after=null
  do {
    const page=await request('history',{after})
    items.push(...page.transactions)
    after=page.after
    if(items.length===100) db.store(addr,{hash:hash(1000),block:124,index:0,value:'1'})
  } while(after)
  assert.deepEqual(items.map(tx=>tx.index),Array.from({length:621},(_,i)=>620-i))
  await assert.rejects(request('history',{after:{block:-1,index:0}}),/Invalid/)
})

test('forget during an in-flight scan cannot recreate the removed wallet',async t=>{
  let release
  const gate=new Promise(resolve=>{release=resolve})
  const n=network(),call=n.call
  n.call=async(...args)=>{await gate;return call(...args)}
  const {request,monitor,db}=setup(t,n)
  await request('add')
  const queued=monitor.jobs.get(addr).queue
  await request('forget')
  release()
  await queued
  assert.equal(db.list().length,0)
  assert.equal(monitor.active,false)
})

test('local index requires same-origin JSON and rejects unknown inputs',async t=>{
  const {monitor,db}=setup(t)
  const endpoint='http://127.0.0.1:4178/api/index'
  const send=(data,origin='http://127.0.0.1:4178',type='application/json')=>{
    const r=new Request(endpoint,{method:'POST',headers:{'content-type':type,origin},body:JSON.stringify(data)})
    return localIndex(r,monitor)
  }
  const data={action:'add',address:addr}
  assert.equal((await send(data,'https://other.test')).status,403)
  assert.equal((await send(data,undefined,'text/plain')).status,415)
  assert.equal((await send({...data,address:'bad'})).status,400)
  assert.equal((await send({...data,label:'x'.repeat(33)})).status,400)
  assert.equal(db.list().length,0)
  assert.equal((await send(data)).status,200)
  await monitor.jobs.get(addr).queue
  const r=await send({action:'read',address:addr})
  assert.equal((await r.json()).state.head,100)
  assert.equal(r.headers.get('cache-control'),'no-store')
})

test('new head signals during an outage respect backoff',async t=>{
  const {request,monitor,n}=setup(t)
  n.outage=100
  await request('add')
  const job=monitor.jobs.get(addr)
  await job.queue
  const calls=n.calls.length
  monitor.wake(true)
  await job.queue
  assert.equal(n.calls.length,calls)
  assert.ok(job.retryAt>Date.now())
})

test('a submitted hash survives delayed propagation and merges into one outgoing transfer',async t=>{
  const {request,monitor,n,db}=setup(t)
  await request('add')
  const job=monitor.jobs.get(addr)
  await job.queue
  const before=db.snapshot(addr)
  const tx=makeTx(101,{from:addr,to:sender})
  const submit=()=>request('register',{hash:tx.hash})
  await submit()
  await submit()
  await job.queue
  assert.deepEqual(db.snapshot(addr).awaiting,[tx.hash])
  assert.deepEqual(db.snapshot(addr).transactions,[])
  assert.equal(db.snapshot(addr).balance,before.balance)
  n.lookups.set(tx.hash,{...tx,blockHash:null,blockNumber:null})
  const pending=await request('refresh')
  assert.deepEqual(pending.state.awaiting,[])
  assert.equal(pending.state.transactions[0].block,null)
  assert.equal(pending.state.transactions[0].from,addr)
  n.head=101
  n.add(101,tx)
  await request('refresh')
  await submit()
  await job.queue
  assert.equal(db.snapshot(addr).total,1)
  assert.deepEqual(db.snapshot(addr).awaiting,[])
  assert.equal(db.snapshot(addr).transactions[0].block,101)
})

test('queued hashes share capacity with pending transfers and can be forgotten',async t=>{
  const {request,monitor,n,db}=setup(t)
  const save=i=>request('register',{hash:hash(i)})
  await assert.rejects(save(1),/not found/)
  await request('add')
  await monitor.jobs.get(addr).queue
  await assert.rejects(save(0),/Invalid/)
  const tx=makeTx(102)
  n.lookups.set(tx.hash,{...tx,blockNumber:null,blockHash:null})
  await request('track',{hash:tx.hash})
  await save(1);await save(2);await save(2)
  await assert.rejects(save(3),/Three/)
  await request('untrack',{hash:hash(1)})
  await save(3)
  assert.deepEqual(db.waiting(addr),[hash(2),hash(3)])
  await request('forget')
  assert.deepEqual(db.waiting(addr),[])
})

test('a wallet submission cannot turn into an incoming pending transaction',async t=>{
  const {request,monitor,n}=setup(t)
  await request('add')
  const job=monitor.jobs.get(addr)
  await job.queue
  const incoming=makeTx(105)
  n.lookups.set(incoming.hash,{...incoming,blockNumber:null,blockHash:null})
  await request('register',{hash:incoming.hash})
  await job.queue
  const result=await request('read')
  assert.match(result.warning,/expected sender/)
  assert.equal(result.state.total,0)
  assert.deepEqual(result.state.awaiting,[])
})

test('a submitted hash is followed again if its block is replaced before finality',async t=>{
  const {request,n,monitor,db}=setup(t)
  await request('add')
  const job=monitor.jobs.get(addr)
  await job.queue
  const tx=makeTx(101,{from:addr,to:sender})
  n.head=101
  n.add(101,tx)
  await request('register',{hash:tx.hash})
  await job.queue
  assert.deepEqual(db.waiting(addr),[])
  assert.equal(db.snapshot(addr).total,1)
  n.fork.set(101,hash(201))
  n.blocks.delete(101)
  n.lookups.delete(tx.hash)
  const removed=await request('refresh')
  assert.equal(removed.state.total,0)
  assert.deepEqual(removed.state.awaiting,[tx.hash])
  n.lookups.set(tx.hash,{...tx,blockNumber:null,blockHash:null})
  const returned=await request('refresh')
  assert.deepEqual(returned.state.awaiting,[])
  assert.equal(returned.state.transactions[0].block,null)
  n.head=102
  n.finalized=102
  n.add(102,makeTx(102,{from:addr,to:sender,hash:tx.hash}))
  const settled=await request('refresh')
  assert.deepEqual(settled.state.transactions.map(x=>x.block),[102])
  assert.equal(db.db.prepare('SELECT COUNT(*) AS n FROM submissions').get().n,0)
})
