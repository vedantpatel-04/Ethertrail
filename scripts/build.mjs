import {mkdir,readFile,writeFile,copyFile} from 'node:fs/promises'
import {assetTypes} from '../server/assets.js'
const read = path => readFile(path, 'utf8')
const assets = {}
for (const [file,type] of Object.entries(assetTypes)) {
  assets[file === 'index.html' ? '/' : '/'+file] = [type,await read('web/'+file)]
}
const chain = await read('server/chain.js')
const service = (await read('server/index.js')).replace(/^import .*from '.\/chain.js'\r?\n/m,'')
const worker = chain+'\n'+service+'\nexport default service('+JSON.stringify(assets)+')\n'
await mkdir('dist/server',{recursive:true})
await mkdir('dist/.openai',{recursive:true})
try {
  await copyFile('.openai/hosting.json','dist/.openai/hosting.json')
} catch(error) {
  if (error.code!=='ENOENT') throw error
  await writeFile('dist/.openai/hosting.json','{}')
}
await writeFile('dist/server/index.js',worker)
console.log('Built Ethertrail, '+Buffer.byteLength(worker)+' bytes')
