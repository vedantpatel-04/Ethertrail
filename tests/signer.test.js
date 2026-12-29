import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {checksumRecipient} from '../server/recipient.js'
import {discoverMetaMask,WalletSession} from '../web/signer.js'
import {mountCheckout} from '../web/checkout.js'
import {parseEther,paymentInput,practicePayment} from '../web/payments.js'
import {demoState,UNIT} from '../web/ledger.js'
import {addr,sender,hex,hash} from './fixture.js'

const chainId='0xaa36a7'
const recipient='0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed'
const cost=21000n*(2n*100n+3n)
const amount=UNIT/20n
const txHash=hash(1001)
function wallet() {
  const p=Object.assign(new EventEmitter(),{calls:[],isMetaMask:true,chainId,account:addr,balance:hex(UNIT),
    code:'0x',gas:hex(21000),send:()=>txHash})
  p.request=async({method,params})=>{
    p.calls.push({method,params})
    switch(method) {
      case 'eth_chainId':return p.chainId
      case 'wallet_switchEthereumChain':p.chainId=params[0].chainId;return null
      case 'eth_requestAccounts':
      case 'eth_accounts':return [p.account]
      case 'eth_getBlockByNumber':return {baseFeePerGas:hex(100)}
      case 'eth_maxPriorityFeePerGas':return '0x3'
      case 'eth_estimateGas':return p.gas
      case 'eth_getCode':return p.code
      case 'eth_getBalance':return p.balance
      case 'eth_sendTransaction':return p.send()
      default:throw Error(method)
    }
  }
  p.sends=()=>p.calls.filter(c=>c.method==='eth_sendTransaction')
  return p
}

async function setup(options={}) {
  const p=wallet()
  const session=new WalletSession(p,{checksum:checksumRecipient,...options})
  assert.equal(await session.connect(),addr)
  const review=()=>session.prepare(addr,recipient.toLowerCase(),'0.05')
  return {p,session,review}
}

test('payment amounts preserve a single wei and reject ambiguous numbers or invalid destinations',()=>{
  assert.equal(parseEther('0.000000000000000001'),1n)
  assert.equal(parseEther('9007199254740993.012345678901234567'),9007199254740993012345678901234567n)
  for(const value of [0.05,'','0','0.0','.1','01','1.','-2','NaN','1e-18','1,000','0.0000000000000000001','9'.repeat(60)])
    assert.throws(()=>parseEther(value))
  for(const to of [addr,'0x'+'AB'.repeat(20),'0x'+'0'.repeat(40),'0x01',sender+'1','some.eth'])
    assert.throws(()=>paymentInput(addr,to,'0.1'))
  assert.throws(()=>practicePayment(addr,sender,'0.05',amount-1n),/balance/)
  const payment=practicePayment(addr,sender,'0.000000000000000001',1n)
  const attempts=[{at:1000,value:String(payment.value),to:payment.to}]
  const final=demoState(0,attempts,20000)
  assert.equal(final.transactions[0].to,sender)
  assert.equal(BigInt(final.balance),BigInt(demoState(0,[],0).balance)-1n)
})

test('EIP-55 vectors normalize lowercase addresses and reject mixed-case typos',()=>{
  for(const address of [recipient,'0x52908400098527886E0F7030069857D2E4169EE7','0xde709f2102306220921060314715629080e2fb77']) {
    assert.equal(checksumRecipient(address),address)
    assert.equal(checksumRecipient(address.toLowerCase()),address)
  }
  assert.throws(()=>checksumRecipient(recipient.replace('A','a')),/checksum/)
  assert.throws(()=>checksumRecipient('0x'+'0'.repeat(40)),/nonzero/)
})

test('EIP-6963 chooses one announced MetaMask provider and refuses ambiguity',()=>{
  const win=new EventTarget(),first=wallet(),second=wallet()
  const announce=(provider,rdns='io.metamask')=>win.dispatchEvent(
    new CustomEvent('eip6963:announceProvider',{detail:{info:{rdns},provider}}))
  const discover=discoverMetaMask(win)
  assert.throws(discover,{kind:'missing'})
  win.ethereum=first
  assert.equal(discover(),first)
  win.ethereum.providers=[second]
  assert.throws(discover,{kind:'missing'})
  win.addEventListener('eip6963:requestProvider',()=>{announce(first,'org.other');announce(second)})
  assert.equal(discover(),second)
  announce(first)
  assert.throws(discover,/Multiple/)
  assert.equal(first.calls.length+second.calls.length,0)
})

test('wrong network is blocked before account access, switching requires explicit intent',async()=>{
  const p=wallet()
  p.chainId='0x1'
  const session=new WalletSession(p)
  await assert.rejects(session.connect(),{kind:'network'})
  assert.deepEqual(p.calls.map(c=>c.method),['eth_chainId'])
  await session.connect(true)
  assert.deepEqual(p.calls[1],{method:'wallet_switchEthereumChain',params:[{chainId}]})
  assert.equal(session.account,addr)
  session.close()
  assert.equal(p.listenerCount('chainChanged'),0)
})

