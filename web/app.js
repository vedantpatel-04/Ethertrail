import {blank,eth,merge,applyPage,status,direction,demoState,checkTracked} from './ledger.js'
import {mountCheckout} from './checkout.js'
import {watchHeads} from './heads.js'
import {WalletShelf,indexRequest,transitions} from './wallets.js'

const $ = id => document.getElementById(id)
const icons = {
  wallet:'M20 8V6H5a2 2 0 0 1 0-4h12v4M3 4v15a2 2 0 0 0 2 2h15v-5m1-6h-5a3 3 0 1 0 0 6h5zM16 13h.1',
  bell:'M6 10a6 6 0 1 1 12 0c0 4 1.5 5 2 7H4c.5-2 2-3 2-7Zm4 10q2 3 4 0M12 2v2',
  plus:'M12 5v14M5 12h14', x:'M6 6l12 12M6 18 18 6', play:'M6 4v16l13-8Z',
  eth:'M12 2 5.5 12 12 16l6.5-4L12 2Zm0 0v14m-6.5-4L12 9l6.5 3M6 16l6 6 6-6',
  moon:'M20.5 14a9 9 0 0 1-10.6-11A9.2 9.2 0 1 0 20.5 14Z',
  sun:'M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5',
  box:'m12 2 9 5v10l-9 5-9-5V7Zm0 20V12m-9-5 9 5 9-5M7.5 4.5l9 5',
  shield:'M12 2 4 5v6c0 5 4 9 8 11 4-2 8-6 8-11V5ZM8.8 12l2.2 2.3 4.5-5',
  sync:'M20 10a8 8 0 0 0-14-4L3 9m0-5v5h5m-4 5a8 8 0 0 0 14 4l3-3m0 5v-5h-5',
  copy:'M9 9h11v12H9zM15 6V3H4v12h2',
  eye:'M2 12s3-7 10-7 10 7 10 7-3 7-10 7S2 12 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
  closed:'M3 3l18 18M9 5.5c8-2.4 13 6.5 13 6.5l-3 4M6 7s-3 2-4 5c1 3 7 10 15 6M9 10a3 3 0 0 0 4 5',
  search:'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0ZM16 16l5 5',
  download:'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
  chevron:'m9.5 6 6 6-6 6', sent:'M5 19 19 5M6 5h13v13', received:'M19 5 5 19M5 6v13h13',
  self:'M4 6h16v10H7m4-4-4 4 4 4',
  finalized:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM8 12l3 3 5-6',
  pending:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 7v5l3 2',
  failed:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 7v6m0 3v.3',
  lock:'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3m-4 5v2',
  flask:'M8 3h8m-6 0v7l-6 9q-1 2 2 2h12q3 0 2-2l-6-9V3M7.5 14h9'
}
icons.included = icons.box
function icon(name) {
  return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+icons[name]+'"/></svg>'
}
document.querySelectorAll('[data-icon]').forEach(el=>el.innerHTML=icon(el.dataset.icon))
const esc = value => String(value).replace(/[&<>"']/g, s=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[s]))
const short = (s,n=6,last=4) => s ? esc(s.slice(0,n))+'…'+esc(s.slice(-last)) : 'Contract creation'
const num = n => n == null ? '—' : '#'+n.toLocaleString('en-US')
const ago = t => {
  if (!t) return 'In pool'
  const s = Math.max(0,Math.floor(Date.now()/1000)-t)
  return s < 5 ? 'Just now' : s < 60 ? s+'s ago' : s < 3600 ? Math.floor(s/60)+'m ago' :
    s < 86400 ? Math.floor(s/3600)+'h ago' : Math.floor(s/86400)+'d ago'
}
const explorer = 'https://sepolia.etherscan.io/'
const indexed=document.documentElement.dataset?.backend==='sqlite'
const activeKey='ethertrail:local:active'
let browserStorage
try {browserStorage=window.localStorage??localStorage} catch {}
const shelf=indexed?null:new WalletShelf(browserStorage)
let wallets=shelf?.list()??[], connected=false, disconnect=null, alerts=[], unseen=0
let readVersion=0, listVersion=0, feed=null, refreshQueued=false
const addressRE = /^0x[a-fA-F0-9]{40}$/
const hashRE = /^0x[a-fA-F0-9]{64}$/
let state, demo, hidden=false, filter='All', limit=8, opened=null
let timer, toastTimer, error='', storageWarning='', running=false, epoch=0, failures=0, verified=false
let start=Date.now(), attempts=[], pendingProblem=''
try {
  hidden=localStorage.getItem('hideValues')==='yes'
  document.documentElement.classList.toggle('dark',localStorage.getItem('theme')==='dark')
} catch {}

function save() {
  if(demo || indexed) return
  shelf.save(state)
  storageWarning=shelf.persisted?'':'Browser storage unavailable. Keep this tab open to retain history.'
  wallets=shelf.list()
}

function toast(text) {
  $('toast').textContent=text
  $('toast').hidden=false
  clearTimeout(toastTimer)
  toastTimer=setTimeout(()=>$('toast').hidden=true,2600)
}
async function copy(value) {
  try {await navigator.clipboard.writeText(value);toast('Copied to clipboard');return true}
  catch {window.prompt('Copy this value', value);return false}
}
function showModal(title,body) {
  opened=null
  $('dialogTitle').textContent=title
  $('content').innerHTML=body
  if (!$('modal').open) $('modal').showModal()
}
$('dismiss').onclick=()=>$('modal').close()
$('modal').onclose=()=>{opened=null}
$('modal').onclick=e=>{if(e.target===$('modal') && (e.offsetX<0||e.offsetX>$('modal').offsetWidth||e.offsetY<0||e.offsetY>$('modal').offsetHeight)) $('modal').close()}
function labelButton(id,name,title) {
  $(id).innerHTML=icon(name)
  $(id).title=title
  $(id).setAttribute('aria-label',title)
}
function updateTheme() {
  const dark=document.documentElement.classList.contains('dark')
  labelButton('theme',dark?'sun':'moon','Switch to '+(dark?'light':'dark')+' theme')
}
$('theme').onclick=()=>{
  const dark=document.documentElement.classList.toggle('dark')
  try{localStorage.setItem('theme',dark?'dark':'light')}catch{}
  updateTheme()
}
updateTheme()
$('address').onclick=()=>copy(state.address)
$('privacy').onclick=()=>{
  hidden=!hidden
  try{localStorage.setItem('hideValues',hidden?'yes':'no')}catch{}
  render()
}
function pill(tx) {
  const tag=status(tx,state)
  return '<span class="pill '+tag.toLowerCase()+'">'+icon(tag.toLowerCase())+tag+'</span>'
}
function matches() {
  const q=$('query').value.trim().toLowerCase()
  return state.transactions.filter(tx=> (filter==='All' || direction(tx,state.address)===filter) &&
    [tx.hash,tx.from,tx.to,tx.block,num(tx.block),status(tx,state)].join(' ').toLowerCase().includes(q))
}
function row(tx) {
  const kind=direction(tx,state.address)
  const incoming=kind==='Received'
  const peer=incoming?tx.from:tx.to
  const sign=tx.failed || kind==='Self'?'':incoming?'+':'−'
  const value=hidden?'••••': sign+eth(tx.value,6)
  const tag=tx.failed ? '0 ETH' : value+' ETH'
  return '<button class="row columns '+(incoming&&!tx.failed?'in':'')+'" data-hash="'+esc(tx.hash)+'">'+
    '<span class="txKind"><span class="txIcon">'+icon(kind.toLowerCase())+'</span><span><strong>'+kind+
    '</strong><small>'+short(peer)+'</small></span></span><span class="hash">'+short(tx.hash,8,5)+'</span>'+
    '<span class="time" data-time="'+Number(tx.time)+'">'+ago(tx.time)+'</span>'+pill(tx)+
    '<span class="txAmount">'+tag+'</span><span class="chev">'+icon('chevron')+'</span></button>'
}
function renderRows() {
  const txs=matches()
  $('count').textContent=txs.length
  $('export').disabled=!txs.length || hidden
  $('export').title=hidden?'Reveal amounts to export':'Export filtered activity as CSV'
  $('more').hidden=txs.length<=limit
  $('older').hidden=demo || !state.first?.number || (!indexed && state.trimmed)
  $('archive').hidden=demo || !indexed || !state.total
  $('older').disabled=running || !!error
  const shown=txs.slice(0,limit)
  const empty=state.transactions.length?'No matching transfers':state.first?'No ETH transfers in these blocks':error?'No snapshot available':'Checking Sepolia…'
  const hint=state.transactions.length?'Change your filters or search.':state.first?'Scan earlier blocks or track a transaction hash.':error?'Retry the connection or open demo mode from Watch address.':'Balance and activity will appear after the first scan.'
  const focus=document.activeElement?.dataset.hash
  $('rows').innerHTML=shown.map(row).join('') || '<div class="empty"><strong>'+empty+'</strong>'+hint+'</div>'
  if (focus) Array.from($('rows').children).find(el=>el.dataset.hash===focus)?.focus({preventScroll:true})
  const tip=state.trail.at(-1)
  $('coverage').textContent=demo?'Simulated Sepolia transfers':tip?
    (state.trimmed?'Latest 500 transfers · ':'Scanned ')+num(state.first.number)+' – '+num(tip.number):'Waiting for block data'
}
function renderInfo() {
  const tip=state.trail.at(-1)
  const catching=!demo && tip && tip.number < state.head
  const health=demo?'Simulated':error?'Sync paused':catching || !tip || !verified?'Syncing':'Live'
  $('balanceLabel').textContent=demo?'Simulated balance':state.balance===null || !tip?'Wallet balance':
    (error || !verified?'Saved balance at ':'Balance at ')+num(tip.number)
  $('health').className='pill '+(demo?'':health==='Live'?'live':'wait')
  $('health').textContent=health
  $('latest').textContent=num(state.head)
  $('final').textContent=num(state.finalized)
  $('sync').textContent=demo?'Demo block every 5 seconds':catching?'Checked through '+num(tip.number):
    state.updated?(error?'Last synced ':connected?'WebSocket · ':'Polling · ')+ago(Math.floor(state.updated/1000)).toLowerCase():'Waiting for a verified block'
  $('refresh').hidden=!error
  $('refresh').disabled=running
  $('notice').hidden=demo || !(error || storageWarning || pendingProblem)
  $('notice').textContent=[error,pendingProblem,storageWarning].filter(Boolean).join(' ')
}
function render() {
  renderWalletName()
  $('storage').textContent=demo?'Watch-only · Native ETH':indexed?'Local SQLite · Sepolia':'Browser storage · Sepolia'
  $('mode').innerHTML=demo?icon('flask')+'Demo mode':icon('eye')+'Watch-only'
  $('action').innerHTML=demo?icon('play')+'Simulate transfer':icon('plus')+'Track transaction'
  $('action').disabled=demo && state.transactions[0]?.block===null
  checkout.refresh()
  labelButton('privacy',hidden?'closed':'eye',hidden?'Show amounts':'Hide amounts')
  const amount=hidden?'••••':state.balance===null?'—':eth(state.balance,6)
  $('balance').textContent=amount
  $('balance').className=amount.length>9?'long':''
  $('balance').title=hidden||state.balance===null?'':eth(state.balance)+' ETH'
  $('wallet').textContent=state.address.slice(0,8)+'…'+state.address.slice(-6)
  $('address').title='Copy '+state.address
  $('avatar').innerHTML=Array.from({length:25},(_,i)=>'<i style="background:'+['#6246df','#cfc5ff','#9675fc','#4621b2'][parseInt(state.address[i+2],16)%4]+'"></i>').join('')
  renderInfo()
  renderRows()
  if(opened && $('modal').open) renderDetail()
}
function plain(name,text) {return '<div class="pair"><span>'+name+'</span><span>'+esc(text)+'</span></div>'}
function copyField(name,value) {
  return value?'<div class="pair"><span>'+name+'</span><button title="'+esc(value)+'" data-copy="'+esc(value)+'">'+short(value,10,7)+icon('copy')+'</button></div>':plain(name,'Contract creation')
}
function renderDetail() {
  const tx=state.transactions.find(x=>x.hash===opened)
  if(!tx){$('content').textContent='This transfer is no longer in the current activity list. Check its hash again after sync.';return}
  const tag=status(tx,state)
  const kind=direction(tx,state.address)
  const note={Pending:'The last check found this transfer waiting for a block. The balance has not changed for this transfer.',
    Included:'The receipt confirms success. The block is waiting for finality.',
    Finalized:'The transfer succeeded and the network finalized its block.',
    Failed:'The receipt shows that execution failed. No ETH reached the recipient. The sender may have paid gas.'}[tag]
  $('content').innerHTML='<div class="txIntro"><strong>'+(hidden?'••••':eth(tx.value))+' ETH</strong>'+pill(tx)+'</div>'+
    timeline(tag)+plain('Direction',kind)+copyField('From',tx.from)+copyField('To',tx.to)+copyField('Hash',tx.hash)+
    plain('Block',tx.block===null?'Awaiting inclusion':num(tx.block))+
    (tx.executionFee!=null?plain('Sender gas fee',hidden?'•••• ETH':eth(tx.executionFee)+' ETH'):'')+
    (tx.block!==null?plain('Confirmations',Math.max(0,state.trail.at(-1).number-tx.block+1).toLocaleString('en-US')):'')+
    (tx.time?plain('Time',new Date(tx.time*1000).toLocaleString()):'')+
    '<p class="description">'+note+'</p>'+(!demo && error?'<p class="error">'+esc(error)+'</p>':'')+
    (demo?'<small>Simulation only. No ETH moves on Sepolia.</small>':
    '<div class="dialogActions">'+(tx.block===null?'<button class="textBtn" id="untrack">Stop tracking</button>':'')+
    '<a target="_blank" rel="noopener noreferrer" href="'+explorer+'tx/'+esc(tx.hash)+'">View on Etherscan</a></div>')
  if ($('untrack')) $('untrack').onclick=async()=>{
    const id=epoch
    if(indexed) {
      try {
        const result=await indexRequest('untrack',state.address,{hash:tx.hash})
        if(id!==epoch) return
        observe(result.state)
        pendingProblem=result.warning
        $('modal').close();render()
        return
      }
      catch(e){if(id===epoch) $('content').textContent=e.message;return}
    }
    state={...state,transactions:state.transactions.filter(x=>x.hash!==opened)}
    pendingProblem='';save();$('modal').close();render()
  }
}
$('content').onclick=e=>{
  const el=e.target.closest('[data-copy]')
  if (el) copy(el.dataset.copy)
}
function detail(hash) {
  showModal('Transaction details','')
  opened=hash
  renderDetail()
}
$('rows').onclick=e=>{
  const el=e.target.closest('[data-hash]')
  if(el) detail(el.dataset.hash)
}

function search(open) {
  $('find').hidden=!open
  $('search').setAttribute('aria-expanded',String(open))
  if(open) $('query').focus()
  else {$('query').value='';limit=8;renderRows()}
}
function select(kind) {
  filter=kind;limit=8
  document.querySelectorAll('[data-type]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.type===kind)))
  renderRows()
}
document.querySelectorAll('[data-type]').forEach(b=>b.onclick=()=>select(b.dataset.type))
$('search').onclick=()=>search($('find').hidden)
$('closeFind').onclick=()=>search(false)
$('query').oninput=()=>{limit=8;renderRows()}
$('query').onkeydown=e=>{if(e.key==='Escape') search(false)}
$('more').onclick=()=>{limit+=12;renderRows()}
$('export').onclick=()=>{
  const rows=matches().map(t=>[t.hash,t.from,t.to,t.block,t.time?new Date(t.time*1000).toISOString():'',
    direction(t,state.address),status(t,state),t.value,t.failed?'0':t.value,t.executionFee??''])
  rows.unshift(['hash','from','to','block','time_utc','direction','status','requested_wei','nonfailed_value_wei','sender_execution_fee_wei'])
  const blob=new Blob([rows.map(parts=>parts.join(',')).join('\r\n')],{type:'text/csv'})
  const link=document.createElement('a')
  link.href=URL.createObjectURL(blob)
  link.download='ethertrail-'+(demo?'demo':state.address)+'-activity.csv'
  link.click()
  setTimeout(()=>URL.revokeObjectURL(link.href),2000)
}
async function api(data) {
  const response=await fetch('/api/watch',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({address:state.address,...data}),signal:AbortSignal.timeout(30000)})
  const result=await response.json()
  if(!response.ok) throw new Error(result.error || 'Could not load this snapshot.')
  return result
}
function schedule(delay) {
  clearTimeout(timer)
  if(!demo && !indexed && !document.hidden) timer=setTimeout(sync,delay)
}
async function pending(id) {
  const requests=state.transactions.filter(tx=>tx.block===null)
  pendingProblem=''
  for (const tx of requests) {
    if(id!==epoch) return
    try {
      const {transaction}=await api({hash:tx.hash})
      if (id!==epoch || !state.transactions.some(t=>t.hash===tx.hash)) continue
      if (transaction.block!==null) {
        checkTracked(state,transaction)
        observe(merge(state,[transaction]));save()
      }
    } catch {
      if(id===epoch) pendingProblem='Could not verify a tracked hash. Its pending status may be stale.'
    }
  }
}
async function sync(older=false) {
  if(running || demo) return
  if(indexed) return serverSync(older?'older':'refresh')
  const id=epoch
  running=true
  clearTimeout(timer)
  let delay=connected?24000:8000
  $('older').disabled=true
  $('older').textContent=older?'Scanning…':'Scan earlier blocks'
  $('refresh').disabled=true
  try {
    const page=await api(older?{before:state.first}:{cursor:state.trail.at(-1),restart:state.restart})
    if(id!==epoch) return
    const next=applyPage(state,page,older)
    observe(next)
    save()
    error='';failures=0;verified=!page.rewind
    if(page.rewind || older || state.trail.at(-1).number < state.head) delay=500
    else await pending(id)
  } catch(e) {
    if(id!==epoch) return
    if(older) toast('History scan failed. Please try again.')
    else {
      delay=Math.min(60000,4000*2**Math.min(failures++,4))
      const reason=e.message==='Failed to fetch'?'Unable to reach Sepolia.':(e.message || 'Disconnected.')
      error=reason.replace(/ Retrying.*$/,'')+' Retrying automatically.'
    }
  } finally {
    if(id===epoch) {
      running=false
      $('older').textContent='Scan earlier blocks'
      render();schedule(refreshQueued&&!error?350:delay);refreshQueued=false
    }
  }
}
function useWallet(next,initial=false) {
  disconnect?.();disconnect=null;connected=false;refreshQueued=false
  alerts=[];unseen=0;updateAlerts()
  clearTimeout(timer);epoch++;running=false;error='';pendingProblem='';failures=0;verified=false
  $('older').textContent='Scan earlier blocks'
  if(indexed) {
    if(!initial) {try {browserStorage?.setItem(activeKey,next?.address??'')} catch {}}
  } else if(!next) shelf.select(null)
  demo=!next
  if (demo) {
    start=Date.now();attempts=[]
    state=demoState(start)
  } else {
    state=next
    save()
  }
  $('modal').close();search(false);select('All');render()
  if(!demo && indexed) readServer()
  if(!demo && !indexed) {
    const current=epoch
    disconnect=watchHeads({
      onStatus:live=>{if(current===epoch) {connected=live;if(!live&&!running&&!error) schedule(1000)}},
      onHead:()=>{
        if(current!==epoch || document.hidden || error) return
        if(running) refreshQueued=true
        else sync()
      }
    })
    sync()
  }
}
$('refresh').onclick=()=>sync()
$('older').onclick=()=>sync(true)
function renderWalletName() {
  const name=demo?'':wallets.find(item=>item.address===state.address)?.label
  $('walletName').textContent=name || 'Wallet overview'
  $('walletName').title=name||''
  $('savedCount').textContent=wallets.length
  $('savedCount').hidden=!wallets.length
}
function updates() {
  if(demo || document.hidden) return
  if(indexed) readServer()
  else sync()
}
window.addEventListener('online',updates)
document.addEventListener('visibilitychange',updates)

function timeline(tag) {
  const steps=tag==='Failed'?['Pending','Failed']:['Pending','Included','Finalized']
  return '<ol class="timeline">'+steps.map((v,i)=>'<li class="'+(i<=steps.indexOf(tag)?'done ':'')+
    (v==='Failed'?'bad':'')+'">'+icon(v.toLowerCase())+v+'</li>').join('')+'</ol>'
}
function updateAlerts(){
  $('alerts').className=unseen?'icon unread':'icon'
  $('alerts').setAttribute('aria-label',unseen?unseen+' new activity alerts':'Activity alerts')
}
function observe(next) {
  const changes=transitions(state,next)
  state=next
  if(!changes.length) return
  const now=Math.floor(Date.now()/1000)
  alerts=[...changes.map(change=>({...change,now})),...alerts].slice(0,25)
  unseen=Math.min(alerts.length,unseen+changes.length)
  updateAlerts()
  if(!$('modal').open) toast(changes.length>1?changes.length+' transfer updates':
    direction(changes[0].tx,state.address)+' · '+changes[0].event)
}
$('alerts').onclick=()=>{
  unseen=0;updateAlerts()
  showModal('Activity alerts','<p class="description">Updates for this wallet since you opened it.</p>'+
    (alerts.map(({tx,event,now})=>'<div class="pair"><div><b>'+direction(tx,state.address)+' · '+esc(event)+'</b>'+
      '<small>'+short(tx.hash)+' · '+ago(now)+'</small></div><span>'+(hidden?'••••':esc(eth(tx.value,6)))+' ETH</span></div>').join('') ||
      '<p>No new activity yet.'+(demo?' Simulate a transfer to follow its progress.':'')+'</p>'))
}

async function readServer() {
  if(demo || !indexed) return
  const version=++readVersion, id=epoch
  try {
    const data=await indexRequest('read',state.address)
    if(version!==readVersion || id!==epoch) return
    connected=data.connected;verified=data.verified
    error=data.error?data.error+' Retrying automatically.':''
    pendingProblem=data.warning
    observe(data.state)
  } catch {
    if(version!==readVersion || id!==epoch) return
    error='Local server unavailable. Showing the last saved snapshot.'
    verified=false
  }
  render()
}
async function serverSync(action) {
  const id=epoch
  running=true
  $('refresh').disabled=true;$('older').disabled=true
  if(action==='older') $('older').textContent='Scanning…'
  try {await indexRequest(action,state.address)}
  catch(e) {if(id===epoch) toast(e.message)}
  finally {
    if(id===epoch) {
      running=false
      $('older').textContent='Scan earlier blocks'
      await readServer()
    }
  }
}
async function loadWallets() {
  if(!indexed) {wallets=shelf.list();renderWalletName();return}
  const version=++listVersion
  const list=await indexRequest('list')
  if(version!==listVersion) return
  wallets=list.wallets
  if(!demo && !wallets.some(w=>w.address===state.address)) useWallet(null)
  renderWalletName()
}
async function bootServer() {
  let preferred=null
  try {preferred=browserStorage?.getItem(activeKey)} catch {}
  const id=epoch
  try {
    await loadWallets()
    if(id===epoch && wallets.some(w=>w.address===preferred)) useWallet(blank(preferred))
  } catch {toast('Local server unavailable. Start Ethertrail to load saved wallets.')}
  if(typeof EventSource!=='undefined') {
    feed=new EventSource('/api/events')
    feed.onmessage=async event=>{
      if(event.data==='list') {
        try {await loadWallets()} catch {}
      }
      if(!demo && (event.data==='list'||event.data===state.address)) readServer()
    }
    feed.onerror=()=>{
      if(demo) return
      connected=false;verified=false
      error='Reconnecting to the local server…'
      renderInfo()
      checkout.refresh()
    }
  }
  setInterval(()=>{if(!document.hidden && !demo) readServer()},20000)
}
function openWatch(existing=null) {
  const editing=!!existing
  showModal(editing?'Rename wallet':'Watch a Sepolia address',
    '<form id="watchForm"><label for="publicAddress">Public address</label><input id="publicAddress" placeholder="0x…" autocomplete="off" spellcheck="false" required '+
    (editing?'readonly value="'+esc(existing.address)+'"':'')+'>'+
    '<label for="nickname">Wallet name <span class="optional">Optional</span></label><input id="nickname" maxlength="32" placeholder="Test wallet" value="'+esc(existing?.label??'')+'">'+
    '<small>'+(indexed?'Saved in SQLite on this computer. The server monitors every saved wallet while running.':
    'Saved in this browser. Only the selected wallet updates while open.')+' Public addresses go to a Sepolia provider. Never enter a recovery phrase or key.</small>'+
    '<p id="issue" class="error" role="alert"></p><div class="dialogActions">'+
    (!demo?'<button type="button" class="textBtn" id="demo">Open demo</button>':'')+
    '<button class="primary" id="submitWallet">'+(editing?'Save name':'Watch address')+'</button></div></form>')
  $(editing?'nickname':'publicAddress').focus()
  if ($('demo')) $('demo').onclick=()=>useWallet(null)
  $('watchForm').onsubmit=async e=>{
    e.preventDefault()
    const form=e.target
    const address=$('publicAddress').value.trim().toLowerCase()
    if (!addressRE.test(address)) {$('issue').textContent='Use 0x followed by 40 hexadecimal characters.';return}
    const old=wallets.find(w=>w.address===address)
    const label=$('nickname').value.trim() || (editing?'':old?.label||'')
    $('submitWallet').disabled=true
    try {
      let next
      if(indexed) {
        next=(await indexRequest('add',address,{label})).state
        await loadWallets()
      } else {
        next=shelf.read(address)??blank(address)
        const selected=shelf.selected
        shelf.save(next,label)
        if(editing) shelf.select(selected)
        await loadWallets()
      }
      if(form!==$('watchForm') || !$('modal').open) return
      if(editing) {renderWalletName();showWallets()}
      else useWallet(next)
    } catch(err) {
      if(form===$('watchForm')) {$('submitWallet').disabled=false;$('issue').textContent=err.message}
    }
  }
}
$('watch').onclick=()=>openWatch()
function showWallets() {
  showModal('Watchlist','<p class="description">'+(indexed?'All saved wallets update while the local server runs.':'Choose an address to resume tracking.')+'</p>'+
    (wallets.map(({address,label},i)=>'<div class="walletItem"><button class="walletChoice" data-choice="'+i+'">'+
      '<b>'+esc(label||'Wallet '+(i+1))+'</b><span>'+short(address,9,6)+(!demo&&address===state.address?' · Selected':'')+'</span></button>'+
      '<button class="textBtn" data-edit="'+i+'">Rename</button><button class="icon" title="Remove wallet" aria-label="Remove wallet '+(i+1)+'" data-remove="'+i+'">'+icon('x')+'</button></div>').join('')||
      '<p>No saved addresses yet.</p>')+
    '<div class="dialogActions">'+(!demo?'<button class="textBtn" id="demo">Open demo</button>':'')+
    '<button class="primary" id="addAnother" '+(wallets.length>=8?'disabled':'')+'>Watch address</button></div>')
  if($('demo')) $('demo').onclick=()=>useWallet(null)
  $('addAnother').onclick=()=>openWatch()
  const displayed=wallets.slice()
  for(const btn of $('content').querySelectorAll('[data-choice]')) btn.onclick=()=>{
    const {address}=displayed[btn.dataset.choice]
    useWallet(indexed?blank(address):shelf.read(address))
  }
  for(const btn of $('content').querySelectorAll('[data-edit]')) btn.onclick=()=>openWatch(displayed[btn.dataset.edit])
  for(const btn of $('content').querySelectorAll('[data-remove]')) btn.onclick=()=>removeWallet(displayed[btn.dataset.remove])
}
function removeWallet(item) {
  const {address,label}=item
  showModal('Remove wallet?','<p>Remove '+esc(label||'this address')+' ('+short(address)+') and erase its saved history '+(indexed?'on this computer':'in this browser')+'?</p>'+
    '<p class="description">This stops tracking. On-chain funds and transactions stay unchanged.</p>'+
    '<div class="dialogActions"><button class="secondary" id="back">Cancel</button><button class="primary" id="confirm">Remove wallet</button></div>')
  $('back').onclick=showWallets
  $('confirm').onclick=async()=>{
    $('confirm').disabled=true
    try {
      if(indexed) {await indexRequest('forget',address);checkout.forget(address)}
      else shelf.forget(address)
      if(!demo && address===state.address) useWallet(null)
      await loadWallets()
      $('modal').close();toast('Wallet removed')
    } catch(e){$('content').textContent=e.message}
  }
}
$('watchlist').onclick=async()=>{
  try {await loadWallets();showWallets()}
  catch {showModal('Watchlist','<p>Could not reach the local wallet server. Restart it and try again.</p>')}
}
async function browse(cursor=null,previous=[]) {
  const address=state.address
  showModal('Transfer archive','<p id="loadingPage">Loading saved transfers…</p>')
  const token=$('loadingPage')
  try {
    const {transactions,after}=await indexRequest('history',address,{after:cursor})
    if(token!==$('loadingPage') || !$('modal').open || address!==state.address) return
    $('content').innerHTML='<p class="description">Mined transfers · Page '+(previous.length+1)+'</p>'+
      (transactions.map(tx=>'<div class="pair"><div><a href="'+explorer+'tx/'+esc(tx.hash)+'" target="_blank" rel="noopener noreferrer">'+short(tx.hash)+'</a><small>'+
        num(tx.block)+' · '+status(tx,state)+'</small></div><div>'+direction(tx,address)+'<small>'+(hidden?'••••':esc(eth(tx.value,6)))+' ETH</small></div></div>').join('')||'<p>No mined transfers yet.</p>')+
      '<div class="dialogActions"><button id="newerPage" class="secondary" '+(!previous.length?'disabled':'')+'>Newer</button><button class="primary" id="olderPage" '+(!after?'disabled':'')+'>Older</button></div>'
    $('newerPage').onclick=()=>browse(previous.at(-1),previous.slice(0,-1))
    $('olderPage').onclick=()=>browse(after,[...previous,cursor])
    $('modal').scrollTop=0
  } catch(e) {if(token===$('loadingPage')) token.textContent=e.message}
}
$('archive').onclick=()=>browse()
const checkout=mountCheckout({
  $,indexed,showModal,esc,short,icon,copy,toast,detail,
  current:()=>({state,demo,epoch,hidden,verified,error,render}),
  async openAccount(address) {
    const old=wallets.find(w=>w.address===address)
    const data=await indexRequest('add',address,{label:old?.label??'MetaMask'})
    await loadWallets()
    useWallet(data.state)
  },
  simulate({to,value}) {
    attempts.push({at:Date.now(),to:to.toLowerCase(),value:String(value)})
    observe(demoState(start,attempts))
    search(false);select('All');render();detail(state.transactions[0].hash)
  },
  async register(address,hash) {
    await indexRequest('register',address,{hash})
    if(!demo && state.address===address) {
      search(false);select('All');await readServer()
    }
  },
  async stopWaiting(hash) {
    await indexRequest('untrack',state.address,{hash})
    await readServer()
  }
})
$('action').onclick=()=>{
  if(demo) return checkout.practice()
  showModal('Track a transaction',
    '<p class="description">Follow a native ETH transfer involving '+short(state.address)+' on Sepolia. A pending transfer needs a public transaction hash.</p>'+
    '<form id="trackForm"><label for="txHash">Transaction hash</label><input id="txHash" placeholder="0x…" autocomplete="off" spellcheck="false" required>'+
    '<p class="error" id="issue" role="alert"></p><div class="dialogActions"><button class="primary" id="submitHash">Track transaction</button></div></form>')
  $('txHash').focus()
  $('trackForm').onsubmit=async e=>{
    e.preventDefault()
    const hash=$('txHash').value.trim().toLowerCase()
    const form=e.target
    if (!hashRE.test(hash)) {$('issue').textContent='Use 0x followed by 64 hexadecimal characters.';return}
    if(state.transactions.some(t=>t.hash===hash)) return detail(hash)
    if(state.transactions.filter(t=>t.block===null).length>=3) {$('issue').textContent='Only three pending hashes can be tracked at once.';return}
    $('submitHash').disabled=true;$('issue').textContent='Checking Sepolia…'
    try {
      if(indexed) {
        const data=await indexRequest('track',state.address,{hash})
        if(!$('modal').open || form!==$('trackForm')) return
        observe(data.state)
        search(false);select('All');render()
        if(state.transactions.some(t=>t.hash===hash)) detail(hash)
        else showModal('Saved in archive','<p>This transfer is older than the most recent 500 entries. Find it in Browse archive.</p>')
        return
      }
      const {transaction}=await api({hash})
      if(!$('modal').open || form!==$('trackForm')) return
      checkTracked(state,transaction)
      observe(merge(state,[transaction]))
      if (!state.transactions.some(t=>t.hash===hash)) throw new Error('This transaction is outside the latest 500 transfers.')
      save();search(false);select('All');render();detail(hash)
    } catch(err) {
      if(form===$('trackForm')) {$('issue').textContent=err.message;$('submitHash').disabled=false}
    }
  }
}
$('about').onclick=()=>showModal('How tracking works',
  '<p><b>Demo mode</b> uses simulated balances and five-second blocks. Edit the sample transfer and review it. It uses no real wallet or gas.</p>'+
  (indexed?'<p><b>Connect wallet</b> links MetaMask for this tab. Send test ETH is available only for the matching Sepolia account after sync. Review the full recipient and fees, then approve in the extension. Disconnecting leaves the public watchlist intact.</p>':'')+
  '<p><b>Watchlist</b> saves up to eight addresses. '+(indexed?'The local server monitors each one until the server stops. It keeps a SQLite archive on your computer.':'This browser monitors the selected wallet while open. Reopening it resumes from its saved block.')+'</p>'+
  '<p><b>Watch address</b> starts with six recent blocks. Block notifications trigger updates, with polling as a fallback. The bell shows up to 25 changes for your current session.</p>'+
  '<p><b>Scan earlier blocks</b> checks six more blocks. The activity list and CSV cover the latest 500 matching transfers. '+(indexed?'Browse archive includes older mined transfers. ':'')+'Only direct, positive-value ETH transfers appear. Fees and internal activity can change the balance separately.</p>'+
  '<p><b>Track transaction</b> checks a known hash. Pending means the provider saw it without a block. Included means the receipt confirms success. Finalized means the network finalized that block. Failed means execution reverted and the sender may still have paid gas.</p>'+
  '<p>Displayed amounts are truncated to six decimal places. Open a transfer for the exact value.</p>'+
  (demo?'':'<a href="'+explorer+'address/'+esc(state.address)+'" target="_blank" rel="noopener noreferrer">Full history on Etherscan</a>'))
setInterval(()=>{
  if(document.hidden) return
  if(demo) {
    const next=demoState(start,attempts)
    if(next.head!==state.head) {observe(next);render();return}
  }
  renderInfo()
  document.querySelectorAll('[data-time]').forEach(el=>el.textContent=ago(Number(el.dataset.time)))
},1000)
if(indexed) {
  useWallet(null,true)
  bootServer()
} else useWallet(shelf.read(shelf.selected))
