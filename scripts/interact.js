// TabProof demo: one trader wallet (PRIVATE_KEY) walks through the whole lifecycle.
//   npm run interact          -> Fuji
//   npm run interact:local    -> localhost (after `npx hardhat node` + `npm run deploy:local`)
//
// Each on-chain step logs "Success." + an explorer link and is saved to transactions.<network>.json.
const fs = require("fs");
const path = require("path");
const hre = require("hardhat");
const { signVoucher, encodeVoucher, decodeVoucher } = require("./voucher");

const { ethers, network } = hre;
const fmt = (wei) => `${ethers.formatEther(wei)} AVAX`;
const E = (n) => ethers.parseEther(n);

// Fixed demo supplier (no key needed; it only receives). Override with SUPPLIER_ADDRESS in .env.
const DEFAULT_SUPPLIER = "0x5155f1131147DE3eA6bfc2Ca3EBC84f98ecDa915";

const EXPLORER = network.name === "fuji" ? "https://testnet.snowtrace.io" : null;
const txLink = (hash) => (EXPLORER ? `${EXPLORER}/tx/${hash}` : `(local tx ${hash})`);

function loadAddress() {
  const root = path.join(__dirname, "..");
  const candidates = [
    path.join(root, "deployments", `${network.name}.json`), // written by scripts/deploy.js
    path.join(root, `deployed.${network.name}.json`),
  ];
  for (const f of candidates) {
    if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, "utf8")).address;
  }
  if (process.env.TABPROOF_ADDRESS) return process.env.TABPROOF_ADDRESS;
  throw new Error(`No deployment found for "${network.name}". Run the deploy script first (looked in: ${candidates.join(", ")}).`);
}

const txFile = path.join(__dirname, "..", `transactions.${network.name}.json`);
const txLog = [];

async function send(step, description, txPromise) {
  console.log(`\n[${step}] ${description}`);
  const tx = await txPromise;
  const receipt = await tx.wait();
  if (receipt.status !== 1) throw new Error(`Transaction failed: ${tx.hash}`);
  console.log("Success.");
  console.log(`  ${txLink(tx.hash)}`);
  // Flat array of { label, hash } so scripts/fill-readme.js can build the README table.
  txLog.push({ step, label: description, hash: tx.hash, block: receipt.blockNumber, contract: address, explorer: EXPLORER ? `${EXPLORER}/tx/${tx.hash}` : null });
  fs.writeFileSync(txFile, JSON.stringify(txLog, null, 2) + "\n");
  return receipt;
}

function findEvent(contract, receipt, name) {
  for (const log of receipt.logs) {
    try {
      const parsed = contract.interface.parseLog(log);
      if (parsed && parsed.name === name) return parsed.args;
    } catch (_) { /* log from another contract */ }
  }
  throw new Error(`Event ${name} not found in tx ${receipt.hash}`);
}

let address;

