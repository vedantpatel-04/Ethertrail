import {queryWallet,CHAIN_ID} from '../server/chain.js'
import {UNIT,applyPage} from '../web/ledger.js'

const addr='0x'+'ab'.repeat(20)
const sender='0x'+'10'.repeat(20)
const hex=n=>'0x'+n.toString(16)
const hash=n=>'0x'+n.toString(16).padStart(64,'0')
const makeTx=(n,overrides={})=>({hash:hash(5000+n),from:sender,to:addr,value:hex(UNIT/20n),transactionIndex:'0x0',
  blockNumber:hex(n),blockHash:hash(n),...overrides})

function network() {
  const node={head:100,finalized:94,blocks:new Map(),fork:new Map(),receipts:new Map(),lookups:new Map(),balances:new Map(),calls:[]}
  node.add=(n,tx,success=true)=>{
    node.blocks.set(n,[...(node.blocks.get(n)||[]),tx])
    node.lookups.set(tx.hash,tx)
    node.receipts.set(tx.hash,{transactionHash:tx.hash,blockHash:tx.blockHash,blockNumber:hex(n),status:success?'0x1':'0x0'})
  }
  node.call=async(method,...params)=>{
    node.calls.push([method,...params])
    const [key,full]=params
    if (method==='eth_chainId') return hex(CHAIN_ID)
    if (method==='eth_getBalance') return hex(node.balances.get(Number(params[1]))??(3n*UNIT+1n))
    if (method==='eth_getTransactionReceipt') return node.receipts.get(key)??null
    if (method==='eth_getTransactionByHash') return node.lookups.get(key)??null
    if (method==='eth_getBlockByNumber') {
      const n=key==='latest'?node.head:key==='finalized'?node.finalized:Number(key)
      if(n===node.outage) throw Error('Network lost')
      return {hash:node.fork.get(n)??hash(n),parentHash:node.fork.get(n-1)??hash(n-1),
        number:hex(n),timestamp:hex(1730000000+n),transactions:full?node.blocks.get(n)??[]:[]}
    }
    throw Error('Unexpected method '+method)
  }
  node.sync=async state=>applyPage(state,await queryWallet({address:addr,cursor:state.trail.at(-1),restart:state.restart},node.call))
  return node
}
export {network,addr,sender,hash,makeTx,hex}
