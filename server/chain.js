export const CHAIN_ID = 11155111
export const WINDOW = 6
export const PUBLIC_RPC = 'https://ethereum-sepolia-rpc.publicnode.com'
const addressPattern = /^0x[0-9a-fA-F]{40}$/
const hashPattern = /^0x[0-9a-fA-F]{64}$/

export class WatchError extends Error {
  constructor(message, status = 503) {
    super(message)
    this.status = status
  }
}

function verify(condition, message = 'Inconsistent Sepolia data.') {
  if (!condition) throw new WatchError(message)
}
function height(value) {
  return Number.isSafeInteger(value) && value >= 0
}
function numberOf(value) {
  verify(typeof value === 'string' && /^0x[0-9a-f]+$/i.test(value))
  const n = Number(value)
  verify(height(n))
  return n
}
function wei(value) {
  verify(typeof value === 'string' && /^0x[0-9a-f]{1,64}$/i.test(value))
  return BigInt(value).toString()
}
function hashOf(value) {
  verify(hashPattern.test(value))
  return value.toLowerCase()
}
function hex(value) {
  return '0x' + value.toString(16)
}

export function rpcClient(endpoint = PUBLIC_RPC, send = fetch) {
  let id = 0
  return async function call(method, ...params) {
    const key = ++id
    const response = await send(endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: {'Content-Type': 'application/json', 'Accept': 'application/json'},
      body: JSON.stringify({jsonrpc: '2.0', id: key, method, params})
    })
    if (response.status === 429) throw new WatchError('Sepolia rate limit reached.', 429)
    verify(response.ok, 'Sepolia provider unavailable.')
    const msg = await response.json()
    verify(msg.id === key && !msg.error && Object.hasOwn(msg, 'result'),
      'The provider could not return this Sepolia snapshot.')
    return msg.result
  }
}

function header(block) {
  verify(block)
  return {
    number: numberOf(block.number), hash: hashOf(block.hash),
    parent: hashOf(block.parentHash), time: numberOf(block.timestamp)
  }
}

async function checkBlock(call,block) {
  const current=header(await call('eth_getBlockByNumber',hex(block.number),false))
  verify(current.number===block.number && current.hash===block.hash,'Chain changed during the read. Check the block again.')
}

export async function balanceAt(call,address,block) {
  const value=await call('eth_getBalance',address,hex(block.number))
  verify(value!=null,'Balance unavailable for this block. Check the provider’s historical state coverage.')
  const balance=wei(value)
  await checkBlock(call,block)
  return balance
}

function transfer(tx, address) {
  verify(addressPattern.test(tx.from) && (tx.to === null || addressPattern.test(tx.to)))
  const from = tx.from.toLowerCase()
  const to = tx.to?.toLowerCase() ?? null
  const value = wei(tx.value)
  if (value === '0' || (from !== address && to !== address)) return null
  return {hash: hashOf(tx.hash), from, to, value}
}

async function mined(call, tx, block, address) {
  const item = transfer(tx, address)
  if (!item) return null
  verify(hashOf(tx.blockHash) === block.hash && numberOf(tx.blockNumber) === block.number)
  const receipt = await call('eth_getTransactionReceipt', item.hash)
  verify(receipt!=null,'Waiting for the receipt for block '+block.number+'. The transfer result is unknown.')
  verify(hashOf(receipt.transactionHash) === item.hash &&
    hashOf(receipt.blockHash) === block.hash && numberOf(receipt.blockNumber) === block.number)
  const status = numberOf(receipt.status)
  verify(status === 0 || status === 1)
  const executionFee = receipt.gasUsed == null || receipt.effectiveGasPrice == null ? null :
    String(BigInt(wei(receipt.gasUsed)) * BigInt(wei(receipt.effectiveGasPrice)))
  return {...item, block: block.number, blockHash: block.hash, time: block.time,
    index: numberOf(tx.transactionIndex), failed: status === 0, executionFee}
}

