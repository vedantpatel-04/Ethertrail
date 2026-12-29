# Ethertrail 0.3.1

Ethertrail tracks native ETH transfers on Ethereum Sepolia. The **public demo is watch-only**. It reads public addresses in the browser and offers an offline simulation. The **local Node.js monitor** stores transfers and block checkpoints in SQLite and catches up after a restart. Only the local app offers optional MetaMask approval.

[Open the demo](https://vedantpatel-04.github.io/Ethertrail/) · [85-second walkthrough](WALKTHROUGH.md) · [Sepolia evidence](#live-sepolia-verification) · [Recovery and performance](#local-recovery-and-performance) · [CI](https://github.com/vedantpatel-04/Ethertrail/actions/workflows/verify.yml)

## Try it in a minute

1. **Practice offline.** Choose **Simulate transfer**, **Review transfer**, then **Run simulation**. Watch the 0.05 ETH payment move from Pending to Included to Finalized. The balance drops once, from 2.4862 to 2.4362 ETH, at inclusion. The simulation uses five-second blocks and zero gas.
2. **Check a real transfer.** Choose **Watch address** and paste `0xC3B5Be6Ca6384beF8A09F9C4B4B87187006e96E6`. Wait for **Live**, then use **Track transaction** with the hash below. The initial scan only covers recent blocks.

   ```text
   0x0a41027fbb6cbff4f50de18f7a61e3e90e0441f92430e29616b69809ce6e128c
   ```

3. **Check for duplicates.** Repeat the lookup. The activity list should show one finalized 0.05 ETH payment from this hash. The dashboard shows the latest balance. The command below checks the balance at the original block.

## Run the local monitor

Run these commands inside the extracted `ethertrail` directory on Windows or Linux. No npm installation is needed. The full suite was tested with Node.js 24.24.0. Use a Node build with SQLite and Keccak-256. The first check should print `true`. If Keccak is unavailable, you can still watch addresses and practice, but the local app blocks sending.

```sh
node -p "require('node:crypto').getHashes().includes('keccak-256')"
node --test
node scripts/dev.mjs
```

Open [the local dashboard](http://127.0.0.1:4178/). SQLite keeps the watchlist and transaction history when the browser closes. The monitor catches up after the server restarts.

Select **Watch address** and enter a public Ethereum address and an optional name. Use **Watchlist** to switch, rename or remove wallets. Use **Track transaction** for a known pending hash. Click a row to see the timeline, confirmations and exact value. The bell shows up to 25 changes for the selected wallet in this session.

## Local recovery and performance

Run both checks from the repository root with Node.js 24. Each uses a deterministic, offline RPC fixture and disposable SQLite files. Your watchlist stays untouched.

```sh
node --test --test-reporter=spec tests/crash.test.js
node scripts/benchmark.mjs
```

**Process-crash recovery.** The tests kill a child monitor immediately before and after SQLite commits. The first case reopened at block 100 with no new transfer. The second reopened at block 101 with one. Both read the last committed checkpoint before making any RPC calls. After resync and two repeat lookups, each had one transfer and the fixture balance for block 101. [Crash observations](recovery-evidence.json) · [Test procedure](VERIFICATION.md#process-crash-recovery)

**Offline benchmark.** The local monitor caught up 1,200 blocks containing 4,800 transfers in **639.94 ms** median across five runs. Across 1,250 timed lookups of existing hashes, the median was **5.01 ms** and p95 was **7.27 ms**. These measurements exclude network latency and background scheduling delays. [Machine and workload](VERIFICATION.md#offline-benchmark) · [Per-run results](benchmark-evidence.json)

## Send test ETH with MetaMask

1. Open the local dashboard in a top-level browser tab with the MetaMask extension. Choose **Connect wallet** and then **Connect MetaMask**. If prompted, select **Switch to Sepolia** and approve the network change. The selected public address joins the local watchlist.
2. Wait for the dashboard to show **Live**. Select **Send test ETH**, paste the full recipient address and enter the amount. Use only Sepolia test ETH and a recipient you have independently verified. This flow rejects self-transfers, the zero address and recipients with contract code.
3. Select **Review transfer**. Verify the network, both addresses, exact amount, estimated fee and proposed maximum total. A review expires after 90 seconds. Choose **Edit** to make changes.
4. Select **Open MetaMask** to request approval once. Verify all details and final fees in the extension. Declining leaves the ledger unchanged. Closing the dashboard cannot cancel a request already handed to MetaMask.
5. Keep the result open to follow the hash. **Waiting for provider** means the monitor has saved the hash but has yet to see the transfer. **Pending** requires a matching unmined transaction. A successful receipt gives **Included**. The network determines **Finalized**. A reverted receipt gives **Failed**. The gas fee may still apply. Use **View details** to inspect the receipt information.

If a request times out or the hash cannot be saved, check MetaMask activity first. Copy the hash and use **Track transaction** once it is visible to the Sepolia provider. Never assume that a missing hash means the transaction failed. Stopping tracking does not cancel a payment.

Select the connected address in the top bar to disconnect. A refresh also ends the app session. The local watchlist and the wallet extension's own permissions are separate. A change of network or active MetaMask account requires a fresh connection.

## Compare versions

| Capability | Local Node server | Standalone HTML |
| --- | --- | --- |
| Offline practice | Editable recipient and amount | Editable recipient and amount |
| Wallet approvals | Optional MetaMask on Sepolia | Unavailable |
| Saved addresses | Up to eight in SQLite | Up to eight in the current browser |
| Updates | All saved wallets while the process runs, even with the tab closed | Active wallet while the page is open and visible |
| History | All scanned transfers in SQLite with 100 mined entries per archive page | Up to 500 recent transfers per wallet |
| Provider | Server-side HTTP and optional WebSocket | Tenderly for HTTP reads and PublicNode for block notifications |

**Scan earlier blocks** extends the initial six-block history by six blocks per click. **Browse archive** in the local server shows the mined transfers found so far, including entries beyond the dashboard limit. The explorer link under **How tracking works** opens the address on Sepolia Etherscan. Neither build has a full historical address index before its starting block.

To generate a single HTML file, run `node scripts/standalone.mjs` and open `outputs/Ethertrail.html`. GitHub Pages serves the same HTML build. Each push to `main` runs the tests and build checks before publishing only this file as `index.html`. If the browser blocks cross-origin requests from a local file, use the Node server.

## Live Sepolia verification

On 29 December 2026, two GitHub Actions runs independently read [this 0.05 ETH transfer](https://sepolia.etherscan.io/tx/0x0a41027fbb6cbff4f50de18f7a61e3e90e0441f92430e29616b69809ce6e128c). Both matched the successful receipt and the canonical hash on [Sepolia Etherscan](https://sepolia.etherscan.io/block/10049383). Each run used a fresh SQLite file.

| Check | Live result in both runs |
| --- | --- |
| Transfer block and receipt | 10,049,383 · `0x1` (success) · Finalized |
| Canonical block hash | `0xcfaca71f1c3fd86ccf6875b503b6032cd835795b7d19b3b887f9b35a8d957418` |
| Recipient balance from RPC at that block | `467698177574554114` wei |
| Recipient balance from SQLite at that block | `467698177574554114` wei |
| Rows before shutdown / after reopen / after resync / after repeat lookup | 1 / 1 / 1 / 1 |
| Network calls before reading the reopened database | 0 |

| Live run | Lookup | Reopen | Resync | Repeat lookup | Total |
| --- | ---: | ---: | ---: | ---: | ---: |
| [Tenderly](https://github.com/vedantpatel-04/Ethertrail/actions/runs/52503153095) | 401.53 ms | 0.44 ms | 73.74 ms | 62.36 ms | 1,013.05 ms |
| [dRPC](https://github.com/vedantpatel-04/Ethertrail/actions/runs/52503205076) | 497.79 ms | 0.56 ms | 345.36 ms | 156.42 ms | 1,698.38 ms |

These times measure a historical read and monitor restart. They cannot tell us how long the original payment took to settle. The checker stops the monitor, closes SQLite and starts a new monitor on the same file within one Node process. [Saved observations](sepolia-evidence.json) include the UTC times and run links. The [offline restart tests](tests/verification.test.js) use synthetic balances.

### Repeat the read-only check

On PowerShell, run

```powershell
$env:SEPOLIA_RPC_URL = 'https://sepolia.gateway.tenderly.co'
node scripts/check-sepolia.mjs --reference
```

On Linux or macOS, run

```sh
SEPOLIA_RPC_URL=https://sepolia.gateway.tenderly.co node scripts/check-sepolia.mjs --reference
```

Alternatively, open [Verify Ethertrail](https://github.com/vedantpatel-04/Ethertrail/actions/workflows/verify.yml), choose **Run workflow** on `main` and select a provider. A repository secret named `SEPOLIA_RPC_URL` takes priority. A successful run saves `sepolia.json` in the **sepolia-restart** artifact. No signing, broadcasting or existing watchlist is involved.

Compare `transaction.balanceWeiAtBlock` with `restart.balanceWei`. The top-level `balanceWei` belongs to the latest scanned block. The reference check fails if the receipt is missing, the transfer differs, the block changes, the balances disagree or the row count differs from one at any stage. For other public transfers use `node scripts/check-sepolia.mjs ADDRESS HASH`. A pending transfer cannot supply restart evidence. See the [verification brief](VERIFICATION.md).

The local server uses PublicNode by default. Set `SEPOLIA_RPC_URL` before startup for a different provider. Keep private endpoints and credentials outside the project.

With the default provider, Ethereum head notifications wake the scanner. Setting a custom HTTP provider disables the default socket. To use that provider's socket, also set `SEPOLIA_WS_URL` to its secure WebSocket endpoint. The scanner falls back to HTTP polling and retries failures automatically. Press Ctrl+C to stop the server. Starting it again resumes from the stored checkpoint.

## Project map

| File | Responsibility |
| --- | --- |
| server/chain.js | Sepolia JSON-RPC client, block traversal, receipts and known-hash lookup |
| server/archive.js | SQLite transactions, address checkpoints and archive pagination |
| server/monitor.js | Background scheduling, per-wallet queue and local index commands |
| server/local.js and scripts/dev.mjs | Local dashboard, HTTP routes and browser event stream |
| server/recipient.js | Local EIP-55 recipient checksum check |
| server/index.js | Portable HTTP API and static file routes |
| web/ledger.js | Replay, rollback, exact amounts, classification and demo state |
| web/heads.js and web/wallets.js | Sepolia subscription, browser watchlist and alert classification |
| web/app.js | UI, synchronization, search and CSV export |
| web/payments.js and web/checkout.js | Decimal amounts, simulation, review and result dialogs |
| web/signer.js | Local-only wallet discovery, session checks, fee proposal and approval request |
| tests/ | Offline controller, provider, archive, subscription and recovery tests |
| scripts/build.mjs | Builds the server module and embeds the browser assets |
| RESEARCH.md | Design rationale, scope, sources and next milestones |

Run `node scripts/build.mjs` then `node scripts/validate-artifact.mjs` to validate the portable Worker ES module. It uses the browser watchlist. The full background monitor requires `node scripts/dev.mjs`. No package installation, wallet extension, faucet or private key is needed to run the demo.

## Scope and privacy

The local server binds to 127.0.0.1 and is intended for a single user. All browsers with access to that local process share the same watchlist. The unencrypted database lives under `.local/sepolia.sqlite`. Keep the entire `.local` directory private. Removing a wallet deletes its active records and stops tracking it. The standalone watchlist lives separately in browser storage. Queries expose the watched address and requested hashes to the chosen provider. Hiding amounts affects the dashboard and disables CSV export.

The activity view and filtered CSV cover the latest 500 transactions, including up to three pending hashes per wallet. Values are stored in wei as decimal strings. Displayed amounts are truncated to six decimal places, with exact values in the details. During multi-page catch-up, the balance stays blank until the scan reaches the head. Transfers alone cannot explain every balance change because gas, contract-internal activity and other state changes also affect it.

This is a testnet prototype. Public endpoints can lag, throttle or reject requests. The local monitor trusts its configured RPC provider. The extension uses its own provider for estimates and submissions. Their views can differ. Watch addresses are checked for format. The local transfer flow also verifies mixed-case recipient checksums. These checks cannot verify ownership. Mainnet, token transfers and contract interactions are outside the send flow.

Transaction details and CSV include the sender's execution gas fee when the receipt supplies both gas used and effective gas price. A missing fee is left blank. Existing archived rows may lack this field. All 74 automated tests run offline. Send tests use a mock extension. Live verification used only public, read-only queries.
