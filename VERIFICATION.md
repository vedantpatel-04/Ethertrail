# Sepolia transfer verification brief

Use read-only queries for chain 11155111 and a disposable SQLite file. Never connect a real wallet or broadcast. Use only a mock extension for send tests.

**Public reference.** [Sepolia Etherscan](https://sepolia.etherscan.io/tx/0x0a41027fbb6cbff4f50de18f7a61e3e90e0441f92430e29616b69809ce6e128c) reports 0.05 ETH received by `0xC3B5Be6Ca6384beF8A09F9C4B4B87187006e96E6` in block 10,049,383 with a successful receipt. Compare the sender, recipient, hash, block, amount and execution fee with the explorer.

**States.** A saved hash alone means waiting for the provider. Pending requires an unmined transaction. A mined transaction with a missing receipt remains unverified. A matching successful receipt means Included until the canonical block reaches network finality. A reverted receipt means Failed, even after finality.

**Consistency.** Match the transaction, block and receipt by hash and height. Read the watched account balance in wei at the transfer height and recheck the canonical block hash. Compare it to the archived balance for that same block. Keep a later head balance separate. Never infer the balance from one transfer. A delayed receipt or provider error must leave the last verified checkpoint intact. A replacement before finality must remove orphaned data and allow one canonical row to return.

**Restart.** Limit the disposable monitor to the transfer block. Record the matching row count, transaction, checkpoint hash and balance. Stop the monitor, close the database and reopen the same file with a new monitor. Check the persisted record before network reads, then resync and repeat the lookup. Expect one matching row at all four checkpoints on a stable chain. A replaced block can temporarily leave zero rows until the transfer returns. A cached snapshot starts unverified.

**Evidence.** Report the receipt result, height, hash, balance, row counts and measured lookup and restart times. Separate live observations, explorer facts and fixture results. A missing historical balance, failed provider read or unexplained mismatch leaves live verification pending.

## Run the checks

```sh
node --test
node --test --test-reporter=spec tests/verification.test.js
SEPOLIA_RPC_URL=https://sepolia.gateway.tenderly.co node scripts/check-sepolia.mjs --reference
```

The first two commands run offline. The final command needs a Sepolia endpoint that serves historical balances. The checker deletes only its temporary database directory. A positive result applies to this address, hash, block and provider. See [the live observations](sepolia-evidence.json), [PowerShell instructions](README.md#repeat-the-read-only-check) and [separate offline fixtures](RESEARCH.md#offline-fixtures-from-28-december-2026).

## Process-crash recovery

Run `node --test --test-reporter=spec tests/crash.test.js`. The [test](tests/crash.test.js) starts a new Node.js child and a disposable SQLite database in write-ahead logging mode for each case. The real monitor commits block 100, then scans a synthetic 0.05 ETH transfer in block 101. A test-only hook pauses the writer at SQLite's `COMMIT`. A second connection reads the last committed checkpoint. The parent waits for both observations and kills the child with `SIGKILL`, without running shutdown handlers.

| Kill point | Cold block | Cold balance (wei) | Rows on reopen | Full blocks rescanned | Rows after resync / lookup / repeat |
| --- | ---: | ---: | ---: | --- | --- |
| After writing both records, before commit | 100 | 1000000000000000001 | 0 | 101 | 1 / 1 / 1 |
| Immediately after commit | 101 | 1050000000000000001 | 1 | None | 1 / 1 / 1 |

Both databases passed SQLite integrity and foreign key checks. The complete checkpoint matched the independent reader before any RPC call, and the monitor treated the cached state as unverified. After resync, both had the expected block hash, a single transfer in the full table and **1050000000000000001 wei** from the fixture's balance at block 101. The test checks the row again after each lookup. [Saved diagnostics](recovery-evidence.json) cover abrupt process termination on this machine. Power loss and disk failure remain untested. The live Sepolia check above uses an orderly restart.

## Offline benchmark

Run `node scripts/benchmark.mjs` from the repository root on an otherwise idle machine. The script prints JSON after all assertions pass. To save a run separately, redirect stdout to a new file. No server, provider credentials or package installation are needed.

| Measurement | Workload | Observed result |
| --- | --- | ---: |
| Catch-up | 5 runs of 200 six-block pages after 1 warm-up run | 639.94 ms median |
| Existing-hash lookup | 250 sequential calls per run after 50 warm-ups per run | 5.01 ms median, 7.27 ms p95 |

The [recorded run](benchmark-evidence.json) used Windows x64 build 10.0.26300, an Intel Core i5-12450H with 12 logical CPUs, Node.js 24.24.0 and SQLite 3.54.1 in WAL mode. Timings use `performance.now()`. The lookup statistics pool 1,250 measurements, using the middle pair for the median and nearest rank for p95.

1. **Catch-up** starts after reopening a fresh file at block 100. Time consecutive `Monitor.sync` calls through block 1,300, with four transfers per block and every thirteenth transaction ID marked failed. The clock excludes setup, background timer delays and validation.
2. **Lookup** times `Monitor.action({action: 'track', …})` on existing hashes selected by stepping 137 positions through the latest 500 rows, wrapping at the end. It includes fixture RPC validation, SQLite upsert and the returned wallet snapshot. No HTTP, browser or public RPC latency is included.
3. **Correctness** requires ordered coverage of every block and receipt, the expected head, finality and balance at block 1,300, and all 4,800 distinct rows in the correct order across 48 archive pages. The script checks each returned transfer and verifies that lookups preserve the full history and checkpoint.

Results vary with hardware, disk and machine load. The timings describe this fixture workload only.