async function main() {
  const [trader] = await ethers.getSigners();
  if (!trader) throw new Error("No wallet: set PRIVATE_KEY in .env");

  address = loadAddress();
  const tp = await ethers.getContractAt("TabProof", address, trader);
  const { chainId } = await ethers.provider.getNetwork();

  const supplier = ethers.getAddress(process.env.SUPPLIER_ADDRESS || DEFAULT_SUPPLIER);
  if (supplier === trader.address) throw new Error("SUPPLIER_ADDRESS must differ from the trader wallet");

  console.log("=== TabProof demo ===");
  console.log(`Network   ${network.name} (chainId ${chainId})`);
  console.log(`Contract  ${address}${EXPLORER ? `  ${EXPLORER}/address/${address}` : ""}`);
  console.log(`Trader    ${trader.address}  balance ${fmt(await ethers.provider.getBalance(trader.address))}`);
  console.log(`Supplier  ${supplier}${process.env.SUPPLIER_ADDRESS ? "" : "  (fixed demo address; set SUPPLIER_ADDRESS to change)"}`);

  const supplierBefore = await ethers.provider.getBalance(supplier);
  console.log(`Supplier balance before: ${fmt(supplierBefore)}`);

  // a) Open a tab with a 0.05 AVAX bond
  const BOND = E("0.05");
  let r = await send(1, `openTab(supplier) with bond ${fmt(BOND)}`, tp.openTab(supplier, { value: BOND }));
  const tabId = findEvent(tp, r, "TabOpened").tabId;
  console.log(`  TabOpened: tabId=${tabId}, bond=${fmt(BOND)}`);

  // b) Three sales paid with off-chain signed vouchers (running totals). No transactions.
  const sales = [["1", "0.005"], ["2", "0.012"], ["3", "0.02"]];
  const vouchers = [];
  console.log("\n[off-chain] Trader signs vouchers (running total owed):");
  for (const [nonce, total] of sales) {
    const v = await signVoucher(trader, chainId, address, tabId, nonce, E(total));
    vouchers.push(v);
    console.log(`  #${nonce}  total ${total} AVAX  sig ${v.signature.slice(0, 18)}...`);
  }
  console.log("  3 payments, 0 gas");

  // What the supplier actually receives over WhatsApp / QR:
  const wire = encodeVoucher(vouchers[2]);
  console.log(`  Voucher #3 as sent to the supplier: ${wire}`);
  const v3 = decodeVoucher(wire);

  // c) Supplier checks and redeems only the latest voucher
  const [valid, payout, reason] = await tp.checkVoucher(v3);
  console.log(`\n[check] checkVoucher(#3): valid=${valid}, payout=${fmt(payout)}${reason ? `, reason="${reason}"` : ""}`);
  r = await send(2, "redeem(voucher #3) (supplier cashes the latest voucher)", tp.redeem(v3));
  const red = findEvent(tp, r, "VoucherRedeemed");
  console.log(`  VoucherRedeemed: nonce=${red.nonce}, total=${fmt(red.total)}, paid to supplier=${fmt(red.payout)}, shortfall=${fmt(red.shortfall)}`);
  console.log(`  Bond still locked: ${fmt(await tp.available(tabId))}`);

  // d) The trader cheats: two different vouchers with the same number #4
  console.log("\n[off-chain] CHEAT: trader signs two different vouchers numbered #4");
  const a = await signVoucher(trader, chainId, address, tabId, 4, E("0.03"));
  const b = await signVoucher(trader, chainId, address, tabId, 4, E("0.01"));
  console.log("  #4  total 0.03 AVAX  (shown to the supplier)");
  console.log("  #4  total 0.01 AVAX  (the trader's 'real' version)");
  r = await send(3, "proveFraud(#4a, #4b) (anyone can submit the two signatures)", tp.proveFraud(a, b));
  const sl = findEvent(tp, r, "TraderSlashed");
  const kind = Number(sl.fraudType) === 1 ? "equivocation" : "rollback";
  console.log(`  TraderSlashed: tabId=${sl.tabId}, reporter=${sl.reporter}, fraudType=${sl.fraudType} (${kind})`);
  console.log(`  Supplier received the remaining bond: ${fmt(sl.slashedToSupplier)}`);

  // e) Second tab: honest close, protected by the challenge window
  const BOND2 = E("0.01");
  r = await send(4, `openTab(supplier) with bond ${fmt(BOND2)} (second tab)`, tp.openTab(supplier, { value: BOND2 }));
  const tab2 = findEvent(tp, r, "TabOpened").tabId;
  console.log(`  TabOpened: tabId=${tab2}`);
  r = await send(5, `requestClose(${tab2}) (only the trader can start closing)`, tp.requestClose(tab2));
  const closeAt = findEvent(tp, r, "CloseRequested").closeAt;
  console.log(`  Challenge window ends at ${new Date(Number(closeAt) * 1000).toISOString()}`);
  try {
    await tp.finalizeClose.staticCall(tab2);
    console.log("  Unexpected: refund was not blocked");
  } catch (e) {
    let name = e.revert?.name;
    const data = e.data || e.error?.data;
    if (!name && data) { try { name = tp.interface.parseError(data)?.name; } catch (_) {} }
    if (!name) name = (e.shortMessage || e.message).match(/custom error '(\w+)/)?.[1] || e.shortMessage || e.message;
    console.log(`  Refund blocked until the window ends (finalizeClose reverts: ${name}).`);
    console.log("  The supplier can still redeem any voucher until then, or release the bond early.");
  }

  const supplierAfter = await ethers.provider.getBalance(supplier);
  console.log("\n=== Summary ===");
  console.log(`Supplier balance before: ${fmt(supplierBefore)}`);
  console.log(`Supplier balance after:  ${fmt(supplierAfter)}  (+${fmt(supplierAfter - supplierBefore)})`);
  console.log(`Transactions saved to ${path.relative(process.cwd(), txFile)}`);
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
