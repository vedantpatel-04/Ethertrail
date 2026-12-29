import {createHash,getHashes} from 'node:crypto'

export function checksumRecipient(input) {
  if(typeof input!=='string'||!/^0x[0-9a-fA-F]{40}$/.test(input)||/^0x0{40}$/.test(input))
    throw new Error('Enter a valid nonzero recipient address.')
  if(!getHashes().includes('keccak-256'))
    throw new Error('Address validation needs a Node build with Keccak-256. Use Node 24.24 or newer with Keccak enabled.')
  const body=input.slice(2), lower=body.toLowerCase()
  const digest=createHash('keccak-256').update(lower,'ascii').digest('hex')
  const result='0x'+Array.from(lower,(c,i)=>parseInt(digest[i],16)>=8?c.toUpperCase():c).join('')
  if(/[a-f]/.test(body)&&/[A-F]/.test(body)&&result!==input)
    throw new Error('The mixed-case recipient checksum is incorrect. Copy the address again.')
  return result
}

export async function recipientRoute(request) {
  const reply=(data,status)=>Response.json(data,{status,headers:{'Cache-Control':'no-store'}})
  if(request.method!=='POST') return reply({error:'Use POST.'},405)
  if(request.headers.get('content-type')?.split(';')[0]!=='application/json') return reply({error:'Expected JSON.'},415)
  const source=request.headers.get('origin')
  const site=request.headers.get('sec-fetch-site')
  if((source && source!==new URL(request.url).origin)||(site && site!=='same-origin')) return reply({error:'Local requests only.'},403)
  let input
  try {
    const body=await request.text()
    if(body.length>1024) return reply({error:'Request too large.'},413)
    input=JSON.parse(body)
  } catch {return reply({error:'Invalid JSON.'},400)}
  try {return reply({recipient:checksumRecipient(input?.address)},200)}
  catch(error) {return reply({error:error.message},400)}
}
