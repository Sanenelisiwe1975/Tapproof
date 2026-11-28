// Frontend config. Addresses come from web/deployments.js (run `npm run web:sync` after deploying).
import { DEPLOYMENTS } from "./deployments.js";

export const NETWORKS = {
  43113: {
    name: "Avalanche Fuji",
    rpc: "https://api.avax-test.network/ext/bc/C/rpc",
    explorer: "https://testnet.snowtrace.io",
    currency: { name: "Avalanche", symbol: "AVAX", decimals: 18 },
    ...(DEPLOYMENTS[43113] || {}),
  },
  31337: {
    name: "Localhost",
    rpc: "http://127.0.0.1:8545",
    explorer: null,
    currency: { name: "Ether", symbol: "ETH", decimals: 18 },
    logChunk: 5000,
    ...(DEPLOYMENTS[31337] || {}),
  },
};

// Fuji by default; open the page with ?local to use `npx hardhat node`.
export function pickChainId() {
  const q = new URLSearchParams(location.search);
  if (q.has("local")) return 31337;
  const c = Number(q.get("chain"));
  return NETWORKS[c] ? c : 43113;
}

const V = "(uint256 tabId, uint256 nonce, uint256 total, bytes signature)";

export const ABI = [
  "function nextTabId() view returns (uint256)",
  "function challengePeriod() view returns (uint64)",
  "function tabs(uint256) view returns (address trader, address supplier, uint256 bond, uint256 paid, uint256 lastNonce, uint64 closeAt, bool closed)",
  "function available(uint256 tabId) view returns (uint256)",
  `function checkVoucher(${V} v) view returns (bool valid, uint256 payout, string reason)`,
  "function openTab(address supplier) payable returns (uint256 tabId)",
  "function topUp(uint256 tabId) payable",
  `function redeem(${V} v)`,
  `function proveFraud(${V} a, ${V} b)`,
  "function requestClose(uint256 tabId)",
  "function finalizeClose(uint256 tabId)",
  "event TabOpened(uint256 tabId, address trader, address supplier, uint256 bond)",
  "event VoucherRedeemed(uint256 tabId, uint256 nonce, uint256 total, uint256 payout, uint256 shortfall)",
  "event CloseRequested(uint256 tabId, uint256 closeAt)",
  "event TabClosed(uint256 tabId, uint256 refundedToTrader)",
  "event TraderSlashed(uint256 tabId, address reporter, uint256 slashedToSupplier, uint8 fraudType)",
  "error ZeroAddress()", "error ZeroValue()", "error TabNotFound()", "error TabIsClosed()",
  "error ChallengeWindowOver()", "error ChallengeWindowOpen()", "error AlreadyClosing()", "error NotTrader()",
  "error StaleNonce()", "error TotalBelowPaid()", "error InvalidSignature()", "error TabMismatch()",
  "error NotFraud()", "error TransferFailed()",
];
