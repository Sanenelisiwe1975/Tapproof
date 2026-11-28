# TabProof

**Team:** [TEAM NAME]
**Track:** 5. TabProof
**Network:** Avalanche Fuji testnet (chain ID 43113)

> Run a tab with a supplier without either side having to trust the other's books.

![TabProof web app](docs/screenshot.png)

## Problem

Small traders buy stock on credit ("on tab") and settle later. Today the tab lives in a notebook or spreadsheet, and **whoever holds it can edit it**. If the supplier inflates the total, the trader has no proof. If the trader says they owe less, the supplier has no proof either. Disputes end in lost money or lost relationships. Settling on-chain after every sale would fix the trust problem, but paying gas on every R50 purchase kills it.

## How it works

1. **Bond.** The trader opens a tab with a supplier and locks an AVAX bond in the `TabProof` contract (`openTab`, `topUp`).
2. **Off-chain vouchers.** At each purchase the trader signs an EIP-712 voucher `Voucher(tabId, nonce, total)`. Here `total` is the *running* amount owed so far and `nonce` goes up by one each time. Signing is free and instant, with no transaction.
3. **Redeem the latest.** At any time the supplier (or anyone) submits the newest voucher (`redeem`). The contract checks the trader's signature and pays the supplier `total − paid` from the bond. Skipping vouchers is fine: voucher #3 pays everything owed since the last redemption. If the bond runs short, the payout is capped and the event reports the shortfall.
4. **Fraud proof.** Every voucher carries the trader's signature, so contradicting yourself is provable. Two vouchers with the same nonce but different totals (*equivocation*), or a higher nonce with a lower total (*rollback*), can be submitted by anyone (`proveFraud`). The whole remaining bond goes to the supplier automatically.
5. **Challenge window.** To get the bond back, the trader calls `requestClose`. This starts a challenge window (300 s for the demo). During it the supplier can still redeem or prove fraud. When the window ends, `finalizeClose` refunds `bond − paid` to the trader.

## Access control

| Action | Who |
|---|---|
| Start closing a tab (`requestClose`) | Only the **trader** |
| Release the trader early (`finalizeClose` before the window ends) | Only the **supplier** |
| Finalize after the window | Anyone |
| Redeem a voucher / submit a fraud proof | Anyone, but **every payout is gated by the trader's signature** |

The trader can never take the bond out before the challenge window ends. The supplier can never take more than the trader actually signed for, unless the trader cheats.

Signature security: vouchers are bound to the tab ID, the chain ID and the contract address through the EIP-712 domain. They use OpenZeppelin `ECDSA.tryRecover`, which rejects malleated signatures. That means a voucher can't be replayed, moved to another tab or deployment, tampered with, or forged to frame the trader.

## Why blockchain

Both sides need a **neutral escrow they both trust that enforces the penalty automatically**. A spreadsheet held by either side can be edited by whoever holds it. A bank or lawyer is slow and costly for small credit. The contract holds the bond, checks the signatures, and slashes a cheating trader with no court and no middleman. Signing vouchers off-chain keeps day-to-day use free, so the chain is touched only to open, settle, close, or punish.

## How to run

```bash
npm install
npm test                       # Hardhat test suite (22 tests)
cp .env.example .env           # then set PRIVATE_KEY to a funded Fuji key
npm run check                  # confirms Fuji (chain 43113) and the deployer balance
npm run deploy                 # deploys, writes deployments/fuji.json + deployed.fuji.json, verifies on Snowtrace
npm run interact               # demo: open tab, 3 free vouchers, redeem #3, prove fraud, 2nd tab, request close
                               # (set SUPPLIER_ADDRESS in .env; tx hashes go to transactions.fuji.json)
```

**Web app:** run `npm run web:sync` (writes the deployed address into `web/deployments.js`), then `npm run web` and open the URL it prints. MetaMask switches to Fuji automatically. Use two browser profiles, one for the trader and one for the supplier. The `web/` folder is also published to GitHub Pages by `.github/workflows/pages.yml` on every push to `main`.

The contract ABI is written to `deployments/TabProof.abi.json` on deploy.

## Deployment (Fuji)

<!-- DEPLOYMENT:START -->
- **TabProof:** [`0xEB44611433143C4b4b7f43Ba490A82df5b2a5Bf3`](https://testnet.snowtrace.io/address/0xEB44611433143C4b4b7f43Ba490A82df5b2a5Bf3)
- **Deploy tx:** [`0x8bf604ef1a24dc794d607654d60132a402ccc4eb21375bd848ab582a5c1acc66`](https://testnet.snowtrace.io/tx/0x8bf604ef1a24dc794d607654d60132a402ccc4eb21375bd848ab582a5c1acc66)
- **Challenge period:** 300 s
<!-- DEPLOYMENT:END -->

### Demo transactions

<!-- TXS:START -->
[TX HASHES FROM transactions.fuji.json]
<!-- TXS:END -->

## Contract interface

```solidity
constructor(uint64 challengePeriod)
openTab(address supplier) payable returns (uint256 tabId)
topUp(uint256 tabId) payable
redeem(Voucher v)
proveFraud(Voucher a, Voucher b)
requestClose(uint256 tabId)
finalizeClose(uint256 tabId)
available(uint256 tabId) view returns (uint256)
checkVoucher(Voucher v) view returns (bool valid, uint256 payout, string reason)
voucherDigest(uint256 tabId, uint256 nonce, uint256 total) view returns (bytes32)
```

Events: `TabOpened`, `VoucherRedeemed`, `CloseRequested`, `TabClosed`, `TraderSlashed` (fraudType 1 = equivocation, 2 = rollback).
