# Ethertrail interview walkthrough

**Target runtime · 85 seconds**

Before recording, open the hosted demo, both GitHub Actions summaries, and a terminal at the repository root with Node.js 24. Use a fresh browser profile for the demo and keep the public address and hash ready to paste. Rehearse the lookup once so you know where the transaction details appear.

| Demo input | Value |
| --- | --- |
| Sepolia recipient | `0xC3B5Be6Ca6384beF8A09F9C4B4B87187006e96E6` |
| Transaction hash | `0x0a41027fbb6cbff4f50de18f7a61e3e90e0441f92430e29616b69809ce6e128c` |

## 0:00–0:25 · Look up a real transfer

Choose **Watch address**, paste the recipient and wait for **Live**. Choose **Track transaction**, paste the hash and open the matching row. Point to **0.05 ETH**, **Finalized**, and block **10,049,383**. [Hosted Ethertrail demo](https://vedantpatel-04.github.io/Ethertrail/)

> Ethertrail tracks native ETH on Sepolia using a public address. I can look up a known transaction by hash. This one delivered 0.05 ETH, and its details show that the network finalized block 10,049,383.

## 0:25–0:53 · Compare the on-chain result with SQLite

Show the successful receipt, then switch between the two run summaries. Highlight the identical block hash, the historical balance of **467698177574554114 wei**, the four row counts, and `coldOpenRequests: 0`. [Sepolia Etherscan](https://sepolia.etherscan.io/tx/0x0a41027fbb6cbff4f50de18f7a61e3e90e0441f92430e29616b69809ce6e128c) · [Tenderly run](https://github.com/vedantpatel-04/Ethertrail/actions/runs/52503153095) · [dRPC run](https://github.com/vedantpatel-04/Ethertrail/actions/runs/52503205076)

> Two live checks, one through Tenderly and one through dRPC, verified the same receipt and block hash. The balance at that block matched local SQLite down to the wei. Each check reopened SQLite before making a network request and found one matching transfer. Resync and repeat lookup kept that count at one.

## 0:53–1:25 · Recover from an interrupted write

Run the offline fixture tests and show both passing cases.

```sh
node --test --test-reporter=spec tests/crash.test.js
```

Point to `integrity: "ok"`. Compare `coldBlock` and `coldRows` between the two cases, then show `rowsAfterReplay: 1` in both.

> The local crash tests kill a real monitor process just before and just after SQLite commits. Before commit, it reopens at the previous checkpoint. After commit, the new checkpoint and transfer survive. In both cases the database passes its integrity check, and resync and two hash lookups leave one transfer and the expected balance.

If the hosted RPC stalls during the demo, show the public receipt and continue with the completed runs. The [recorded RPC results](sepolia-evidence.json) are available if a run summary fails to load.
