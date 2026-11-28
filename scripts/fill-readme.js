// Fills README.md's deployment + transaction sections from
// deployments/fuji.json and transactions.fuji.json (repo root or deployments/).
// Usage: node scripts/fill-readme.js
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const EXPLORER = "https://testnet.snowtrace.io";
const readJson = (...cands) => {
  for (const c of cands) {
    const p = path.join(root, c);
    if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, "utf8"));
  }
  return null;
};
const replaceBlock = (s, tag, body) =>
  s.replace(new RegExp(`(<!-- ${tag}:START -->)[\\s\\S]*?(<!-- ${tag}:END -->)`), `$1\n${body}\n$2`);

let readme = fs.readFileSync(path.join(root, "README.md"), "utf8");

const dep = readJson("deployments/fuji.json");
if (dep) {
  readme = replaceBlock(readme, "DEPLOYMENT", [
    `- **TabProof:** [\`${dep.address}\`](${EXPLORER}/address/${dep.address})`,
    `- **Deploy tx:** [\`${dep.txHash}\`](${EXPLORER}/tx/${dep.txHash})`,
    `- **Challenge period:** ${dep.challengePeriod} s`,
  ].join("\n"));
  console.log("Filled deployment:", dep.address);
} else console.warn("deployments/fuji.json not found; deployment section left as is");

const txs = readJson("transactions.fuji.json", "deployments/transactions.fuji.json");
if (txs) {
  // Accept an array of {label|name|step|action, hash|txHash|tx} or an object {label: hash | {hash}}.
  const entries = Array.isArray(txs)
    ? txs.map((t, i) => [t.label || t.name || t.step || t.action || `tx ${i + 1}`, t.hash || t.txHash || t.tx])
    : Object.entries(txs.transactions || txs).map(([k, v]) => [k, typeof v === "string" ? v : v.hash || v.txHash]);
  const rows = entries
    .filter(([, h]) => typeof h === "string" && /^0x[0-9a-fA-F]{64}$/.test(h))
    .map(([label, h]) => `| ${label} | [\`${h.slice(0, 10)}…${h.slice(-8)}\`](${EXPLORER}/tx/${h}) |`);
  readme = replaceBlock(readme, "TXS", ["| Step | Transaction |", "|---|---|", ...rows].join("\n"));
  console.log(`Filled ${rows.length} transactions`);
} else console.warn("transactions.fuji.json not found; transactions section left as is");

fs.writeFileSync(path.join(root, "README.md"), readme);
