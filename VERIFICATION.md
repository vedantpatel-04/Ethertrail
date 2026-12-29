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
