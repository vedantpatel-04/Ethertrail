import {pathToFileURL} from 'node:url'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {rpcClient,queryWallet,balanceAt,WatchError,CHAIN_ID} from '../server/chain.js'
import {Archive} from '../server/archive.js'
import {Monitor} from '../server/monitor.js'
import {status,direction} from '../web/ledger.js'

const elapsed=start=>Math.round((performance.now()-start)*100)/100
const reference={
  to:'0xc3b5be6ca6384bef8a09f9c4b4b87187006e96e6',
  from:'0x159ca92b12f67e5676d82c238f4906692618a555',
  hash:'0x0a41027fbb6cbff4f50de18f7a61e3e90e0441f92430e29616b69809ce6e128c',
  block:10049383,
  requestedWei:'50000000000000000',
  senderExecutionFeeWei:'76567457253000'
}

async function verifyRestart(call,address,tx,balance,requestCount) {
  const folder=mkdtempSync(join(tmpdir(),'ethertrail-check-'))
  const file=join(folder,'check.sqlite')
  const options={url:null,atBlock:tx.block}
  let db,monitor
  function check(verified) {
    const result=monitor.read(address)
    if(result.error) throw new WatchError(result.error)
    const tip=result.state.trail.at(-1)
    if(result.verified!==verified || tip?.number!==tx.block || tip.hash!==tx.blockHash)
      throw new WatchError('The saved checkpoint does not match the transfer block.')
    if(result.state.balance!==balance) throw new WatchError('The saved balance differs from the transfer-block balance.')
    const rows=db.db.prepare('SELECT height,position,payload FROM transfers WHERE address=? AND hash=?').all(address,tx.hash)
    if(rows.length!==1 || rows[0].height!==tx.block || rows[0].position!==tx.index ||
      !isDeepStrictEqual(JSON.parse(rows[0].payload),tx))
      throw new WatchError('Expected exactly one matching transfer with the original receipt details.')
    return {rowCount:rows.length,block:tip.number,blockHash:tip.hash,balanceWei:result.state.balance}
  }
  try {
    db=new Archive(file)
    db.add(address,'Sepolia check')
    monitor=new Monitor(db,call,options)
    await monitor.sync(address)
    const matchingRows={before:check(true).rowCount}
    monitor.stop()
    db.close()
    db=null
    const before=requestCount()
    const opening=performance.now()
    db=new Archive(file)
    monitor=new Monitor(db,call,options)
    matchingRows.reopened=check(false).rowCount
    const openMs=elapsed(opening)
    const coldOpenRequests=requestCount()-before
    if(coldOpenRequests) throw new WatchError('The restart read contacted the provider before verifying local data.')
    const syncing=performance.now()
    await monitor.sync(address)
    matchingRows.resynced=check(true).rowCount
    const syncMs=elapsed(syncing)
    const repeating=performance.now()
    await monitor.action({action:'track',address,hash:tx.hash})
    const {rowCount,...checkpoint}=check(true)
    matchingRows.repeated=rowCount
    return {matchingRows,...checkpoint,
      verifiedAfterSync:true,coldOpenRequests,openMs,syncMs,repeatLookupMs:elapsed(repeating)}
  } finally {
    monitor?.stop()
    db?.close()
    rmSync(folder,{recursive:true,force:true})
  }
}

export async function inspectSepolia(client,address='0x'+'0'.repeat(40),hash) {
  let requests=0
  const call=(...args)=>{requests++;return client(...args)}
  const start=performance.now()
  const lookup=hash===undefined?null:(await queryWallet({address,hash},call)).transaction
  const lookupMs=lookup?elapsed(start):undefined
  const page=await queryWallet({address},call)
  const seen=lookup && page.transactions.find(row=>row.hash===lookup.hash)
  if(lookup?.block!=null && lookup.block>=page.blocks[0].number && !isDeepStrictEqual(lookup,seen))
    throw new WatchError('The block scan and transaction lookup disagree. Check again after sync.')
  const tx=seen??lookup
  let balanceWeiAtBlock,restart
  if(tx?.block!=null) {
    address=address.toLowerCase()
    balanceWeiAtBlock=tx.block===page.head?page.balance:await balanceAt(call,address,{number:tx.block,hash:tx.blockHash})
    restart=await verifyRestart(call,address,tx,balanceWeiAtBlock,()=>requests)
  }
  return {
    head:page.head,headHash:page.blocks.at(-1).hash,finalized:page.finalized,balanceWei:page.balance,
    checkedBlocks:page.blocks.length,transfers:page.transactions.length,
    transaction:tx?{hash:tx.hash,from:tx.from,to:tx.to,direction:direction(tx,address.toLowerCase()),status:status(tx,page),
      receiptStatus:tx.block===null?null:tx.failed?'0x0':'0x1',balanceWeiAtBlock,
      requestedWei:tx.value,senderExecutionFeeWei:tx.executionFee??null,block:tx.block,blockHash:tx.blockHash??null}:undefined,
    restart,lookupMs,rpcRequests:requests,elapsedMs:elapsed(start)
  }
}

export async function inspectReferenceSepolia(client) {
  const result=await inspectSepolia(client,reference.to,reference.hash)
  const {transaction,restart}=result
  if(transaction?.receiptStatus!=='0x1')
    throw new WatchError('The Sepolia reference transfer requires a successful mined receipt.')
  if(Object.entries(reference).some(([field,expected])=>transaction[field]!==expected))
    throw new WatchError('The Sepolia result does not match the documented reference transfer.')
  if(!restart?.verifiedAfterSync)
    throw new WatchError('The Sepolia reference transfer requires a verified SQLite restart.')
  return {...result,chainId:CHAIN_ID,verifiedAtUtc:new Date().toISOString(),
    explorerUrl:'https://sepolia.etherscan.io/tx/'+reference.hash}
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  const start=performance.now()
  try {
    const [address,hash]=process.argv.slice(2)
    const client=rpcClient(process.env.SEPOLIA_RPC_URL || undefined)
    if(address==='--reference' && process.argv.length!==3)
      throw new WatchError('Use --reference without an address or transaction hash.',400)
    const result=await (address==='--reference'?inspectReferenceSepolia(client):inspectSepolia(client,address,hash))
    console.log(JSON.stringify(result,null,2))
  } catch(err) {
    console.error('Sepolia read check failed after',elapsed(start),'ms.',err instanceof WatchError?err.message:err.cause?.code||'Unable to complete the read or SQLite check.')
    process.exitCode=1
  }
}