test('review binds the exact recipient, amount and fees, and allows only one submission',async()=>{
  const {p,session,review}=await setup()
  const record=await review()
  assert.equal(record.to,recipient)
  assert.equal(record.value,amount)
  assert.equal(record.fee,21000n*103n)
  assert.equal(record.maximum,cost)
  assert.equal(p.sends().length,0)
  assert.throws(()=>{record.tx.to=sender},TypeError)
  await assert.rejects(session.submit({...record},addr),/Review/)
  await assert.rejects(session.submit(record,sender),/Review/)
  const sending=session.submit(record,addr)
  await assert.rejects(session.submit(record,addr),/Review/)
  assert.deepEqual(await sending,{hash:txHash,from:addr,changed:false})
  await assert.rejects(session.submit(record,addr),/Review/)
  assert.deepEqual(p.sends(),[{method:'eth_sendTransaction',params:[{from:addr,to:recipient,value:hex(amount),
    chainId,gas:hex(21000),maxFeePerGas:hex(203),maxPriorityFeePerGas:'0x3'}]}])
  assert.deepEqual(p.calls.filter(c=>c.method==='eth_getBalance').map(c=>c.params),[[addr,'pending'],[addr,'pending']])
})

test('malformed gas, contract destinations and insufficient fee cover prevent approval',async()=>{
  const {p,session,review}=await setup()
  p.gas='invalid'
  await assert.rejects(review(),/quantity/)
  p.gas=hex(21000)
  p.code='0xab'
  await assert.rejects(review(),/contract/)
  p.code='0x'
  p.balance=hex(amount+cost-1n)
  await assert.rejects(review(),/Insufficient/)
  p.balance=hex(amount+cost)
  const record=await review()
  p.balance=hex(amount)
  await assert.rejects(session.submit(record,addr),/Insufficient/)
  assert.equal(p.sends().length,0)
})

test('expired or closed reviews and silent account or chain changes cannot open the wallet',async()=>{
  let clock=0
  const {p,session,review}=await setup({now:()=>clock})
  const record=await review()
  clock=90000
  await assert.rejects(session.submit(record,addr),/expired/)
  await assert.rejects(session.submit(await review(),addr,()=>false),/expired/)
  const beforeSwitch=await review()
  p.chainId='0x1'
  await assert.rejects(session.submit(beforeSwitch,addr),{kind:'network'})
  p.chainId=chainId
  const beforeChange=await review()
  p.account=sender
  await assert.rejects(session.submit(beforeChange,addr),{kind:'changed'})
  assert.equal(p.sends().length,0)
})

test('provider events invalidate the review and detach all session listeners',async()=>{
  for(const event of ['chainChanged','accountsChanged','disconnect']) {
    let resets=0
    const {p,session,review}=await setup({onDisconnect:()=>resets++})
    const record=await review()
    p.emit(event)
    assert.equal(session.account,null)
    assert.equal(resets,1)
    assert.deepEqual(p.eventNames(),[])
    await assert.rejects(session.submit(record,addr))
    assert.equal(p.sends().length,0)
  }
})

test('rejection, transport failure and unusable hashes never trigger a retry',async()=>{
  for(const [send,kind] of [[()=>{throw {code:4001}},'rejected'],[()=>{throw Error('timeout')},'uncertain'],
    [()=>null,'uncertain'],[()=>hash(0),'uncertain'],[()=>'0x123','uncertain']]) {
    const {p,session,review}=await setup()
    const record=await review()
    p.send=send
    await assert.rejects(session.submit(record,addr),{kind})
    await assert.rejects(session.submit(record,addr),/Review/)
    assert.equal(p.sends().length,1)
  }
})

test('a late wallet change preserves the original sender and returned hash for reconciliation',async()=>{
  const {p,session,review}=await setup()
  p.send=()=>{p.account=sender;p.emit('accountsChanged');return txHash}
  assert.deepEqual(await session.submit(await review(),addr),{hash:txHash,from:addr,changed:true})
  assert.equal(session.account,null)
})

