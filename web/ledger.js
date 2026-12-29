export const DEMO = '0x71c7656ec7ab88b098defb751b7401b5f6d8976f'
export const UNIT = 10n**18n

export function blank(address) {
  return {address, first:null, trail:[], transactions:[], balance:null, head:null, finalized:null, updated:null, trimmed:false}
}
export function direction(tx,address) {
  return tx.from === address ? tx.to === address ? 'Self' : 'Sent' : 'Received'
}
export function status(tx, state) {
  if (tx.block === null) return 'Pending'
  if (tx.failed) return 'Failed'
  return tx.block <= state.finalized ? 'Finalized' : 'Included'
}
export function checkTracked(state,tx) {
  if(tx.block===null) return
  if(tx.block>(state.trail.at(-1)?.number??-1))
    throw new Error('The dashboard has not reached this block yet. Wait for sync.')
  const block=state.trail.find(item=>item.number===tx.block)
  if(block && block.hash!==tx.blockHash)
    throw new Error('The transfer and saved balance refer to different blocks. Wait for sync.')
  if(!block && tx.block>state.finalized)
    throw new Error('This block is outside the saved history. Scan earlier blocks or wait for finality.')
}
export function eth(value, digits=18) {
  const n = BigInt(value)
  const fraction = (n%UNIT).toString().padStart(18,'0').slice(0,digits).replace(/0+$/,'')
  if (n && n < 10n**BigInt(18-digits)) return '<0.'+'0'.repeat(digits-1)+'1'
  return (n/UNIT).toLocaleString('en-US')+(fraction ? '.'+fraction : '')
}
export function merge(state, added) {
  const map = new Map(state.transactions.map(tx=>[tx.hash,tx]))
  for (const tx of added) map.set(tx.hash,tx)
  const rows = [...map.values()].sort((a,b) =>
    (b.block ?? Infinity)-(a.block ?? Infinity) || (b.index || 0)-(a.index || 0))
  return {...state,transactions:rows.slice(0,500),trimmed:state.trimmed || rows.length > 500}
}
export function applyPage(state, page, older=false, now=Date.now()) {
  const tip = state.trail.at(-1)
  if (page.rewind) {
    if (!tip || tip.number <= state.finalized) throw new Error('Finalized checkpoint mismatch. Waiting for a consistent RPC response.')
    const trail = state.trail.slice(0,-1)
    const first = state.first?.number === tip.number ? null : state.first
    return {...state,trail,first,balance:null,updated:null,restart:trail.length ? null : tip.number,
      transactions:state.transactions.filter(tx=>tx.block === null || tx.block < tip.number)}
  }
  const blocks = page.blocks
  const chain = older ? [...blocks,state.first] : [...(tip ? [tip] : []),...blocks]
  for(let i=1;i<chain.length;i++) {
    if (chain[i-1].hash !== chain[i].parent || chain[i-1].number+1 !== chain[i].number)
      throw new Error('Disconnected blocks. Retrying sync.')
  }
  if (older) {
    const extra = blocks.filter(b=>b.number >= state.finalized && b.number < state.trail[0].number)
    return merge({...state,first:blocks[0],trail:[...extra,...state.trail]},page.transactions)
  }
  const all = [...state.trail,...blocks]
  const last = all.at(-1)
  const settled = all.find(block=>block.number===page.finalized)
  if(settled && page.finalizedHash && settled.hash!==page.finalizedHash)
    throw new Error('The finalized block conflicts with saved history. Waiting for a consistent provider response.')
  if (!last || (state.finalized != null && page.finalized < state.finalized)) throw new Error('Stale network response. Retrying.')
  const floor = Math.min(last.number,page.finalized)
  return merge({...state, restart:null, first: state.first || blocks[0], trail:all.filter(b=>b.number>=floor),
    balance:page.balance,head:page.head,finalized:page.finalized,updated:now},page.transactions)
}

function sampleHex(seed, size) {
  let value = ''
  while(value.length < size) {
    seed = (Math.imul(seed,1664525)+1013904223)>>>0
    value += seed.toString(16).padStart(8,'0')
  }
  return '0x'+value.slice(0,size)
}

export function demoState(start, attempts=[], now=Date.now()) {
  const base = 12487326
  const elapsed = Math.max(0,Math.floor((now-start)/1000))
  const block = base + Math.floor(elapsed/5)
  const seconds = Math.floor(start/1000)
  const stamp = n => ({number:n,hash:sampleHex(n,64),parent:sampleHex(n-1,64),time:seconds+(n-base)*5})
  const rows = [
    [1, 0.32], [73,-0.05], [145,0.8], [312,-0.12],
    [561,0.042], [818,-0.15], [1025,0.625], [1551,0.1],
    [1826,-0.08], [3023,0.75], [4054,0.3], [6215,-0.025]
  ].map(([depth,value],i)=>({
    hash:sampleHex(105+i*47431,64), block:base-depth, time:stamp(base-depth).time,
    from:value < 0 ? DEMO : sampleHex(905192+i*37271,40),
    to:value > 0 ? DEMO : sampleHex(902917+i*87215,40),
    value:String(BigInt(Math.round(Math.abs(value)*10000))*(UNIT/10000n)), failed:false
  }))
  let balance = 2486200000000000000n
  for (const entry of attempts) {
    const at=entry.at??entry
    const value=entry.value??String(UNIT/20n)
    const height = base + Math.ceil((at-start)/5000)+1
    const included = block >= height
    if(included) balance -= BigInt(value)
    rows.unshift({hash:sampleHex(at,64),from:DEMO,to:entry.to??sampleHex(27298132,40),value,
      time:included ? stamp(height).time : Math.floor(at/1000),block:included ? height:null,failed:false})
  }
  const finalized = block-2
  return {...blank(DEMO),head:block,finalized,first:stamp(base-6500),trail:[stamp(block)],
    balance:String(balance),transactions:rows,updated:now}
}
