import { queryWallet, rpcClient, WatchError } from './chain.js'

const headers = {
  'Cache-Control':'no-store',
  'Referrer-Policy':'no-referrer',
  'X-Content-Type-Options':'nosniff',
  'Content-Security-Policy':"default-src 'self'; connect-src 'self' wss://ethereum-sepolia-rpc.publicnode.com; object-src 'none'; base-uri 'none'; form-action 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'"
}

export function service(assets, client = rpcClient) {
  return {
    async fetch(request, env = {}) {
      const path = new URL(request.url).pathname
      if (request.method === 'GET' && Object.hasOwn(assets,path)) {
        const [type,body] = assets[path]
        return new Response(body, {headers:{...headers,'Content-Type':type+'; charset=utf-8'}})
      }
      if (path !== '/api/watch') return new Response('Not found',{status:404,headers})
      const fail = (error,status) => Response.json({error},{status,headers})
      if (request.method !== 'POST') return fail('Use POST.',405)
      if (request.headers.get('Sec-Fetch-Site') === 'cross-site') return fail('Invalid origin.',403)
      if (!request.headers.get('Content-Type')?.startsWith('application/json')) return fail('Expected JSON.',415)
      let input
      try {
        if (Number(request.headers.get('Content-Length')) > 1024) return fail('Request too large.',413)
        const text = await request.text()
        if (text.length > 1024) return fail('Request too large.',413)
        input = JSON.parse(text)
      } catch {
        return fail('Invalid JSON.',400)
      }
      try {
        return Response.json(await queryWallet(input,client(env.SEPOLIA_RPC_URL || undefined)),{headers})
      } catch (error) {
        if (error instanceof WatchError) return fail(error.message,error.status)
        return fail('Unable to reach Sepolia. Check your connection or RPC provider.',503)
      }
    }
  }
}
