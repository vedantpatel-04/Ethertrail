import {createServer} from 'node:http'
import {mkdir} from 'node:fs/promises'
import {localApp} from '../server/local.js'
import {rpcClient} from '../server/chain.js'
import {Monitor} from '../server/monitor.js'
import {Archive} from '../server/archive.js'
import {fileURLToPath} from 'node:url'
const port = Number(process.env.PORT || 4178)
const base = 'http://127.0.0.1:'+port
const folder=new URL('../.local/',import.meta.url)
await mkdir(folder,{recursive:true})
const archive=new Archive(fileURLToPath(new URL('sepolia.sqlite',folder)))
const clients=new Set()
const monitor=new Monitor(archive,rpcClient(process.env.SEPOLIA_RPC_URL || undefined),{
  url:process.env.SEPOLIA_WS_URL ?? (process.env.SEPOLIA_RPC_URL?null:undefined),
  notify(address) {
    for(const stream of clients) stream.write('data: '+(address||'list')+'\n\n')
  }
})
const server=createServer(async (req,res)=>{
  try {
    if(req.headers.host!=='127.0.0.1:'+port) {res.writeHead(403).end();return}
    const path = new URL(req.url,base).pathname
    if(path==='/api/events' && req.method==='GET') {
      if(req.headers['sec-fetch-site']!=='same-origin' || (req.headers.origin && req.headers.origin!==base)){
        res.writeHead(403).end();return
      }
      res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store'})
      res.write('retry: 3000\ndata: list\n\n')
      clients.add(res)
      res.on('close',()=>clients.delete(res))
      return
    }
    const chunks=[]
    let length=0
    for await (const chunk of req) {
      length+=chunk.length
      if (length>1024) {res.writeHead(413).end();return}
      chunks.push(chunk)
    }
    const request = new Request(base+req.url,{method:req.method,headers:req.headers,body:length?Buffer.concat(chunks):undefined})
    const response = await localApp(request,monitor)
    res.writeHead(response.status,Object.fromEntries(response.headers))
    res.end(Buffer.from(await response.arrayBuffer()))
  } catch {
    res.writeHead(500).end('Could not complete request')
  }
})
server.listen(port,'127.0.0.1',()=>{
  console.log('Ethertrail running at '+base)
  monitor.start()
})
process.once('SIGINT',()=>{
  monitor.stop()
  for(const client of clients) client.end()
  server.close()
  archive.close()
  process.exit(0)
})
