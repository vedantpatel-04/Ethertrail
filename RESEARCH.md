# Real-time Ethereum wallet research and build plan

## Product question

Can a student close a laptop during a transfer, reopen it later and still see exactly one correct entry, with a balance that matches the same block? A useful demonstration should also survive a failure halfway through a scan and a replacement of a recent block.

## Findings and design choices

| Finding | Consequence for Ethertrail |
| --- | --- |
| [Ethereum test networks](https://ethereum.org/developers/docs/networks/) recommends Sepolia for application development. The [chain registry](https://github.com/ethereum-lists/chains/blob/master/_data/chains/eip155-11155111.json) lists chain ID 11155111. | Check the chain before each public read operation. Refuse an unexpected chain. The local server defaults to [PublicNode](https://ethereum.publicnode.com/?sepolia=). |
| [Ethereum transaction lifecycle](https://ethereum.org/developers/docs/transactions/) separates broadcast, inclusion and finality. | A known transaction hash can be tracked before inclusion. The network determines finality. |
| [Ethereum JSON-RPC](https://ethereum.org/developers/docs/apis/json-rpc/) provides balance queries, full block reads, transaction lookups, result receipts and a finalized block tag. | Read transactions from blocks and verify receipt status. Use the block number for the balance, then verify the block hash again. |
| [Geth event subscriptions](https://geth.ethereum.org/docs/interacting-with-geth/rpc/pubsub) publish current events and disappear on disconnect. A reorganization may produce multiple headers at one height. | Use WebSocket notifications to trigger a scan. Save the block height and hash, backfill gaps, and compare parent hashes before appending. Keep polling available during outages. |
| [Blockscout API guidance](https://docs.blockscout.com/devs/apis) deprecates per-instance endpoints in favor of its keyed universal API. | Avoid requiring an indexer key for the demo. Start with a short scan and offer older pages. An indexed history adapter is a later milestone. |

## Data flow

1. The local browser posts a public address and optional label to `/api/index`. The Node monitor loads each saved checkpoint from SQLite. The portable Worker uses `/api/watch`, and the standalone HTML reads from Tenderly and listens to PublicNode for new blocks. No private key enters these flows.
2. The read-only server checks `eth_chainId`, then gets the latest and finalized Sepolia headers. A first request scans six blocks. Later requests scan up to six missing heights per page. Catch-up schedules the next page after half a second.
3. Each block must match its requested height and link to the previous hash. The scanner selects top-level transactions with positive native ETH value involving the watched address. A self-transfer appears once.
4. Each matched transaction requires a receipt for the same transaction and block. An absent or mismatched receipt cancels the page. A failed receipt produces a Failed row. A successful receipt produces Included until its block is at or below the finalized height.
5. When the scanner reaches the current head it reads the balance at that height and checks the block hash again. Intermediate pages skip historical balance queries. SQLite commits each page's rows and checkpoint in one transaction. The primary key combines wallet address and transaction hash. If a non-finalized block changes, the scanner removes orphaned rows and walks back until the chains link again. It refuses to roll back a finalized checkpoint.
6. A single Sepolia WebSocket wakes the local monitor on new heads. Concurrent scans share identical outstanding RPC calls. Each wallet has a separate queue and retry delay. A stalled socket reconnects after a 45-second watchdog expires. The server checks roughly every eight seconds during a socket outage and keeps running while the dashboard is closed. The browser receives change signals via `/api/events`. In standalone mode, only the selected wallet syncs while the page is active.
7. A known hash uses `eth_getTransactionByHash`. Pending requires a matching transaction with a null block number. A missing result is inconclusive. A provider may never see a private, replaced or dropped transaction.

## From approval to finality

| Decision | Implementation and reference |
| --- | --- |
| Keep wallet access optional | The local app requests a provider on an explicit click using [EIP-6963](https://eips.ethereum.org/EIPS/eip-6963). It supports a single legacy MetaMask provider as a fallback. Provider metadata cannot establish the extension's identity. The standalone HTML and portable Worker omit the signing adapter. |
| Bind the review to a specific account | Check chain ID 11155111 and the selected account before review and again before handoff. [EIP-1193](https://eips.ethereum.org/EIPS/eip-1193) account, network and disconnect events invalidate the session. |
| Preserve exact amounts | Parse the decimal string directly into integer wei. Reject zero or excess precision. Use Node's native Keccak-256 for [EIP-55](https://eips.ethereum.org/EIPS/eip-55) checksum validation and display the full normalized recipient. Check the destination for contract code before review and again at handoff. |
| Show a fee proposal | Read gas estimate, latest base fee and suggested priority fee from the wallet. The proposed maximum price per gas is twice the base fee plus the priority fee. This multiplier is an app choice. Check the pending balance against amount plus the fee cap. See [EIP-1559](https://eips.ethereum.org/EIPS/eip-1559). |
| Let the user approve once | The app consumes a single-use review within 90 seconds and requests [eth_sendTransaction in MetaMask](https://docs.metamask.com/metamask-connect/evm/guides/send-transactions/). MetaMask handles signing. Declining creates no ledger entry. An ambiguous result directs the user to check wallet activity. There is no automatic transaction retry. |
| Recover across propagation delays | Save a returned hash against the original address in SQLite. Show **Waiting for provider** until a matching transfer appears. Use one row per address and hash. Keep the submission reference until finality so that a replaced block can return the hash to tracking. The monitor never deducts an estimated amount from the displayed balance. |

The transaction detail and CSV report execution cost as receipt gas used times effective gas price when both fields are available. A failed receipt still has an execution cost. The wallet estimate, the user's final selection in MetaMask and the included transaction fee can differ. The scanner reads the actual balance at a verified block height.

## Delivery plan

| Stage | State | Acceptance check |
| --- | --- | --- |
| 1. Read-only slice | Implemented | Show a simulated 0.05 ETH transfer, inspect it and export the filtered ledger. No balance change at submission. |
| 2. Recovery | Tested with controlled responses | Interrupt a 16-block catch-up. Resume through the original gap with one row per hash. Replace a recent block and remove its orphan. |
| 3. Live verification | Verified with Tenderly and dRPC on 29 December 2026 | Compare the reference transfer, receipt, block hash and balance at inclusion. Verify a single SQLite row through a cold reopen, resync and repeat lookup. |
| 4. Historical coverage | Implemented locally | Reopen a database after restart, verify both wallets update, roll back a failed write and page through 621 transfers during a concurrent insertion. Earlier history still requires scanning. |
| 5. Faster updates | Implemented and tested offline | Verify the subscription chain ID, handle replaced blocks, detect a stalled stream and reconnect. Median and 95th percentile latency measurements still need live network access. |
| 6. Optional sending | Implemented locally and tested with a mock wallet | Review and approve one transfer. Check rejection, expiry, connection changes, uncertain responses, delayed propagation, a replaced block and finality. Real extension verification remains open. |

## Known limits

The scanner assumes a consistent, honest RPC provider. It does not run Ethereum consensus or independently prove the answers it receives. Very active addresses can exceed request budgets. Long offline periods require many pages. The app does not cover token transfers, internal calls, complete pending-pool discovery, replacement identification, push notifications while closed or simultaneous multi-device sessions.

## Verification record for version 0.3.1

**Live checks on 29 December 2026.** The [public Sepolia transaction](https://sepolia.etherscan.io/tx/0x0a41027fbb6cbff4f50de18f7a61e3e90e0441f92430e29616b69809ce6e128c) shows a successful 0.05 ETH transfer at block 10,049,383 on 15 January 2026 at 13:24:24 UTC. The sender is `0x159cA92b12F67E5676d82C238f4906692618A555` and the recipient is `0xC3B5Be6Ca6384beF8A09F9C4B4B87187006e96E6`. Etherscan lists a fee of 76,567,457,253,000 wei. The explorer showed the same finalized [block hash](https://sepolia.etherscan.io/block/10049383) as both live runs.

See the [live results and replay commands](README.md#live-sepolia-verification) and [machine-readable observations](sepolia-evidence.json). The local environment could not resolve external RPC hostnames. GitHub Actions reached Tenderly and dRPC. The first hosted lookup via PublicNode returned a transaction without a receipt. The deployed HTML now uses Tenderly for reads. Repeating the same hash on GitHub Pages showed a single finalized row.

### Offline fixtures from 28 December 2026

| Offline evidence | Result |
| --- | --- |
| Node.js 24.24.0 baseline and updated suite | 57 passed before changes, 71 passed after changes |
| Local replay using the public transaction fields | Synthetic block headers, finality, account balances and a successful mock receipt. Block 10,049,383, status `0x1`, fixture balance 1,050,000,000,000,000,000 wei. This value is synthetic. |
| Matching rows for the address and hash | 1 before closing, 1 after reopening, 1 after resync and 1 after repeating the lookup. Cold open made 0 RPC requests. |
| One isolated replay on the local machine | 31.51 ms first lookup, 3.05 ms cold open and read, 6.34 ms resync, 3.07 ms repeat lookup. 93.96 ms total including setup and cleanup, with 37 simulated RPC calls. |

The fixture timings and balance above are synthetic. The 29 December suite adds a reference check that rejects pending, reverted and mismatched transfers, bringing the total to 72 passing tests.

The verification command reads the latest balance separately from the transfer-height balance. It scans the original block into an isolated database, compares the complete saved transfer with the hash lookup and reads the same checkpoint with a new monitor. It checks the full SQLite table so the 500-row dashboard limit cannot hide duplicates. It fails on conflicting block hashes, missing historical state and mismatched balances. The ordinary dashboard still reads only the current balance during catch-up.

The offline suite exercises a 151-block catch-up without historical account state, a forced SQLite write failure, a restart and a replaced block. An integration test drives the local HTTP handler through the JSON-RPC adapter into SQLite with a controlled provider. It checks that one tracked transfer reaches finality exactly once after a disconnect and replacement. Run `node --test` in the extracted project to repeat these checks.

The dashboard integration test uses a mock extension, local request handlers, SQLite and simulated browser events. It follows an approved 0.05 ETH transfer from a delayed lookup through finality. It checks one approval, one row and one balance change including execution gas. Other tests cover one-wei precision, invalid mixed-case addresses, incorrect networks, lost connectivity during review, expired estimates, double-clicks and recovery after tracking fails.

### Replay scope

The [live verification procedure](VERIFICATION.md) reopens SQLite in the same Node process. Two additional [process-crash tests](VERIFICATION.md#process-crash-recovery) terminate a child at SQLite's commit boundary, bringing the offline suite to 74 tests. The [benchmark](VERIFICATION.md#offline-benchmark) measures local catch-up and lookup with a deterministic provider. Power loss, live latency percentiles and a new transfer approved in a real extension remain untested.

The [Ethereum JSON-RPC reference](https://ethereum.org/developers/docs/apis/json-rpc/) defines height-specific balance queries and receipt statuses. The [Ethereum transaction guide](https://ethereum.org/developers/docs/transactions/) distinguishes inclusion and finality. [PublicNode](https://ethereum.publicnode.com/?sepolia=) lists the Sepolia HTTP endpoint and archive access options. [MetaMask's guide](https://docs.metamask.com/metamask-connect/evm/guides/send-transactions/) describes sending and tracking a returned hash. All approval tests here used a mock extension. No broadcast occurred.