async function track(call, address, hash) {
  const tx = await call('eth_getTransactionByHash', hash)
  if (!tx) throw new WatchError('Transaction not found on Sepolia. Check the hash or try again later.', 404)
  verify(hashOf(tx.hash) === hash)
  const item = transfer(tx, address)
  if (!item) throw new WatchError('This is not a native ETH transfer involving this address.', 422)
  if (tx.blockNumber === null) {
    verify(tx.blockHash===null)
    return {...item, block: null, time: null, failed: false}
  }
  const block = header(await call('eth_getBlockByNumber', tx.blockNumber, false))
  const transaction=await mined(call, tx, block, address)
  await checkBlock(call,block)
  return transaction
}

export async function queryWallet(input, call, atBlock) {
  if (typeof input?.address !== 'string' || !addressPattern.test(input.address)) {
    throw new WatchError('Enter a public address with 40 hexadecimal characters after 0x.', 400)
  }
  const address = input.address.toLowerCase()
  const {cursor, before, hash, restart} = input
  if ((cursor != null && (!height(cursor.number) || !hashPattern.test(cursor.hash))) ||
      (before != null && (!height(before.number) || !hashPattern.test(before.parent) || before.number < 1)) ||
      (restart != null && (!height(restart) || before || cursor)) ||
      (before && cursor) || (hash != null && (typeof hash !== 'string' || !hashPattern.test(hash)))) {
    throw new WatchError('Invalid block reference or transaction hash.', 400)
  }

  verify(numberOf(await call('eth_chainId')) === CHAIN_ID, 'Wrong network. A Sepolia RPC is required.')
  if (hash) return {transaction: await track(call, address, hash.toLowerCase())}

  const getBlock = (tag, full = false) => call('eth_getBlockByNumber', tag, full)
  const [latest, finalized] = await Promise.all(['latest','finalized'].map(async tag => header(await getBlock(tag))))
  verify(finalized.number <= latest.number)
  if(atBlock!=null) verify(height(atBlock) && atBlock<=latest.number)
  const head=atBlock==null?latest:header(await getBlock(hex(atBlock)))
  verify((atBlock==null || head.number===atBlock) && (!cursor || cursor.number<=head.number))
  const resume = cursor ? cursor.number + 1 : restart
  const end = before ? before.number - 1 : resume == null ? head.number : Math.min(head.number, resume + WINDOW - 1)
  const start = resume ?? atBlock ?? Math.max(0, end - WINDOW + 1)
  verify(end <= head.number && start <= head.number + (cursor ? 1 : 0))
  const blocks = []
  const transactions = []
  for (let first = start; first <= end; first += 3) {
    const count = Math.min(3, end - first + 1)
    const batch = await Promise.all(Array.from({length:count}, (_,i) => getBlock(hex(first+i), true)))
    for (const [i, raw] of batch.entries()) {
      const block = header(raw)
      verify(block.number === first + i && Array.isArray(raw.transactions))
      const previous = blocks.at(-1)
      if (previous) verify(previous.hash === block.parent)
      else if (cursor && cursor.hash !== block.parent) return {rewind:true}
      if (block.number === finalized.number) verify(block.hash === finalized.hash)
      blocks.push(block)
      for (const tx of raw.transactions) {
        if (tx.from?.toLowerCase() !== address && tx.to?.toLowerCase() !== address) continue
        const item = await mined(call, tx, block, address)
        if (item) transactions.push(item)
      }
    }
  }

  const tip = blocks.at(-1) ?? cursor
  if (before) {
    verify(tip.hash === before.parent, 'Chain changed during the history scan. Sync and try again.')
    return {blocks, transactions}
  }
  if (end === head.number && tip.hash !== head.hash) {
    if (!blocks.length) return {rewind:true}
    throw new WatchError('The latest block changed during the scan.')
  }
  const balance=end===head.number?await balanceAt(call,address,tip):null
  if(balance===null) await checkBlock(call,tip)
  const settled=finalized.number>head.number?head:finalized
  return {blocks, transactions, head:head.number, finalized:settled.number, finalizedHash:settled.hash, balance}
}
