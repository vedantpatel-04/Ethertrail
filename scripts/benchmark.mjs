import assert from 'node:assert/strict'
import {mkdtempSync, rmSync} from 'node:fs'
import {arch, cpus, platform, release, tmpdir} from 'node:os'
import {join} from 'node:path'
import {performance} from 'node:perf_hooks'
import {Archive} from '../server/archive.js'
import {WINDOW} from '../server/chain.js'
import {Monitor} from '../server/monitor.js'
import {addr, hash, hex, makeTx, network, sender} from '../tests/fixture.js'

const checkpointHeight = 100
const blockCount = 1200
const transfersPerBlock = 4
const catchUpWarmups = 1
const catchUpSamples = 5
const lookupWarmups = 50
const lookupSamples = 250
const head = checkpointHeight + blockCount
const finalized = head - 6
const balance = 987654321234567890n
const pages = Math.ceil(blockCount / WINDOW)

function populate(node) {
  const expected = []
  for (let block = checkpointHeight + 1; block <= head; block++) {
    for (let index = 0; index < transfersPerBlock; index++) {
      const id = block * transfersPerBlock + index
      const value = BigInt(id) * 10n ** 15n
      const failed = id % 13 === 0
      const tx = makeTx(block, {hash: hash(100_000 + id), transactionIndex: hex(index), value: hex(value)})
      node.add(block, tx, !failed)
      expected.push({hash: tx.hash, from: sender, to: addr, value: String(value), block,
        blockHash: hash(block), time: 1730000000 + block, index, failed, executionFee: null})
    }
  }
  node.balances.set(head, balance)
  return expected.reverse()
}

function assertCheckpoint(archive) {
  const saved = archive.checkpoint(addr)
  assert.equal(saved.head, head)
  assert.equal(saved.finalized, finalized)
  assert.equal(saved.balance, String(balance))
  assert.equal(saved.first.number, checkpointHeight - WINDOW + 1)
  assert.deepEqual(saved.trail, Array.from({length: head - finalized + 1}, (_, i) => {
    const number = finalized + i
    return {number, hash: hash(number), parent: hash(number - 1), time: 1730000000 + number}
  }))
}

async function assertHistory(monitor, archive, expected) {
  const totals = archive.db.prepare('SELECT count(*) AS rows, count(DISTINCT hash) AS uniqueHashes FROM transfers').get()
  assert.equal(totals.rows, expected.length)
  assert.equal(totals.uniqueHashes, expected.length)
  let after = null
  for (let offset = 0; offset < expected.length; offset += 100) {
    const {transactions, after: next} = await monitor.action({action: 'history', address: addr, after})
    assert.deepEqual(transactions, expected.slice(offset, offset + 100))
    const last = transactions.at(-1)
    assert.deepEqual(next, offset + 100 < expected.length ? {block: last.block, index: last.index} : null)
    after = next
  }
}

