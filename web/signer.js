import {paymentInput} from './payments.js'

const CHAIN='0xaa36a7'
const ACCOUNT=/^0x[0-9a-fA-F]{40}$/
const TX=/^0x[0-9a-fA-F]{64}$/
const asHex=n=>'0x'+n.toString(16)

export class WalletError extends Error {
  constructor(message,kind='blocked') {super(message);this.kind=kind}
}
function requireWallet(test,message,kind) {
  if(!test) throw new WalletError(message,kind)
}
function quantity(input) {
  requireWallet(typeof input==='string' && /^0x[0-9a-f]{1,64}$/i.test(input),'The wallet returned an invalid quantity.')
  return BigInt(input)
}
function rpcError(error,submitted=false) {
  if(error instanceof WalletError) return error
  if(error?.code===4001) return new WalletError('Request declined in MetaMask. Nothing was submitted.','rejected')
  if(submitted) return new WalletError('No reliable transaction hash was returned. Check MetaMask activity before trying again.','uncertain')
  if(error?.code===-32002) return new WalletError('A wallet request is already open. Check MetaMask.')
  if(error?.code===4902) return new WalletError('Enable the Sepolia test network in MetaMask, then reconnect.')
  return new WalletError('Could not verify the wallet response. Check MetaMask and your connection.')
}

export function discoverMetaMask(win) {
  const found=new Set()
  const usable=p=>typeof p?.request==='function' && typeof p.on==='function' && typeof p.removeListener==='function'
  function announce({detail}) {
    if(detail?.info?.rdns==='io.metamask' && usable(detail.provider)) found.add(detail.provider)
  }
  win.addEventListener('eip6963:announceProvider',announce)
  return ()=>{
    win.dispatchEvent(new Event('eip6963:requestProvider'))
    if(found.size===1) return found.values().next().value
    if(found.size>1) throw new WalletError('Multiple MetaMask providers were detected. Enable only the extension you trust.')
    const p=win.ethereum
    if(p?.isMetaMask===true && usable(p) && !p.providers?.length) return p
    throw new WalletError('MetaMask was not detected. Open this local page in a browser with the MetaMask extension enabled.','missing')
  }
}

async function normalizeRecipient(address) {
  const r=await fetch('/api/recipient',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({address}),signal:AbortSignal.timeout(5000)})
  const data=await r.json()
  requireWallet(r.ok,data.error||'Recipient could not be validated.')
  return data.recipient
}

