import test from 'node:test'
import assert from 'node:assert/strict'
import {watchHeads} from '../web/heads.js'
import {WalletShelf,transitions} from '../web/wallets.js'
import {blank,demoState} from '../web/ledger.js'
import {addr,sender,hash} from './fixture.js'

function harness() {
  const sockets=[],timers=new Map(),heads=[],states=[]
  class Socket {
    constructor() {this.sent=[];sockets.push(this)}
    send(body) {this.sent.push(JSON.parse(body))}
    deliver(data) {this.onmessage({data:JSON.stringify(data)})}
    close() {this.closed=true;this.onclose?.()}
  }
  function handshake(s) {
    s.onopen()
    s.deliver({id:1,result:'0xaa36a7'})
    s.deliver({id:2,result:'sub'})
  }
  function announce(s,n,subscription='sub') {
    s.deliver({method:'eth_subscription',params:{subscription,result:{number:'0x64',hash:hash(n)}}})
  }
  const stop=watchHeads({Socket,onHead:()=>heads.push(1),onStatus:active=>states.push(active),
    later:(fn,ms)=>{timers.set(fn,ms);return fn},cancel:fn=>timers.delete(fn)})
  function fire() {const [fn]=timers.keys();timers.delete(fn);fn()}
  return {sockets,timers,heads,states,stop,handshake,announce,fire}
}
test('subscription verifies Sepolia and handles replacements without duplicate notifications',()=>{
  const h=harness(),s=h.sockets[0]
  h.handshake(s)
  assert.deepEqual(s.sent.map(m=>m.method),['eth_chainId','eth_subscribe'])
  assert.deepEqual(s.sent[1].params,['newHeads'])
  assert.deepEqual(h.states,[true])
  h.announce(s,1);h.announce(s,1);h.announce(s,2,'other');h.announce(s,2)
  assert.equal(h.heads.length,3)
  h.stop()
  h.announce(s,3)
  assert.equal(h.heads.length,3)
  assert.equal(h.timers.size,0)
})
test('watchdog reconnects a stalled stream and resyncs even if a notification was lost',()=>{
  const h=harness(),s=h.sockets[0]
  h.handshake(s)
  assert.deepEqual([...h.timers.values()],[45000])
  h.fire()
  assert.equal(s.closed,true)
  assert.deepEqual(h.states,[true,false])
  assert.deepEqual([...h.timers.values()],[2000])
  h.fire();h.handshake(h.sockets[1]);h.announce(s,99)
  assert.equal(h.heads.length,2)
  assert.deepEqual(h.states,[true,false,true])
  h.stop()
})
test('mainnet and invalid subscriptions never trigger wallet queries',()=>{
  const h=harness(),s=h.sockets[0]
  s.onopen();s.deliver({id:1,result:'0x1'})
  assert.equal(s.closed,true)
  assert.equal(s.sent.length,1)
  h.fire()
  h.sockets[1].onopen()
  h.sockets[1].deliver({error:{code:1}})
  assert.equal(h.heads.length,0)
  h.stop()
})

function memory() {
  const data=new Map()
  return {getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)}
}

test('legacy browser history migrates and independently resumes both wallets',()=>{
  const storage=memory()
  storage.setItem('ethertrail:sepolia:v1',JSON.stringify({...blank(addr),balance:'831'}))
  let shelf=new WalletShelf(storage)
  assert.equal(shelf.selected,addr)
  shelf.save({...blank(sender),balance:'498'},'Study wallet')
  shelf=new WalletShelf(storage)
  assert.equal(shelf.selected,sender)
  assert.equal(shelf.read(addr).balance,'831')
  assert.equal(shelf.read(sender).balance,'498')
  assert.equal(shelf.list()[1].label,'Study wallet')
  shelf.forget(sender)
  assert.equal(new WalletShelf(storage).list().length,1)
  assert.equal(storage.getItem('ethertrail:sepolia:v1'),null)
})
test('watchlist capacity allows renaming, without silently evicting another wallet',()=>{
  const shelf=new WalletShelf(memory())
  for(let i=1;i<=8;i++) shelf.save(blank('0x'+String(i).padStart(40,'0')))
  assert.throws(()=>shelf.save(blank(addr)),/ninth/)
  shelf.save(shelf.read(shelf.selected),'Renamed')
  assert.equal(shelf.list().at(-1).label,'Renamed')
  assert.equal(shelf.list().length,8)
})
test('transfer alerts are scoped to the current wallet, new history does not trigger old receipts',()=>{
  const start=100000
  const a=demoState(start,[],start)
  const b=demoState(start,[start+1000],start+1000)
  const c=demoState(start,[start+1000],start+10000)
  const d=demoState(start,[start+1000],start+20000)
  const target=b.transactions[0].hash
  const log=[...transitions(a,b),...transitions(b,c),...transitions(c,d)].filter(item=>item.tx.hash===target)
  assert.deepEqual(log.map(item=>item.event),['Pending','Included','Finalized'])
  assert.deepEqual(transitions(d,d),[])
  assert.deepEqual(transitions({...d,transactions:[]},d),[])
  assert.deepEqual(transitions({...a,address:sender},b),[])
  assert.deepEqual(transitions(blank(a.address),a),[])
})
