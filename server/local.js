import {readFile} from 'node:fs/promises'
import {localIndex} from './monitor.js'
import {service} from './index.js'
import {assetTypes} from './assets.js'
import {recipientRoute} from './recipient.js'

export async function localApp(request,monitor) {
  const path=new URL(request.url).pathname
  if(path==='/api/index') return localIndex(request,monitor)
  if(path==='/api/recipient') return recipientRoute(request)
  const name=path==='/'?'index.html':path.slice(1)
  const assets={}
  if(Object.hasOwn(assetTypes,name) || name==='signer.js') {
    let content=await readFile(new URL('../web/'+name,import.meta.url),'utf8')
    if(name==='index.html') content=content.replace('<html lang="en">','<html lang="en" data-backend="sqlite">')
    assets[path]=[assetTypes[name]??'text/javascript',content]
  }
  const result=await service(assets).fetch(request,process.env)
  if(name==='index.html') {
    result.headers.set('X-Frame-Options','DENY')
    result.headers.set('Content-Security-Policy',result.headers.get('Content-Security-Policy')+"; frame-ancestors 'none'")
  }
  return result
}
