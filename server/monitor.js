import {queryWallet,WatchError} from './chain.js'
import {watchHeads} from '../web/heads.js'
import {checkTracked} from '../web/ledger.js'

function sharePending(call) {
  const inflight=new Map()
  return (method,...params)=>{
    const key=JSON.stringify([method,params])
    if(!inflight.has(key)) {
      const response=Promise.resolve().then(()=>call(method,...params)).finally(()=>inflight.delete(key))
      inflight.set(key,response)
    }
    return inflight.get(key)
  }
}

function safeError(e) {
  return e instanceof WatchError ? e.message : 'Sepolia is unavailable. The last saved block is unchanged.'
}

export class Monitor {
  constructor(archive,call,{url,notify=()=>{},subscribe=watchHeads,atBlock}={}) {
    this.archive=archive
    this.atBlock=atBlock
    this.call=sharePending(call)
    this.notify=notify
    this.subscribe=subscribe
    this.url=url
    this.jobs=new Map()
    this.active=false
    this.connected=false
    for(const {address} of archive.list()) this.attach(address)
  }
  attach(address) {
    this.jobs.set(address,{queue:Promise.resolve(),syncing:false,failures:0,retryAt:0,
      warning:'',error:'',verified:false,next:null,queued:false})
  }
  start() {
    if(this.active || !this.jobs.size) return
    this.active=true
    this.poll=setInterval(()=>this.wake(false),8000)
    this.poll.unref?.()
    this.unsubscribe=this.subscribe({url:this.url,onHead:()=>this.wake(true),onStatus:live=>{
      this.connected=live
      this.notify()
    }})
    this.wake(true)
  }
  stop() {
    this.active=false
    clearInterval(this.poll)
    this.unsubscribe?.()
    this.connected=false
    for(const [address,job] of this.jobs) {
      clearTimeout(job.next)
      this.attach(address)
    }
  }
  wake(signal) {
    if(!this.active) return
    for(const [address,job] of this.jobs) {
      if(Date.now()<job.retryAt) continue
      if(!signal && this.connected && Date.now()-job.lastCheck<24000) continue
      this.sync(address,signal)
    }
  }
  exists(address,job) {return this.jobs.get(address)===job}
  serial(address,work) {
    const job=this.jobs.get(address)
    if(!job) return Promise.reject(new WatchError('Wallet not found.',404))
    const run=job.queue.then(async()=>{
      if(!this.exists(address,job)) return
      return work(job)
    })
    job.queue=run.catch(()=>{})
    return run
  }
  async refreshHashes(address,job,snapshot,page) {
    const waiting=this.archive.waiting(address)
    const tracked=[...this.archive.pending(address),...waiting]
    const trail=snapshot.trail.concat(page.blocks)
    const discard=[]
    let warning=''
    for(const hash of tracked) {
      if(!this.exists(address,job)) break
      if(page.transactions.some(tx=>tx.hash===hash)) continue
      let tx
      try {
        tx=(await queryWallet({address,hash},this.call)).transaction
      } catch(error) {
        if(error instanceof WatchError && error.status===404) {
          if(!waiting.includes(hash)) warning='The provider no longer reports a tracked hash. Pending is its last known status.'
          continue
        }
        if(waiting.includes(hash) && error instanceof WatchError && error.status===422) {
          discard.push(hash)
          warning='A tracked hash does not match this address. Check the transaction in your wallet.'
          continue
        }
        throw error
      }
      if(waiting.includes(hash) && tx.from!==address) {
        discard.push(hash)
        warning='A submitted hash did not match the expected sender. Check your wallet.'
        continue
      }
      if(tx.block===null ? !waiting.includes(hash) : tx.block>page.head) continue
      if(tx.block>page.finalized && tx.block<trail[0].number) {
        warning='A tracked transfer is outside the scanned blocks. Waiting for finality.'
        continue
      }
      checkTracked({trail,finalized:page.finalized},tx)
      page.transactions.push(tx)
    }
    return {warning,discard}
  }
  sync(address,signal=false) {
    const job=this.jobs.get(address)
    if(!job) return
    if(job.syncing) {
      job.queued ||= signal
      return job.queue
    }
    clearTimeout(job.next)
    job.syncing=true
    return this.serial(address,async()=>{
      let more=false
      try {
        const snapshot=this.archive.checkpoint(address)
        const cursor=snapshot.trail.at(-1)
        const page=await queryWallet({address,cursor,restart:snapshot.restart},this.call,this.atBlock)
        if(!this.exists(address,job)) return
        more=page.rewind || (page.blocks.at(-1)??cursor).number<page.head
        const updates=more?null:await this.refreshHashes(address,job,snapshot,page)
        if(!this.exists(address,job)) return
        this.archive.commit(address,page,false,updates?.discard)
        job.warning=updates?.warning??''
        job.verified=!page.rewind
        job.lastCheck=Date.now()
        job.error='';job.failures=0;job.retryAt=0
      } catch(error) {
        job.error=safeError(error)
        job.verified=false
        job.retryAt=Date.now()+Math.min(60000,8000*2**Math.min(3,job.failures++))
      } finally {
        job.syncing=false
        if(this.exists(address,job)) {
          if(this.active && !job.error && (more || job.queued)) {
            job.next=setTimeout(()=>this.sync(address),500)
            job.next.unref?.()
          }
          job.queued=false
          this.notify(address)
        }
      }
    })
  }
  read(address) {
    const job=this.jobs.get(address)
    if(!job) throw new WatchError('Wallet not found.',404)
    return {state:this.archive.snapshot(address),verified:job.verified,
      error:job.error,warning:job.warning,connected:this.connected}
  }
  async action(input) {
    const {action,address,hash}=input??{}
    if(action==='list') return {wallets:this.archive.list()}
    if(typeof address!=='string'||!/^0x[a-f0-9]{40}$/.test(address)) throw new WatchError('Invalid public address.',400)
    if(action==='add') {
      this.archive.add(address,input.label??'')
      const fresh=!this.jobs.has(address)
      if(fresh) this.attach(address)
      if(!this.active) this.start()
      else if(fresh) this.sync(address)
      this.notify()
      return this.read(address)
    }
    const job=this.jobs.get(address)
    if(!job) throw new WatchError('Wallet not found.',404)
    if(action==='forget') {
      this.archive.forget(address)
      this.jobs.delete(address)
      clearTimeout(job.next)
      if(!this.jobs.size) this.stop()
      this.notify()
      return {wallets:this.archive.list()}
    }
    if(action==='history') return this.archive.history(address,input.after)
    if(action==='register') {
      if(typeof hash!=='string'||!/^0x[a-f0-9]{64}$/.test(hash)||/^0x0+$/.test(hash)) throw new WatchError('Invalid transaction hash.',400)
      this.archive.register(address,hash)
      this.notify(address)
      this.sync(address,true)
    } else if(action==='refresh') await this.sync(address)
    else if(action==='older') {
      await this.serial(address,async current=>{
        const before=this.archive.checkpoint(address).first
        if(!before?.number) throw new WatchError('No earlier blocks available.',409)
        const page=await queryWallet({address,before},this.call)
        if(this.exists(address,current)) this.archive.commit(address,page,true)
      })
      this.notify(address)
    } else if(action==='track'||action==='untrack') {
      if(typeof hash!=='string'||!/^0x[a-f0-9]{64}$/.test(hash)) throw new WatchError('Invalid transaction hash.',400)
      await this.serial(address,async current=>{
        if(action==='untrack') {
          this.archive.untrack(address,hash)
          return
        }
        const {transaction}=await queryWallet({address,hash},this.call)
        if(!this.exists(address,current)) return
        try {checkTracked(this.archive.checkpoint(address),transaction)}
        catch(error) {throw new WatchError(error.message,409)}
        const pending=[...this.archive.pending(address),...this.archive.waiting(address)]
        if(transaction.block===null && pending.length>=3 && !pending.includes(hash))
          throw new WatchError('Only three pending hashes can be tracked at once.',409)
        this.archive.store(address,transaction)
      })
      this.notify(address)
    } else if(action!=='read') throw new WatchError('Unknown wallet action.',400)
    if(!this.exists(address,job)) throw new WatchError('Wallet changed. Refresh your watchlist.',409)
    return this.read(address)
  }
}

export async function localIndex(request,monitor) {
  const fail=(message,status)=>Response.json({error:message},{status,headers:{'cache-control':'no-store'}})
  if(request.method!=='POST') return fail('Use POST.',405)
  const origin=request.headers.get('origin')
  const hint=request.headers.get('sec-fetch-site')
  if((origin && origin!==new URL(request.url).origin) || (hint && hint!=='same-origin'))
    return fail('Same origin required.',403)
  if(request.headers.get('content-type')?.split(';')[0]!=='application/json') return fail('Expected JSON.',415)
  let data
  try {
    const body=await request.text()
    if(body.length>1024) return fail('Request too large.',413)
    data=JSON.parse(body)
  } catch {return fail('Invalid JSON.',400)}
  try {
    return Response.json(await monitor.action(data),{headers:{'cache-control':'no-store'}})
  } catch(e) {
    return fail(safeError(e),e instanceof WatchError?e.status:503)
  }
}
