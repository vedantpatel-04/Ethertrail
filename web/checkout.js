import {practicePayment} from './payments.js'
import {eth,status} from './ledger.js'

export function mountCheckout({$,indexed,current,showModal,esc,short,icon,copy,toast,openAccount,simulate,detail,
  register,stopWaiting,loadSigner=()=>import('./signer.js')}) {
  let signer=null, findProvider, signing=false, connecting=false
  let receipt=null
  const active=element=>!!element && $('modal').open && $(element.id)===element
  const amountText=value=>esc(eth(value))+' ETH'
  const full=(label,value)=>'<div class="fullField"><span>'+label+'</span><code>'+esc(value)+'</code></div>'
  const line=(label,value)=>'<div class="cost"><span>'+label+'</span><b>'+amountText(value)+'</b></div>'
  const button=(id,label,kind='primary')=>'<button type="button" class="'+kind+'" id="'+id+'">'+label+'</button>'
  const note='<p class="error" role="alert" id="checkoutError"></p>'
  function issue(message) {if($('checkoutError')) $('checkoutError').textContent=message}
  function canSend() {
    const {state,demo}=current()
    return indexed && !demo && signer?.account===state.address
  }
  function blocked() {
    const {state,verified,error}=current()
    if(!canSend()) return 'Connect the selected account to send.'
    if(signing||signer.busy) return 'A wallet request is already in progress.'
    if(!verified || error || state.balance===null || state.trail.at(-1)?.number!==state.head)
      return 'Wait for the Sepolia dashboard to finish syncing.'
    if((state.awaiting?.length??0)+state.transactions.filter(tx=>tx.block===null).length>=3)
      return 'Three transfers are already being tracked. Wait for one to settle.'
    return ''
  }
  function refreshReceipt() {
    if(!receipt) return
    if(!active(receipt.label)) {receipt=null;return}
    const {state,demo,verified,error}=current()
    const matches=!demo && state.address===receipt.from
    const tx=matches && state.transactions.find(t=>t.hash===receipt.hash)
    const tag=tx?status(tx,state):state.awaiting?.includes(receipt.hash)?'Waiting for provider':'Check transaction hash'
    const live=matches && verified && !error && state.trail.at(-1)?.number===state.head
    receipt.label.textContent=!matches?'View original wallet':live?tag:'Waiting for sync'
    receipt.label.className='pill '+(live && tx?tag.toLowerCase():'wait')
    $('viewTransfer').hidden=!tx
  }
  function refresh() {
    const {state,demo}=current()
    refreshReceipt()
    const match=canSend()
    $('connect').hidden=!indexed
    if(indexed) {
      $('watch').className='secondary'
      $('connect').textContent=signer?.account?short(signer.account):'Connect wallet'
      $('connect').disabled=connecting || signing
      $('connect').title=signer?.account?'Manage connected wallet':'Connect MetaMask'
    }
    if(match) {
      $('mode').innerHTML=icon('wallet')+'Connected'
      $('storage').textContent='MetaMask · Sepolia testnet'
    }
    $('sendEth').hidden=!match
    $('sendEth').disabled=!!blocked()
    $('sendEth').title=blocked()
    const queue=$('submissionQueue')
    const waiting=demo?[]:state.awaiting??[]
    queue.hidden=!waiting.length
    queue.innerHTML=waiting.map(hash=>'<div class="waiting"><div><b>Waiting for provider</b><button class="textBtn" data-receipt="'+esc(hash)+'">'+
      short(hash,10,6)+icon('copy')+'</button></div><button class="textBtn" data-stop="'+esc(hash)+'">Stop tracking</button></div>').join('')
  }
  $('submissionQueue').onclick=async e=>{
    const target=e.target.closest('button')
    if(!target) return
    const {receipt,stop}=target.dataset
    if(receipt) return copy(receipt)
    if(stop) {
      target.disabled=true
      try {await stopWaiting(stop)} catch {target.disabled=false;toast('Unable to stop tracking. Try again.')}
    }
  }
  function reset() {
    const handling=$('paymentForm')||$('confirmTransfer')||$('accountPanel')
    if(handling && $('modal').open && !signing && !current().demo) $('modal').close()
    current().render()
    if(!signing) toast('Wallet changed or disconnected. Reconnect to send.')
  }
  function connection() {
    if(!indexed || signing || connecting) return
    if(signer?.account) {
      const address=signer.account
      showModal('Connected wallet','<div id="accountPanel">'+full('MetaMask · Sepolia',address)+
        '<p class="description">Disconnecting ends this session. You can remove saved addresses in Watchlist and manage site permissions in MetaMask.</p>'+note+
        '<div class="dialogActions">'+button('endSession','Disconnect','secondary')+
        (!canSend()?button('watchConnected','Watch this account'):'')+'</div></div>')
      $('endSession').onclick=()=>{signer.close();$('modal').close();current().render();toast('Wallet disconnected')}
      if($('watchConnected')) $('watchConnected').onclick=async e=>{
        e.currentTarget.disabled=true
        try {await openAccount(address)} catch(err){issue(err.message);if($('watchConnected')) $('watchConnected').disabled=false}
      }
      return
    }
    showModal('Connect wallet','<div class="networkLabel">'+icon('eth')+'Ethereum Sepolia</div>'+
      '<p>Connect MetaMask to watch your selected public address and send test ETH.</p>'+
      '<p class="description">Ethertrail saves the address in local SQLite and queries a Sepolia provider. Every transfer needs separate approval in MetaMask.</p>'+
      '<small>Only use an extension you trust. Ethertrail never asks for a private key or recovery phrase.</small>'+note+
      '<div class="dialogActions">'+button('cancelConnect','Cancel','secondary')+button('approveConnect','Connect MetaMask')+'</div>')
    $('cancelConnect').onclick=()=>$('modal').close()
    const start=$('approveConnect')
    let switchNetwork=false
    start.onclick=async()=>{
      if(connecting || !active(start)) return
      connecting=true;start.disabled=true
      start.textContent='Checking wallet…'
      issue('')
      try {
        if(!window.isSecureContext || window.top!==window.self) throw new Error('Use a secure, top-level local browser tab to connect.')
        const {discoverMetaMask,WalletSession}=await loadSigner()
        if(!active(start)) return
        findProvider??=discoverMetaMask(window)
        const provider=findProvider()
        signer?.close()
        signer=new WalletSession(provider,{onDisconnect:reset})
        start.textContent='Check MetaMask…'
        const address=await signer.connect(switchNetwork)
        if(!active(start)) {signer.close();return}
        await openAccount(address)
      } catch(err) {
        if(!active(start)) return
        switchNetwork=err.kind==='network'
        start.textContent=switchNetwork?'Switch to Sepolia':'Try again'
        start.disabled=false
        if(signer?.account) signer.close()
        issue(err.message)
      } finally {
        connecting=false
        current().render()
      }
    }
  }
  $('connect').onclick=connection
  function begin(practice,old=null) {
    const {state,demo,epoch,hidden}=current()
    if(practice!==demo || signing) return
    if(!practice && blocked()) return toast(blocked())
    signer?.cancelReview()
    const from=state.address
    showModal(practice?'Simulate transfer':'Send test ETH',
      '<form id="paymentForm"><div class="networkLabel">'+icon(practice?'flask':'eth')+
      (practice?'Practice · No network transfer':'Sepolia · MetaMask')+'</div>'+
      '<div class="cost sender"><span>From '+short(from,8,5)+'</span><b>'+(hidden?'•••• ETH':amountText(state.balance))+'</b></div>'+
      '<label for="recipient">Recipient address</label><input id="recipient" placeholder="0x…" required spellcheck="false" autocomplete="off">'+
      '<label for="paymentValue">Amount</label><div class="valueField"><input id="paymentValue" inputmode="decimal" placeholder="0.00" required autocomplete="off"><span>ETH</span></div>'+
      '<small>'+(practice?'Try the sample recipient or enter another public address. This demo uses zero gas.':
      'Use a public address without contract code. Review the full destination and fee before opening MetaMask.')+'</small>'+note+
      '<div class="dialogActions">'+button('cancelTransfer','Cancel','secondary')+
      '<button class="primary" id="reviewButton" type="submit">Review transfer</button></div></form>')
    $('recipient').value=old?.to??(practice?'0x2222222222222222222222222222222222222222':'')
    $('paymentValue').value=old?eth(old.value).replaceAll(',',''):(practice?'0.05':'')
    $(practice?'paymentValue':'recipient').focus()
    $('cancelTransfer').onclick=()=>$('modal').close()
    const form=$('paymentForm')
    form.onsubmit=async event=>{
      event.preventDefault()
      if(!active(form)||$('reviewButton').disabled||current().epoch!==epoch) return
      if(!practice && blocked()) return issue(blocked())
      const recipient=$('recipient').value, amount=$('paymentValue').value
      const fields=[$('recipient'),$('paymentValue'),$('reviewButton')]
      fields.forEach(field=>field.disabled=true)
      $('reviewButton').textContent='Checking…';issue('')
      try {
        const review=practice ? practicePayment(from,recipient,amount,current().state.balance)
          : await signer.prepare(from,recipient,amount)
        if(active(form) && current().epoch===epoch) reviewScreen(review,epoch)
      } catch(err) {
        if(active(form)) {
          if(!practice && (err.kind==='changed'||err.kind==='network')) {
            signer.close()
            current().render()
          }
          issue(err.message)
          fields.forEach(field=>field.disabled=false)
          $('reviewButton').textContent='Review transfer'
        }
      } finally {refresh()}
    }
  }
  function reviewScreen(review,epoch) {
    const {practice,from,to,value,fee,maximum}=review
    showModal(practice?'Review simulation':'Review transfer',
      '<div class="transferHero"><span>'+(practice?'Simulation only':'Ethereum Sepolia · Chain 11155111')+'</span><b>'+amountText(value)+'</b></div>'+
      full('From',from)+full('To',to)+
      '<div class="charges">'+line('Estimated network fee',fee)+(!practice?line('Proposed fee cap',maximum):'')+
      line(practice?'Simulated total':'Maximum total',value+maximum)+'</div>'+
      '<small>'+(practice?'Only the sample balance will change.':'This estimate expires after 90 seconds. Check the destination, network and final fees in MetaMask before approving.')+'</small>'+note+
      '<div class="dialogActions">'+button('editTransfer','Edit','secondary')+
      button('confirmTransfer',practice?'Run simulation':'Open MetaMask')+'</div>')
    const confirm=$('confirmTransfer')
    $('editTransfer').onclick=()=>begin(practice,review)
    confirm.onclick=async()=>{
      if(!active(confirm) || confirm.disabled || signing || current().epoch!==epoch) return
      if(!practice && blocked()) return issue(blocked())
      confirm.disabled=true
      if(practice) {simulate(review);return}
      $('editTransfer').disabled=true
      signing=true;refresh()
      confirm.textContent='Check MetaMask…'
      $('checkoutError').className='description'
      issue('Verify the details in MetaMask. Closing this window cannot cancel a request already in the wallet.')
      let result
      try {
        result=await signer.submit(review,current().state.address,()=>{
          const ctx=current()
          return active(confirm)&&epoch===ctx.epoch && !ctx.demo && ctx.verified && !ctx.error && ctx.state.address===from
            && ctx.state.balance!==null && ctx.state.trail.at(-1)?.number===ctx.state.head
        })
      } catch(err) {
        if(err.kind==='changed'||err.kind==='network') signer.close()
        if(active(confirm)) {
          showModal(err.kind==='uncertain'?'Check wallet activity':err.kind==='rejected'?'Transfer declined':'Review required',
            '<p>'+esc(err.message)+'</p><div class="dialogActions">'+button('exitPayment','Close')+'</div>')
          $('exitPayment').onclick=()=>$('modal').close()
        } else toast(err.message)
        return
      } finally {
        if(!result) {signing=false;current().render()}
      }
      let tracked=false
      try {await register(result.from,result.hash);tracked=true}
      catch {} finally {signing=false;current().render()}
      if(active(confirm) || !$('modal').open) {
        const comment=(result.changed?'Your wallet changed during approval. Verify the network and status in MetaMask. ':'')+
          (tracked?'Hash saved. The status updates when Sepolia reports a change.':
          'Tracking is unavailable. Save this hash and use Track transaction later. Do not resubmit.')
        showModal(tracked?'Transfer tracking':'Transaction hash',full('Transaction hash',result.hash)+'<p>'+comment+'</p>'+
          (tracked?'<div class="receiptStatus"><span aria-live="polite" id="liveReceipt"></span>'+button('viewTransfer','View details','textBtn')+'</div>':'')+
          '<div class="dialogActions">'+button('copySubmitted','Copy hash','secondary')+button('exitPayment','Done')+'</div>')
        if(tracked) {
          receipt={...result,label:$('liveReceipt')}
          $('viewTransfer').onclick=()=>detail(result.hash)
          refreshReceipt()
        }
        const copyButton=$('copySubmitted')
        copyButton.onclick=async()=>{if(await copy(result.hash)) copyButton.textContent='Copied'}
        $('exitPayment').onclick=()=>$('modal').close()
      } else toast(tracked?'Transaction hash saved.':'Check MetaMask activity. Tracking is unavailable.')
    }
  }
  $('sendEth').onclick=()=>begin(false)
  return {refresh,practice:()=>begin(true),forget:address=>{if(signer?.account===address) signer.close()}}
}
