export const SEPOLIA_WS = 'wss://ethereum-sepolia-rpc.publicnode.com'

export function watchHeads({url=SEPOLIA_WS, onHead, onStatus=()=>{}, Socket=globalThis.WebSocket,
  later=setTimeout, cancel=clearTimeout}) {
  if (!url || !Socket) return ()=>{}
  let stopped=false, socket, timeout, retry, failures=0, lastHash=''
  function connect() {
    if(stopped) return
    let ws, subscription=null, ended=false
    function lost() {
      if(ended || stopped) return
      ended=true
      cancel(timeout)
      try {ws?.close()} catch {}
      onStatus(false)
      retry=later(connect,Math.min(60000,2000*2**Math.min(failures++,5)))
    }
    function watchdog(ms) {
      cancel(timeout)
      timeout=later(lost,ms)
    }
    try {ws=socket=new Socket(url)} catch {lost();return}
    watchdog(12000)
    ws.onopen=()=>{
      if(ended || stopped) return
      ws.send(JSON.stringify({jsonrpc:'2.0',id:1,method:'eth_chainId',params:[]}))
    }
    let checked=false
    ws.onmessage=event=>{
      if(ended || stopped) return
      let msg
      try {msg=JSON.parse(event.data)} catch {return}
      if(msg?.error) {lost();return}
      if(!checked && msg?.id===1) {
        if(Number(msg.result)!==11155111) {lost();return}
        checked=true
        ws.send(JSON.stringify({jsonrpc:'2.0',id:2,method:'eth_subscribe',params:['newHeads']}))
      } else if(checked && !subscription && msg?.id===2 && typeof msg.result==='string' && msg.result) {
        subscription=msg.result
        watchdog(45000)
        onStatus(true)
        onHead()
      } else if(subscription && msg?.method==='eth_subscription' && msg.params?.subscription===subscription) {
        const hash=msg.params.result?.hash
        if(typeof hash!=='string'||!/^0x[a-fA-F0-9]{64}$/.test(hash)) return
        failures=0
        watchdog(45000)
        if(lastHash===hash) return
        lastHash=hash
        onHead()
      }
    }
    ws.onerror=ws.onclose=lost
  }
  connect()
  return ()=>{
    stopped=true
    cancel(timeout);cancel(retry)
    try {socket?.close()} catch {}
  }
}