async function measure({lookups}) {
  const directory = mkdtempSync(join(tmpdir(), 'ethertrail-benchmark-'))
  const file = join(directory, 'archive.sqlite')
  const node = network()
  const expected = populate(node)
  let archive
  try {
    archive = new Archive(file)
    archive.add(addr, 'Benchmark wallet')
    await new Monitor(archive, node.call).sync(addr)
    const checkpoint = archive.checkpoint(addr)
    assert.equal(checkpoint.trail.at(-1).number, checkpointHeight)
    assert.equal(checkpoint.trail.at(-1).hash, hash(checkpointHeight))
    assert.equal(checkpoint.balance, '3000000000000000001')
    archive.close()
    archive = null

    node.head = head
    node.finalized = finalized
    node.calls.length = 0
    archive = new Archive(file)
    const {version: sqlite} = archive.db.prepare('SELECT sqlite_version() AS version').get()
    assert.equal(archive.db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal')
    assert.deepEqual(archive.checkpoint(addr), checkpoint)
    const monitor = new Monitor(archive, node.call)

    const start = performance.now()
    for (let page = 0; page < pages; page++) await monitor.sync(addr)
    const catchUpMs = performance.now() - start

    assert.deepEqual(node.calls.filter(([method, , full]) => method === 'eth_getBlockByNumber' && full)
      .map(([, block]) => Number(block)), Array.from({length: blockCount}, (_, i) => checkpointHeight + 1 + i))
    assert.deepEqual(node.calls.filter(([method]) => method === 'eth_getTransactionReceipt')
      .map(([, txHash]) => txHash), expected.toReversed().map(tx => tx.hash))
    assert.deepEqual(node.calls.filter(([method]) => method === 'eth_getBalance'),
      [['eth_getBalance', addr, hex(head)]])
    const caughtUp = monitor.read(addr)
    assert.equal(caughtUp.verified, true)
    assert.equal(caughtUp.error, '')
    assert.equal(caughtUp.state.total, expected.length)
    assert.equal(caughtUp.state.trimmed, true)
    assert.deepEqual(caughtUp.state.transactions, expected.slice(0, 500))
    assertCheckpoint(archive)
    await assertHistory(monitor, archive, expected)

    const lookupMs = []
    if (lookups) {
      node.calls.length = 0
      const hashes = []
      for (let i = 0; i < lookupWarmups + lookupSamples; i++) {
        const tx = expected[i * 137 % caughtUp.state.transactions.length]
        const input = {action: 'track', address: addr, hash: tx.hash}
        const start = performance.now()
        const result = await monitor.action(input)
        const elapsed = performance.now() - start
        if (i >= lookupWarmups) lookupMs.push(elapsed)
        hashes.push(tx.hash)
        assert.equal(result.verified, true)
        assert.equal(result.error, '')
        assert.equal(result.state.total, expected.length)
        assert.deepEqual(result.state.transactions.find(item => item.hash === tx.hash), tx)
      }
      assert.deepEqual(node.calls.filter(([method]) => method === 'eth_getTransactionByHash')
        .map(([, txHash]) => txHash), hashes)
      assertCheckpoint(archive)
      await assertHistory(monitor, archive, expected)
    }
    return {catchUpMs, lookupMs, sqlite}
  } finally {
    try {
      archive?.close()
    } finally {
      rmSync(directory, {recursive: true, force: true})
    }
  }
}

function summarize(samples) {
  const sorted = [...samples].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
  return {medianMs: median, p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1], sampleCount: sorted.length}
}

const startedAtUtc = new Date().toISOString()
const runtimeStart = performance.now()
for (let run = 0; run < catchUpWarmups; run++) await measure({lookups: false})
const runs = []
for (let run = 0; run < catchUpSamples; run++) runs.push(await measure({lookups: true}))
const totalRuntimeMs = performance.now() - runtimeStart

const result = {
  startedAtUtc,
  environment: {platform: platform(), release: release(), arch: arch(), cpu: cpus()[0]?.model.trim() ?? null,
    logicalCpus: cpus().length, node: process.version, sqlite: runs[0].sqlite, journalMode: 'wal'},
  workload: {wallets: 1, checkpointHeight, head, finalized, blockCount, blocksPerPage: WINDOW, transfersPerBlock,
    archivedTransfers: blockCount * transfersPerBlock, pages, catchUpWarmups, catchUpSamples,
    lookupWarmupsPerRun: lookupWarmups, lookupSamplesPerRun: lookupSamples, balanceWei: String(balance)},
  methodology: {
    clock: 'performance.now() in milliseconds, median and nearest-rank p95',
    catchUp: 'Sequential Monitor.sync calls on a new file-backed archive per run, seeded and reopened before timing. Times omit fixture creation, background scheduling and assertions.',
    lookup: 'Sequential Monitor.action(track) calls on existing mined hashes drawn from the latest 500 rows, including RPC validation, SQLite upsert and the returned wallet snapshot.',
    rpc: 'In-process deterministic fixture, without network, HTTP or WebSocket overhead.',
  },
  catchUp: summarize(runs.map(run => run.catchUpMs)),
  lookup: summarize(runs.flatMap(run => run.lookupMs)),
  runs: runs.map(run => ({catchUpMs: run.catchUpMs, lookup: summarize(run.lookupMs)})),
  practicalRuntime: {totalMs: totalRuntimeMs, includesWarmupsAndAssertions: true},
  checks: {resumedFromSavedCheckpoint: true, orderedBlockCoverage: true, receiptCoverage: true,
    headAndFinality: true, pinnedBalance: true, uniqueAndCompleteHistory: true, lookupMatches: true,
    lookupPreservesCheckpointAndHistory: true},
}
process.stdout.write(JSON.stringify(result, null, 2) + '\n')
