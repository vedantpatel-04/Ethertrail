import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {mkdtempSync,rmSync,writeSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {Archive} from '../server/archive.js'
import {Monitor} from '../server/monitor.js'
import {network,addr,hash,hex,makeTx} from './fixture.js'

const before={block:100,blockHash:hash(100),balanceWei:'1000000000000000001',rows:[]}
const transfer=makeTx(101)
const after={block:101,blockHash:hash(101),
  balanceWei:String(BigInt(before.balanceWei)+BigInt(transfer.value)),
  rows:[{address:addr,hash:transfer.hash,height:101,position:0,blockHash:hash(101)}]}
const boundaries=['before-commit','after-commit']
const childFlag='--ethertrail-crash-child'

function fixture() {
  const node=network()
  node.balances.set(before.block,BigInt(before.balanceWei))
  node.balances.set(after.block,BigInt(after.balanceWei))
  return node
}

function advance(node) {
  node.head=after.block
  node.finalized=before.block
  node.add(after.block,transfer)
}

function saved(archive) {
  const {head,balance,trail,total,transactions}=archive.snapshot(addr)
  const tip=trail.at(-1)
  const rows=archive.db.prepare('SELECT address,hash,height,position,payload FROM transfers').all()
    .map(({payload,...row})=>({...row,blockHash:JSON.parse(payload).blockHash}))
  assert.equal(tip.number,head)
  assert.equal(rows.length,total)
  for(const tx of transactions) {
    assert.equal(tx.failed,false)
    assert.equal(tx.value,String(BigInt(transfer.value)))
    assert.equal(tx.to,addr)
  }
  assert.deepEqual(rows,transactions.map(tx=>({
    address:addr,hash:tx.hash,height:tx.block,position:tx.index,blockHash:tx.blockHash
  })))
  return {block:tip.number,blockHash:tip.hash,balanceWei:balance,rows}
}

async function runChild(path,boundary) {
  assert.ok(boundaries.includes(boundary))
  const archive=new Archive(path)
  archive.add(addr,'Crash test')
  const node=fixture()
  const monitor=new Monitor(archive,node.call)
  assert.equal((await monitor.action({action:'refresh',address:addr})).verified,true)
  assert.deepEqual(saved(archive),before)
  const observer=new Archive(path)
  assert.deepEqual(saved(observer),before)
  advance(node)

  const exec=archive.db.exec.bind(archive.db)
  let boundaryFailure
  archive.db.exec=sql=>{
    if(sql!=='COMMIT') return exec(sql)
    try {
      if(boundary==='after-commit') exec(sql)
      const writer=saved(archive)
      const reader=saved(observer)
      assert.deepEqual(writer,after)
      assert.deepEqual(reader,boundary==='before-commit'?before:after)
      // Capture the entire independently visible checkpoint, including the block trail.
      const committed=observer.checkpoint(addr)
      writeSync(1,JSON.stringify({boundary,writer,reader,committed})+'\n')
      // Hold the exact SQLite boundary until the parent kills this process.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,15000)
      throw Error('Timed out waiting for parent termination')
    } catch(error) {
      boundaryFailure=error
      throw error
    }
  }
  await monitor.action({action:'refresh',address:addr})
  throw boundaryFailure??Error('Monitor returned without reaching the crash boundary')
}

function killAtBoundary(path,boundary) {
  return new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[fileURLToPath(import.meta.url),childFlag,path,boundary],{
      stdio:['ignore','pipe','pipe']
    })
    let stdout='',stderr='',failure
    const timeout=setTimeout(()=>{
      failure=Error('Child did not reach the crash boundary within 10 seconds')
      child.kill('SIGKILL')
    },10000)
    child.stdout.setEncoding('utf8').on('data',chunk=>{
      stdout+=chunk
      if(stdout.includes('\n') && !child.killed) child.kill('SIGKILL')
    })
    child.stderr.setEncoding('utf8').on('data',chunk=>{stderr+=chunk})
    child.on('error',error=>{failure=error})
    child.once('close',(code,signal)=>{
      clearTimeout(timeout)
      try {
        if(failure) throw failure
        assert.deepEqual({code,signal},{code:null,signal:'SIGKILL'},stderr)
        resolve({signal,evidence:JSON.parse(stdout)})
      } catch(error) {
        reject(error)
      }
    })
  })
}

if(process.argv[2]===childFlag) {
  assert.equal(process.argv.length,5)
  await runChild(process.argv[3],process.argv[4])
} else {
  for(const boundary of boundaries) {
    test('Process-crash recovery '+boundary.replace('-',' ')+' (offline fixture)',async t=>{
      const folder=mkdtempSync(join(tmpdir(),'ethertrail-crash-'))
      const path=join(folder,'archive.sqlite')
      let reopened
      try {
        const {signal,evidence}=await killAtBoundary(path,boundary)
        const expectedCold=boundary==='before-commit'?before:after
        const {committed,...views}=evidence
        assert.deepEqual(views,{boundary,writer:after,reader:expectedCold})
        reopened=new Archive(path)
        const integrity=reopened.db.prepare('PRAGMA integrity_check').get().integrity_check
        assert.equal(integrity,'ok')
        assert.deepEqual(reopened.db.prepare('PRAGMA foreign_key_check').all(),[])
        assert.deepEqual(reopened.checkpoint(addr),committed)
        const cold=saved(reopened)
        assert.deepEqual(cold,expectedCold)
        const node=fixture()
        advance(node)
        const monitor=new Monitor(reopened,node.call)
        assert.equal(monitor.read(addr).verified,false)
        const coldOpenRequests=node.calls.length
        assert.equal(coldOpenRequests,0)

        const refresh=await monitor.action({action:'refresh',address:addr})
        assert.equal(refresh.verified,true)
        const resynced=saved(reopened)
        assert.deepEqual(resynced,after)
        const scannedBlocks=node.calls.filter(([method,,full])=>method==='eth_getBlockByNumber' && full)
          .map(([,block])=>Number(block))
        assert.deepEqual(scannedBlocks,boundary==='before-commit'?[after.block]:[])
        for(let i=0;i<2;i++) {
          const result=await monitor.action({action:'track',address:addr,hash:transfer.hash})
          assert.equal(result.verified,true)
          assert.deepEqual(saved(reopened),after)
        }
        const hashLookups=node.calls.filter(call=>call[0]==='eth_getTransactionByHash')
        assert.deepEqual(hashLookups,Array.from({length:2},()=>['eth_getTransactionByHash',transfer.hash]))
        const balanceCalls=node.calls.filter(([method])=>method==='eth_getBalance')
        assert.deepEqual(balanceCalls,[['eth_getBalance',addr,hex(resynced.block)]])
        const {rows,...recovered}=resynced
        t.diagnostic(JSON.stringify({boundary,signal,integrity,coldOpenRequests,
          coldBlock:cold.block,coldBlockHash:cold.blockHash,coldBalanceWei:cold.balanceWei,
          coldRows:cold.rows.length,...recovered,recoveredRows:rows.length,transferHash:rows[0].hash,
          balanceBlock:Number(balanceCalls[0][2]),scannedBlocks,repeatedHashLookups:hashLookups.length,
          rowsAfterReplay:saved(reopened).rows.length}))
      } finally {
        reopened?.close()
        rmSync(folder,{recursive:true,force:true})
      }
    })
  }
}