function controller(t) {
  const p=wallet(),saved=[],copied=[],messages=[]
  const win={isSecureContext:true}
  win.self=win;win.top=win
  globalThis.window=win
  t.after(()=>{delete globalThis.window})
  const modal={open:false,close(){this.open=false}}
  const fixed={modal,submissionQueue:{},connect:{},watch:{},mode:{},storage:{},sendEth:{}}
  let fields={}
  const $=id=>fixed[id]??fields[id]
  const ctx={epoch:1,demo:true,hidden:false,verified:false,error:'',state:demoState(0,[],0),render:()=>checkout.refresh()}
  const checkout=mountCheckout({$,indexed:true,current:()=>ctx,short:String,esc:String,icon:()=>'',toast:x=>messages.push(x),
    showModal(title,content){
      Object.assign(modal,{open:true,title,content})
      fields={}
      for(const [,id] of content.matchAll(/\bid="(\w+)"/g)) fields[id]={id,focus(){}}
    },
    loadSigner:async()=>({discoverMetaMask:()=>()=>p,WalletSession:class extends WalletSession {
      constructor(provider,opts){super(provider,{...opts,checksum:checksumRecipient})}
    }}),
    openAccount:async address=>{
      ctx.epoch++;ctx.demo=false
      ctx.state={address,balance:String(UNIT),head:100,trail:[{number:100}],transactions:[],awaiting:[]}
      modal.close()
    },
    copy:async value=>{copied.push(value);return true},
    register:async(address,hash)=>{
      if(ctx.offline) throw Error('unavailable')
      saved.push({address,hash})
      ctx.state.awaiting.push(hash)
    }
  })
  ctx.render()
  async function connect(){
    $('connect').onclick()
    await $('approveConnect').onclick()
    assert.equal($('sendEth').disabled,true)
    ctx.verified=true;ctx.render()
    assert.equal($('sendEth').disabled,false)
  }
  async function review(){
    $('sendEth').onclick()
    assert.equal($('paymentValue').value,'')
    $('recipient').value=recipient.toLowerCase()
    $('paymentValue').value='0.05'
    await $('paymentForm').onsubmit({preventDefault(){}})
    assert.equal(modal.title,'Review transfer')
    assert.ok(modal.content.includes(recipient))
    assert.ok(modal.content.includes(addr))
    assert.match(modal.content,/0\.050000000004263 ETH/)
    return $('confirmTransfer')
  }
  return {p,ctx,$,modal,saved,copied,connect,review}
}

test('dashboard requests approval only after review and saves exactly one returned hash',async t=>{
  const {p,ctx,$,modal,saved,copied,connect,review}=controller(t)
  assert.equal(p.calls.length,0)
  await connect()
  const confirm=await review()
  assert.equal(p.sends().length,0)
  await Promise.all([confirm.onclick(),confirm.onclick()])
  assert.equal(p.sends().length,1)
  assert.deepEqual(saved,[{address:addr,hash:txHash}])
  assert.equal(ctx.state.balance,String(UNIT))
  assert.equal(ctx.state.transactions.length,0)
  assert.match($('submissionQueue').innerHTML,/Waiting for provider/)
  assert.ok(modal.content.includes(txHash))
  assert.equal($('liveReceipt').textContent,'Waiting for provider')
  assert.equal($('viewTransfer').hidden,true)
  ctx.state.awaiting=[]
  const progress={hash:txHash,block:null}
  ctx.state.transactions.push(progress)
  ctx.render()
  assert.equal($('liveReceipt').textContent,'Pending')
  assert.equal($('viewTransfer').hidden,false)
  progress.block=100
  ctx.state.finalized=99
  ctx.render()
  assert.equal($('liveReceipt').textContent,'Included')
  ctx.state.finalized=100
  ctx.render()
  assert.equal($('liveReceipt').textContent,'Finalized')
  await $('copySubmitted').onclick()
  assert.deepEqual(copied,[txHash])
  $('exitPayment').onclick()
  $('connect').onclick()
  $('endSession').onclick()
  assert.equal($('sendEth').hidden,true)
  assert.equal(ctx.state.address,addr)
})

test('declining in the extension leaves balance, history and queue untouched',async t=>{
  const {p,ctx,modal,saved,connect,review}=controller(t)
  await connect()
  const before=structuredClone(ctx.state)
  p.send=()=>{throw {code:4001}}
  await (await review()).onclick()
  assert.equal(modal.title,'Transfer declined')
  assert.deepEqual(ctx.state,before)
  assert.deepEqual(saved,[])
})

test('lost local tracking after approval shows the hash for recovery without resending',async t=>{
  const {p,ctx,modal,saved,connect,review}=controller(t)
  await connect()
  ctx.offline=true
  await (await review()).onclick()
  assert.ok(modal.content.includes(txHash))
  assert.match(modal.content,/Do not resubmit/)
  assert.equal(p.sends().length,1)
  assert.deepEqual(saved,[])
})

test('closing a review or losing sync during final checks cancels the handoff',async t=>{
  const {p,ctx,modal,connect,review}=controller(t)
  await connect()
  const closed=await review()
  modal.close()
  await closed.onclick()
  const next=await review()
  const attempt=next.onclick()
  ctx.verified=false
  await attempt
  assert.equal(modal.title,'Review required')
  assert.equal(p.sends().length,0)
})