export class WalletSession {
  constructor(provider,{onDisconnect=()=>{},checksum=normalizeRecipient,now=Date.now}={}) {
    this.provider=provider
    this.checksum=checksum
    this.now=now
    this.onDisconnect=onDisconnect
    this.account=null
    this.review=null
    this.generation=0
    this.busy=false
    this.events=['accountsChanged','chainChanged','disconnect']
    this.reset=()=>{
      this.close()
      this.onDisconnect()
    }
  }
  request(method,params=[]) {return this.provider.request({method,params})}
  close() {
    this.generation++
    this.review=null
    this.account=null
    for(const event of this.events) this.provider.removeListener(event,this.reset)
  }
  async network() {
    const chain=await this.request('eth_chainId')
    requireWallet(typeof chain==='string' && chain.toLowerCase()===CHAIN,
      'Select Sepolia in MetaMask to continue. Other networks are blocked.','network')
  }
  async connect(switchNetwork=false) {
    requireWallet(!this.busy,'A wallet request is in progress.')
    this.close()
    const version=this.generation
    this.busy=true
    try {
      if(switchNetwork) await this.request('wallet_switchEthereumChain',[{chainId:CHAIN}])
      await this.network()
      requireWallet(version===this.generation,'Connection cancelled.')
      const accounts=await this.request('eth_requestAccounts')
      requireWallet(Array.isArray(accounts)&&ACCOUNT.test(accounts[0]),'Select an account in MetaMask.')
      const from=accounts[0].toLowerCase()
      requireWallet(version===this.generation,'Connection cancelled.')
      this.account=from
      for(const event of this.events) this.provider.on(event,this.reset)
      await this.check(version,from)
      return from
    } catch(error) {
      this.close()
      throw rpcError(error)
    } finally {this.busy=false}
  }
  async check(version,from) {
    const accounts=await this.request('eth_accounts')
    await this.network()
    requireWallet(this.generation===version && this.account===from && Array.isArray(accounts) &&
      typeof accounts[0]==='string' && accounts[0].toLowerCase()===from,
      'The wallet account or network changed. Reconnect and review again.','changed')
  }
  async verifyFunds(from,to,needed) {
    const [code,balance]=await Promise.all([
      this.request('eth_getCode',[to,'latest']),this.request('eth_getBalance',[from,'pending'])
    ])
    requireWallet(code==='0x','This version only sends native test ETH to addresses without contract code.')
    requireWallet(quantity(balance)>=needed,'Insufficient Sepolia ETH for the amount and fee cap.')
  }
  async prepare(address,recipient,amount) {
    requireWallet(!this.busy,'A wallet request is in progress.')
    this.review=null
    const version=this.generation
    requireWallet(this.account && address===this.account,'Select the wallet connected to MetaMask.')
    const {to:raw,value}=paymentInput(address,recipient,amount)
    this.busy=true
    try {
      const to=await this.checksum(raw)
      requireWallet(typeof to==='string' && to.toLowerCase()===raw.toLowerCase(),'Recipient validation failed.')
      await this.check(version,address)
      const base={from:address,to,value:asHex(value)}
      const [header,tip,estimate]=await Promise.all([
        this.request('eth_getBlockByNumber',['latest',false]),
        this.request('eth_maxPriorityFeePerGas'),
        this.request('eth_estimateGas',[base])
      ])
      const gas=quantity(estimate),baseFee=quantity(header?.baseFeePerGas),priority=quantity(tip)
      const maxPrice=baseFee*2n+priority
      requireWallet(gas>0n && maxPrice>0n && maxPrice<2n**256n,'Could not estimate the network fee.')
      const maximum=gas*maxPrice
      await this.verifyFunds(address,to,value+maximum)
      await this.check(version,address)
      const tx=Object.freeze({...base,chainId:CHAIN,gas:asHex(gas),
        maxFeePerGas:asHex(maxPrice),maxPriorityFeePerGas:asHex(priority)})
      this.review=Object.freeze({from:address,to,value,fee:gas*(baseFee+priority),maximum,
        expires:this.now()+90000,tx,version,practice:false})
      return this.review
    } catch(error) {throw rpcError(error)}
    finally {this.busy=false}
  }
  cancelReview() {this.review=null}
  async submit(review,selected,stillOpen=()=>true) {
    requireWallet(!this.busy && review && this.review===review && selected===review.from,
      'Review the transfer again before continuing.')
    this.review=null
    this.busy=true
    let requested=false
    try {
      requireWallet(this.now()<review.expires,'The fee estimate expired. Review the transfer again.')
      await this.check(review.version,review.from)
      await this.verifyFunds(review.from,review.to,review.value+review.maximum)
      await this.check(review.version,review.from)
      requireWallet(stillOpen() && this.now()<review.expires && this.generation===review.version,
        'The review expired or the wallet changed. Start a new review.')
      requested=true
      const hash=await this.request('eth_sendTransaction',[{...review.tx}])
      requireWallet(typeof hash==='string' && TX.test(hash) && !/^0x0{64}$/.test(hash),
        'MetaMask returned no usable hash. Check its activity before trying again.','uncertain')
      return {hash:hash.toLowerCase(),from:review.from,changed:this.generation!==review.version}
    } catch(error) {throw rpcError(error,requested)}
    finally {this.busy=false}
  }
}
