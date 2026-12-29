const shelfKey='ethertrail:sepolia:wallets:v2'
const oldKey='ethertrail:sepolia:v1'
const validSnapshot=s=>s && /^0x[0-9a-f]{40}$/.test(s.address) && Array.isArray(s.trail) && Array.isArray(s.transactions) &&
   (s.balance===null || /^\d+$/.test(s.balance)) && s.transactions.every(tx=>
      tx && /^0x[0-9a-f]{64}$/.test(tx.hash) && /^\d+$/.test(tx.value) &&
      /^0x[0-9a-f]{40}$/.test(tx.from) && (tx.to===null||/^0x[0-9a-f]{40}$/.test(tx.to)))

export class WalletShelf {
  constructor(storage) {
    this.storage=storage
    this.entries=new Map()
    this.selected=null
    this.persisted=true
    try {
      const data=JSON.parse(storage.getItem(shelfKey))
      if(data) {
        for(const item of data.wallets.slice(0,8)) {
          if(validSnapshot(item.state) && typeof item.label==='string') this.entries.set(item.state.address,item)
        }
        this.selected=this.entries.has(data.selected)?data.selected:null
      } else {
        const old=JSON.parse(storage.getItem(oldKey))
        if(validSnapshot(old)) {
          this.save(old,'')
          if(this.persisted) storage.removeItem(oldKey)
        }
      }
    } catch {this.persisted=false}
  }
  list() {
    return [...this.entries.values()].map(w=>({address:w.state.address,label:w.label}))
  }
  read(address) {return this.entries.get(address)?.state}
  save(state,label) {
    const old=this.entries.get(state.address)
    if(!old && this.entries.size>=8) throw new Error('Remove a wallet before adding a ninth address.')
    this.entries.set(state.address,{state,label:label??old?.label??''})
    this.select(state.address)
  }
  select(address) {
    this.selected=address
    try {
      this.storage.setItem(shelfKey,JSON.stringify({wallets:[...this.entries.values()],selected:address}))
      this.persisted=true
    } catch {this.persisted=false}
  }
  forget(address) {
    this.entries.delete(address)
    this.select(this.selected===address?null:this.selected)
  }
}

export async function indexRequest(action,address,options={}) {
  const res=await fetch('/api/index',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({action,address,...options}),signal:AbortSignal.timeout(35000)})
  let data
  try {data=await res.json()} catch {throw new Error('The local wallet server is unavailable.')}
  if(!res.ok) throw new Error(data.error||'Unable to update wallet.')
  return data
}

export function transitions(previous,next) {
  const tip=previous?.trail.at(-1)
  if(!tip || previous.address!==next.address) return []
  const last=new Map(previous.transactions.map(tx=>[tx.hash,tx]))
  const result=[]
  for(const tx of next.transactions) {
    const old=last.get(tx.hash)
    last.delete(tx.hash)
    if(!old && tx.block!==null && tx.block<=tip.number) continue
    let event=null
    if(tx.block===null) {
      if(!old) event='Pending'
    } else if(!old || old.block===null || old.blockHash!==tx.blockHash) {
      event=tx.failed?'Failed':tx.block<=next.finalized?'Finalized':'Included'
    } else if(!tx.failed && tx.block>previous.finalized && tx.block<=next.finalized) event='Finalized'
    if(event) result.push({tx,event})
  }
  const current=next.trail.at(-1)?.number ?? next.restart-1
  for(const tx of last.values()) {
    if(tx.block!==null && tx.block>current && tx.block>previous.finalized) result.push({tx,event:'Removed by reorg'})
  }
  return result
}
