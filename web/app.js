import { ethers } from "https://cdn.jsdelivr.net/npm/ethers@6.13.4/dist/ethers.min.js";
import { NETWORKS, pickChainId, ABI } from "./config.js";
import { VOUCHER_TYPES, domain, signVoucher, encodeVoucher, decodeVoucher } from "./voucher.mjs";

// ------------------------------------------------------------------ setup
const chainId = pickChainId();
const NET = NETWORKS[chainId];
const ADDRESS = NET.address || "";
const iface = new ethers.Interface(ABI);
const read = new ethers.JsonRpcProvider(NET.rpc, chainId, { staticNetwork: true });
const ro = ADDRESS ? new ethers.Contract(ADDRESS, ABI, read) : null;

let signer = null, me = null, rw = null;
let tabs = new Map();           // tabId(string) -> tab struct
let events = [];                // parsed contract events
let scannedTo = null;           // last block scanned for logs
let selectedTab = null;         // tab shown in the activity feed
let lastChecked = null;         // voucher currently in the supplier check box

const $ = (s) => document.querySelector(s);
const short = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "");
const fmt = (w) => `${ethers.formatEther(w)} AVAX`;
const txUrl = (h) => (NET.explorer ? `${NET.explorer}/tx/${h}` : null);
const addrUrl = (a) => (NET.explorer ? `${NET.explorer}/address/${a}` : null);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const link = (h, text = "view tx ↗") => (txUrl(h) ? `<a href="${txUrl(h)}" target="_blank" rel="noopener">${text}</a>` : `<span class="mono">${short(h)}</span>`);

// localStorage, never trusted to exist
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode etc. */ } },
};

// ------------------------------------------------------------------ UI helpers
function toast(msg, kind = "", ms = 5000) {
  const el = document.createElement("div");
  el.className = `toast ${kind}`;
  el.innerHTML = msg;
  $("#toasts").appendChild(el);
  setTimeout(() => el.remove(), ms);
}

const PLAIN = {
  ZeroAddress: "Enter a valid supplier address.",
  ZeroValue: "The amount must be more than 0.",
  TabNotFound: "That tab doesn't exist.",
  TabIsClosed: "This tab is already closed.",
  TabNotActive: "This tab is not active.",
  ChallengeWindowOver: "The challenge window has ended, so vouchers can no longer be redeemed on this tab.",
  ChallengeWindowOpen: "The bond is locked until the challenge window ends (or the supplier releases it early).",
  AlreadyClosing: "Closing was already requested for this tab.",
  NotTrader: "Only the trader who opened this tab can do that.",
  StaleNonce: "This voucher (or a newer one) has already been redeemed.",
  TotalBelowPaid: "This voucher's total is lower than what has already been paid.",
  TotalWentDown: "This voucher's total is lower than what has already been paid.",
  InvalidSignature: "The signature doesn't belong to this tab's trader.",
  BadSignature: "The signature doesn't belong to this tab's trader.",
  TabMismatch: "Those two vouchers are for different tabs.",
  NotFraud: "Those two vouchers don't contradict each other, so there's no fraud to prove.",
  TransferFailed: "The payment transfer failed.",
};

function friendly(e) {
  if (e?.code === "ACTION_REJECTED" || e?.code === 4001 || e?.info?.error?.code === 4001) return "You cancelled in your wallet.";
  if (e?.code === "INSUFFICIENT_FUNDS" || /insufficient funds/i.test(e?.message || "")) {
    return `Not enough test AVAX for this. Get some free at <a href="https://faucet.avax.network" target="_blank" rel="noopener">faucet.avax.network</a>.`;
  }
  let name = e?.revert?.name;
  const datas = [e?.data, e?.info?.error?.data, e?.info?.error?.data?.data, e?.error?.data, e?.error?.data?.data];
  for (const d of datas) {
    if (name) break;
    if (typeof d === "string" && d.startsWith("0x")) { try { name = iface.parseError(d)?.name; } catch { /* not ours */ } }
  }
  if (!name) name = (e?.message || "").match(/custom error '(\w+)/)?.[1] || (e?.message || "").match(/(\w+)\(\)/)?.[1];
  if (name && PLAIN[name]) return PLAIN[name];
  return esc(e?.shortMessage || e?.reason || e?.message || String(e));
}

function statusOf(id, t) {
  const slashed = events.some((ev) => ev.name === "TraderSlashed" && ev.tabId === id);
  if (t.closed) return slashed ? { cls: "slashed", text: "slashed" } : { cls: "closed", text: "closed" };
  if (t.closeAt > 0n) {
    return { cls: "closing", text: `closing`, closeAt: Number(t.closeAt) };
  }
  return { cls: "open", text: "open" };
}

function countdownText(closeAt) {
  const left = closeAt - Math.floor(Date.now() / 1000);
  if (left <= 0) return "window over: refund available";
  const m = Math.floor(left / 60), s = left % 60;
  return `closing · ${m}:${String(s).padStart(2, "0")} left`;
}

// ------------------------------------------------------------------ chain data
async function loadTabs() {
  if (!ro) return;
  const n = Number(await ro.nextTabId());
  const ids = Array.from({ length: Math.max(0, n - 1) }, (_, i) => i + 1);
  const rows = await Promise.all(ids.map((i) => ro.tabs(i)));
  tabs = new Map(ids.map((i, k) => [String(i), rows[k]]));
}

async function loadEvents() {
  if (!ro) return;
  const latest = await read.getBlockNumber();
  if (scannedTo === null) {
    scannedTo = NET.deployBlock ? NET.deployBlock - 1 : Math.max(0, latest - 3000);
  }
  // Fuji's public RPC allows at most 100 blocks per eth_getLogs, so scan in parallel batches.
  const STEP = NET.logChunk || 100, PARALLEL = 8;
  const ranges = [];
  for (let from = scannedTo + 1; from <= latest; from += STEP) ranges.push([from, Math.min(latest, from + STEP - 1)]);
  for (let i = 0; i < ranges.length; i += PARALLEL) {
    const batch = ranges.slice(i, i + PARALLEL);
    const results = await Promise.all(batch.map(([f, t]) => read.getLogs({ address: ADDRESS, fromBlock: f, toBlock: t })));
    for (const log of results.flat()) {
      try {
        const p = iface.parseLog(log);
        if (!p) continue;
        events.push({ name: p.name, args: p.args, tabId: String(p.args.tabId), hash: log.transactionHash, block: log.blockNumber, idx: log.index });
      } catch { /* ignore */ }
    }
    scannedTo = batch[batch.length - 1][1];
  }
}

let loading = null;
async function refresh() {
  if (!ro) return;
  if (loading) { await loading; } // never run two scans at once (would duplicate events)
  loading = Promise.all([loadTabs(), loadEvents()]).catch((e) => {
    console.error(e);
    toast(`Couldn't load chain data: ${friendly(e)}`, "err");
  });
  await loading;
  loading = null;
  if (me) $("#acct").textContent = `${short(me)} · ${fmt(await read.getBalance(me).catch(() => 0n))}`;
  renderTraderTabs();
  renderSupplierTabs();
  renderPaySelect();
  renderReceived();
  detectFraud();
  renderFeed();
}

// ------------------------------------------------------------------ wallet
async function ensureChain() {
  const hex = "0x" + chainId.toString(16);
  const cur = await window.ethereum.request({ method: "eth_chainId" });
  if (parseInt(cur, 16) === chainId) return;
  try {
    await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hex }] });
  } catch (e) {
    const code = e?.code ?? e?.data?.originalError?.code;
    if (code !== 4902 && !/unrecognized|not been added/i.test(e?.message || "")) throw e;
    await window.ethereum.request({
      method: "wallet_addEthereumChain",
      params: [{
        chainId: hex,
        chainName: chainId === 43113 ? "Avalanche Fuji C-Chain" : NET.name,
        nativeCurrency: chainId === 43113 ? { name: "Avalanche", symbol: "AVAX", decimals: 18 } : NET.currency,
        rpcUrls: [NET.rpc],
        blockExplorerUrls: NET.explorer ? [NET.explorer] : null,
      }],
    });
  }
}

async function connect() {
  if (!window.ethereum) {
    toast(`No wallet found. Install <a href="https://metamask.io" target="_blank" rel="noopener">MetaMask</a> to continue.`, "err", 8000);
    return;
  }
  try {
    await window.ethereum.request({ method: "eth_requestAccounts" });
    await ensureChain();
    const bp = new ethers.BrowserProvider(window.ethereum);
    signer = await bp.getSigner();
    me = await signer.getAddress();
    rw = ADDRESS ? new ethers.Contract(ADDRESS, ABI, signer) : null;
    $("#connectBtn").classList.add("hidden");
    $("#acct").classList.remove("hidden");
    $("#netBadge").className = "badge good";
    await refresh();
  } catch (e) {
    toast(friendly(e), "err");
  }
}

// Sends a contract transaction with friendly progress + error messages.
async function sendTx(label, fn) {
  if (!rw) { toast("Connect your wallet first.", "err"); return null; }
  try {
    await ensureChain();
    toast(`${label}: confirm in your wallet…`);
    const tx = await fn(rw);
    toast(`${label}: sent, waiting for confirmation… ${link(tx.hash)}`, "", 8000);
    const receipt = await tx.wait();
    toast(`${label}: done ✓ ${link(tx.hash)}`, "ok", 10000);
    await refresh();
    return receipt;
  } catch (e) {
    console.error(e);
    toast(friendly(e), "err", 9000);
    return null;
  }
}

function eventFrom(receipt, name) {
  for (const log of receipt.logs) {
    try { const p = iface.parseLog(log); if (p?.name === name) return p.args; } catch { /* other contract */ }
  }
  return null;
}

// ------------------------------------------------------------------ trader
const traderKey = (id) => `tabproof:trader:${chainId}:${ADDRESS}:${me}:${id}`;
const traderState = (id) => store.get(traderKey(id), { nonce: "0", total: "0", history: [] });

function tabCard(id, t, role) {
  const st = statusOf(id, t);
  const avail = t.closed ? 0n : t.bond - t.paid;
  const other = role === "trader" ? `Supplier ${short(t.supplier)}` : `Trader ${short(t.trader)}`;
  const otherAddr = role === "trader" ? t.supplier : t.trader;
  const now = Math.floor(Date.now() / 1000);
  const windowOver = t.closeAt > 0n && now >= Number(t.closeAt);
  let actions = `<button class="btn small" data-act="feed" data-id="${id}">Activity</button>`;
  if (role === "trader" && !t.closed) {
    actions += `<button class="btn small" data-act="pay" data-id="${id}">Pay</button>`;
    actions += `<button class="btn small" data-act="topup" data-id="${id}">Top up</button>`;
    if (t.closeAt === 0n) actions += `<button class="btn small" data-act="close" data-id="${id}">Request close</button>`;
    else actions += `<button class="btn small" data-act="finalize" data-id="${id}" ${windowOver ? "" : "disabled"}>Finalize &amp; refund</button>`;
  }
  if (role === "supplier" && !t.closed) {
    actions += `<button class="btn small" data-act="release" data-id="${id}">Release trader early</button>`;
  }
  const pillText = st.closeAt ? countdownText(st.closeAt) : st.text;
  return `<div class="tab">
    <div class="tab-head"><strong>Tab #${id}</strong>
      <span class="pill ${st.cls}" ${st.closeAt ? `data-close="${st.closeAt}"` : ""}>${pillText}</span></div>
    <div class="small muted">${addrUrl(otherAddr) ? `<a href="${addrUrl(otherAddr)}" target="_blank" rel="noopener">${other}</a>` : other}</div>
    <div class="stats">
      <div class="stat"><span>Bond</span><b>${ethers.formatEther(t.bond)}</b></div>
      <div class="stat"><span>Paid</span><b>${ethers.formatEther(t.paid)}</b></div>
      <div class="stat"><span>Available</span><b>${ethers.formatEther(avail)}</b></div>
    </div>
    <div class="row">${actions}</div>
  </div>`;
}

function renderTraderTabs() {
  if (!me) return;
  const mine = [...tabs].filter(([, t]) => t.trader.toLowerCase() === me.toLowerCase()).reverse();
  $("#traderTabs").innerHTML = mine.length ? mine.map(([id, t]) => tabCard(id, t, "trader")).join("") : `<p class="muted">No tabs yet. Open one above.</p>`;
}

function renderPaySelect() {
  if (!me) return;
  const sel = $("#payTab");
  const prev = sel.value;
  const open = [...tabs].filter(([, t]) => t.trader.toLowerCase() === me.toLowerCase() && !t.closed).reverse();
  sel.innerHTML = open.length
    ? open.map(([id, t]) => `<option value="${id}">Tab #${id} · supplier ${short(t.supplier)} · ${ethers.formatEther(t.bond - t.paid)} AVAX left</option>`).join("")
    : `<option value="">No open tabs: open one first</option>`;
  if (prev && open.some(([id]) => id === prev)) sel.value = prev;
  renderPayInfo();
}

function renderPayInfo() {
  const id = $("#payTab").value;
  const t = tabs.get(id);
  if (!id || !t) { $("#payInfo").textContent = ""; $("#payHistory").innerHTML = ""; return; }
  const s = traderState(id);
  const signedTotal = BigInt(s.total) > t.paid ? BigInt(s.total) : t.paid;
  $("#payInfo").innerHTML = `Owed so far (signed): <b>${fmt(signedTotal)}</b> · redeemed: ${fmt(t.paid)} · bond: ${fmt(t.bond)}` +
    (t.closeAt > 0n ? ` · <b>closing</b>` : "");
  $("#payHistory").innerHTML = s.history.length
    ? s.history.map((h) => `<li>#${h.nonce}: +${ethers.formatEther(h.amount)} → total ${ethers.formatEther(h.total)} AVAX <span class="muted">${new Date(h.at).toLocaleTimeString()}</span></li>`).join("")
    : `<li class="muted">None yet</li>`;
  checkPayWarn();
}

function checkPayWarn() {
  const id = $("#payTab").value, t = tabs.get(id), w = $("#payWarn");
  let amt = 0n;
  try { amt = ethers.parseEther($("#payAmount").value || "0"); } catch { /* typing */ }
  if (!t || amt === 0n) { w.classList.add("hidden"); return; }
  const s = traderState(id);
  const prev = BigInt(s.total) > t.paid ? BigInt(s.total) : t.paid;
  const owed = prev + amt - t.paid;
  if (owed > t.bond - t.paid) {
    w.innerHTML = `Heads up: the total owed (${fmt(owed)}) would be more than the bond left (${fmt(t.bond - t.paid)}). The supplier can only claim up to the bond, so they may not accept this. Top up first.`;
    w.classList.remove("hidden");
  } else w.classList.add("hidden");
}

function showVoucher(v, demo = false) {
  const json = encodeVoucher(v);
  const qr = qrcode(0, "M");
  qr.addData(json);
  qr.make();
  $("#qr").innerHTML = qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
  $("#voucherJson").textContent = json;
  const lab = $("#voucherLabel");
  lab.className = demo ? "ok-pill demo" : "ok-pill";
  lab.textContent = demo
    ? `DEMO CHEAT voucher: #${v.nonce} again, total ${ethers.formatEther(v.total)} AVAX`
    : `Signed for free ✓ · Voucher #${v.nonce} · total ${ethers.formatEther(v.total)} AVAX`;
  const text = `TabProof voucher: tab ${v.tabId}, #${v.nonce}, total owed ${ethers.formatEther(v.total)} AVAX\n${json}`;
  $("#waLink").href = `https://wa.me/?text=${encodeURIComponent(text)}`;
  $("#voucherOut").classList.remove("hidden");
  $("#voucherOut").scrollIntoView({ behavior: "smooth", block: "center" });
}

async function pay() {
  if (!signer) return toast("Connect your wallet first.", "err");
  const id = $("#payTab").value;
  if (!id) return toast("Open a tab first.", "err");
  let amt;
  try { amt = ethers.parseEther($("#payAmount").value || "0"); } catch { return toast("Enter a valid amount, e.g. 0.005", "err"); }
  if (amt <= 0n) return toast("Enter the amount for this sale.", "err");
  try {
    await ensureChain();
    const t = await ro.tabs(id); // fresh state so we never reuse a nonce
    if (t.closed) return toast(PLAIN.TabIsClosed, "err");
    const s = traderState(id);
    const lastNonce = BigInt(s.nonce) > t.lastNonce ? BigInt(s.nonce) : t.lastNonce;
    const prevTotal = BigInt(s.total) > t.paid ? BigInt(s.total) : t.paid;
    const nonce = lastNonce + 1n, total = prevTotal + amt;
    if (total - t.paid > t.bond - t.paid && !confirm("The total owed is more than the bond left. Sign anyway?")) return;
    const v = await signVoucher(signer, chainId, ADDRESS, id, nonce, total);
    s.nonce = nonce.toString();
    s.total = total.toString();
    s.history.push({ nonce: nonce.toString(), total: total.toString(), amount: amt.toString(), at: Date.now(), signature: v.signature });
    store.set(traderKey(id), s);
    showVoucher(v);
    $("#payAmount").value = "";
    renderPayInfo();
    toast(`Signed voucher #${nonce} for free. No gas paid.`, "ok");
  } catch (e) { toast(friendly(e), "err"); }
}

async function simulateCheat() {
  if (!signer) return toast("Connect your wallet first.", "err");
  const id = $("#payTab").value;
  const s = id && traderState(id);
  const last = s?.history?.[s.history.length - 1];
  if (!last) return toast("Sign at least one voucher on this tab first.", "err");
  const total = BigInt(last.total);
  const lower = total > 1n ? total / 2n : total + 1n; // any different total = equivocation
  if (!confirm(`DEMO: sign a SECOND voucher #${last.nonce} with total ${ethers.formatEther(lower)} AVAX instead of ${ethers.formatEther(total)}? Doing this for real loses your whole bond.`)) return;
  try {
    const v = await signVoucher(signer, chainId, ADDRESS, id, last.nonce, lower);
    showVoucher(v, true);
    toast("Demo cheat voucher signed. Send it to the supplier to show the slash.", "err", 7000);
  } catch (e) { toast(friendly(e), "err"); }
}

async function openTab() {
  let supplier;
  try { supplier = ethers.getAddress($("#openSupplier").value.trim()); } catch { return toast("Enter a valid supplier address (0x…).", "err"); }
  if (me && supplier.toLowerCase() === me.toLowerCase()) return toast("The supplier must be a different wallet from yours.", "err");
  let bond;
  try { bond = ethers.parseEther($("#openBond").value || "0"); } catch { return toast("Enter a valid bond amount.", "err"); }
  if (bond <= 0n) return toast(PLAIN.ZeroValue, "err");
  const r = await sendTx("Open tab", (c) => c.openTab(supplier, { value: bond }));
  const ev = r && eventFrom(r, "TabOpened");
  if (ev) {
    toast(`Tab #${ev.tabId} is open with a ${fmt(ev.bond)} bond. You can now pay with free vouchers.`, "ok", 8000);
    selectedTab = String(ev.tabId);
    $("#payTab").value = selectedTab;
    renderPayInfo();
    renderFeed();
  }
}

// ------------------------------------------------------------------ supplier
const rcvKey = () => `tabproof:supplier:${chainId}:${ADDRESS}`;
const received = () => store.get(rcvKey(), []).map((s) => { try { return decodeVoucher(s); } catch { return null; } }).filter(Boolean);

function parseVoucherInput(text) {
  const s = (text || "").trim();
  const a = s.indexOf("{"), b = s.lastIndexOf("}");
  if (a < 0 || b < a) throw new Error("No voucher found. Paste the JSON that starts with {\"tabId\"…");
  return decodeVoucher(s.slice(a, b + 1));
}

function signerOf(v) {
  try { return ethers.verifyTypedData(domain(chainId, ADDRESS), VOUCHER_TYPES, { tabId: v.tabId, nonce: v.nonce, total: v.total }, v.signature); }
  catch { return null; }
}

function remember(v) {
  const list = store.get(rcvKey(), []);
  if (!list.some((s) => { try { return decodeVoucher(s).signature.toLowerCase() === v.signature.toLowerCase(); } catch { return false; } })) {
    list.push(encodeVoucher(v));
    store.set(rcvKey(), list);
  }
}

async function checkVoucherUI(textOverride) {
  if (!ro) return toast("No contract address configured.", "err");
  const box = $("#checkResult");
  $("#redeemBtn").classList.add("hidden");
  let v;
  try { v = parseVoucherInput(textOverride ?? $("#voucherIn").value); } catch (e) {
    box.className = "result bad"; box.innerHTML = `<span class="big">Not a voucher</span>${esc(e.message)}`; return;
  }
  try {
    const id = String(v.tabId);
    const t = await ro.tabs(v.tabId);
    // Keep any voucher genuinely signed by this tab's trader: it may be needed as fraud evidence later.
    if (t.trader !== ethers.ZeroAddress && signerOf(v) === t.trader) remember(v);
    const [valid, payout, reason] = await ro.checkVoucher(v);
    lastChecked = v;
    selectedTab = id;
    const info = t.trader === ethers.ZeroAddress ? "" :
      `<div class="small">Tab #${id} · bond ${fmt(t.bond)} · paid ${fmt(t.paid)} · available ${fmt(t.closed ? 0n : t.bond - t.paid)}<br>
       Voucher #${v.nonce} · running total ${fmt(v.total)} · pays supplier <span class="mono">${short(t.supplier)}</span>
       ${me && t.supplier.toLowerCase() !== me.toLowerCase() ? "<br><b>Note: this tab pays a different wallet than yours.</b>" : ""}</div>`;
    if (valid) {
      box.className = "result good";
      box.innerHTML = `<span class="big">Backed ✓ You'll receive ${fmt(payout)}</span>${info}`;
      $("#redeemBtn").classList.remove("hidden");
      $("#redeemBtn").textContent = `Redeem ${fmt(payout)} now`;
    } else {
      box.className = "result bad";
      box.innerHTML = `<span class="big">Not payable: ${esc(reason)}</span>${info}`;
    }
    await refresh();
  } catch (e) {
    box.className = "result bad"; box.innerHTML = `<span class="big">Couldn't check</span>${friendly(e)}`;
  }
}

async function redeem() {
  if (!lastChecked) return;
  const v = lastChecked;
  const r = await sendTx(`Redeem voucher #${v.nonce}`, (c) => c.redeem(v));
  const ev = r && eventFrom(r, "VoucherRedeemed");
  if (ev) {
    $("#redeemBtn").classList.add("hidden");
    const box = $("#checkResult");
    box.className = "result good";
    box.innerHTML = `<span class="big">Paid ✓ ${fmt(ev.payout)} sent to the supplier</span>${ev.shortfall > 0n ? `Shortfall (bond ran out): ${fmt(ev.shortfall)}<br>` : ""}${link(r.hash, "See it on Snowtrace ↗")}`;
  }
}

function findFraud() {
  const byTab = {};
  for (const v of received()) (byTab[v.tabId] ||= []).push(v);
  const found = [];
  for (const [id, list] of Object.entries(byTab)) {
    const t = tabs.get(id);
    if (!t || t.closed) continue;
    const valid = list.filter((v) => signerOf(v) === t.trader);
    outer: for (let i = 0; i < valid.length; i++) {
      for (let j = i + 1; j < valid.length; j++) {
        const a = valid[i], b = valid[j];
        const equiv = a.nonce === b.nonce && a.total !== b.total;
        const rollback = (a.nonce < b.nonce && a.total > b.total) || (b.nonce < a.nonce && b.total > a.total);
        if (equiv || rollback) { found.push({ id, a, b, type: equiv ? "same number, different totals" : "higher number, lower total", t }); break outer; }
      }
    }
  }
  return found;
}

function detectFraud() {
  const f = findFraud();
  const el = $("#fraudBanner");
  if (!f.length) { el.classList.add("hidden"); return; }
  el.innerHTML = f.map((x, k) => `<h2>⚠ Trader cheated on tab #${x.id}: claim the bond</h2>
    <div>Two signed vouchers contradict each other (${x.type}): #${x.a.nonce} = ${fmt(x.a.total)} vs #${x.b.nonce} = ${fmt(x.b.total)}.
    You can claim the whole remaining bond: <b>${fmt(x.t.bond - x.t.paid)}</b>.</div>
    <button class="btn wide" data-fraud="${k}">Prove fraud &amp; claim ${fmt(x.t.bond - x.t.paid)}</button>`).join("<hr>");
  el.classList.remove("hidden");
  el.querySelectorAll("[data-fraud]").forEach((b) => b.addEventListener("click", () => proveFraud(f[Number(b.dataset.fraud)].a, f[Number(b.dataset.fraud)].b)));
}

async function proveFraud(a, b) {
  const r = await sendTx(`Prove fraud on tab #${a.tabId}`, (c) => c.proveFraud(a, b));
  const ev = r && eventFrom(r, "TraderSlashed");
  if (ev) {
    selectedTab = String(ev.tabId);
    toast(`Trader slashed: ${fmt(ev.slashedToSupplier)} sent to the supplier. ${link(r.hash)}`, "ok", 12000);
    renderFeed();
  }
}

function renderSupplierTabs() {
  if (!me) return;
  const mine = [...tabs].filter(([, t]) => t.supplier.toLowerCase() === me.toLowerCase()).reverse();
  $("#supplierTabs").innerHTML = mine.length ? mine.map(([id, t]) => tabCard(id, t, "supplier")).join("") : `<p class="muted">No traders have opened a tab with you yet. Share your address: <span class="mono">${me}</span></p>`;
}

function renderReceived() {
  const list = received().sort((x, y) => (x.tabId === y.tabId ? Number(y.nonce - x.nonce) : Number(y.tabId - x.tabId)));
  $("#received").innerHTML = list.length
    ? list.map((v, k) => `<div class="rcv"><span>Tab #${v.tabId} · #${v.nonce} · total ${fmt(v.total)}</span><button class="btn small" data-load="${k}">Load</button></div>`).join("")
    : `<p class="muted">None yet.</p>`;
  $("#received").querySelectorAll("[data-load]").forEach((b) => b.addEventListener("click", () => {
    $("#voucherIn").value = encodeVoucher(list[Number(b.dataset.load)]);
    checkVoucherUI();
  }));
}

// QR scanning (html5-qrcode). Optional: falls back to paste.
let scanner = null;
async function startScan() {
  if (!window.Html5Qrcode) return toast("QR scanner didn't load. Paste the voucher instead.", "err");
  $("#scanBox").classList.remove("hidden");
  scanner = new Html5Qrcode("reader");
  try {
    await scanner.start({ facingMode: "environment" }, { fps: 10, qrbox: 240 }, async (text) => {
      await stopScan();
      $("#voucherIn").value = text;
      checkVoucherUI();
    });
  } catch (e) {
    toast(`Camera unavailable: ${esc(e?.message || e)}`, "err");
    await stopScan();
  }
}
async function stopScan() {
  try { if (scanner) { await scanner.stop(); scanner.clear(); } } catch { /* already stopped */ }
  scanner = null;
  $("#scanBox").classList.add("hidden");
}

// ------------------------------------------------------------------ activity feed
function describe(ev) {
  const a = ev.args;
  switch (ev.name) {
    case "TabOpened": return `Tab opened · bond ${fmt(a.bond)}`;
    case "VoucherRedeemed": return `Voucher #${a.nonce} redeemed · ${fmt(a.payout)} to supplier${a.shortfall > 0n ? ` (short ${fmt(a.shortfall)})` : ""}`;
    case "CloseRequested": return `Close requested · window ends ${new Date(Number(a.closeAt) * 1000).toLocaleTimeString()}`;
    case "TabClosed": return `Tab closed · ${fmt(a.refundedToTrader)} refunded to trader`;
    case "TraderSlashed": return `TRADER SLASHED (${Number(a.fraudType) === 1 ? "equivocation" : "rollback"}) · ${fmt(a.slashedToSupplier)} to supplier`;
    default: return ev.name;
  }
}

function renderFeed() {
  if (!selectedTab) return;
  $("#feedTab").textContent = `· tab #${selectedTab}`;
  const list = events.filter((e) => e.tabId === selectedTab).sort((x, y) => y.block - x.block || y.idx - x.idx);
  $("#feed").innerHTML = list.length
    ? list.map((e) => `<div class="ev ${e.name === "TraderSlashed" ? "slash" : ""}"><span>${describe(e)}</span>${link(e.hash)}</div>`).join("")
    : `<p class="muted">No events yet for this tab.</p>`;
}

// ------------------------------------------------------------------ wiring
document.querySelectorAll(".role").forEach((b) => b.addEventListener("click", () => {
  document.querySelectorAll(".role").forEach((x) => x.classList.toggle("active", x === b));
  $("#trader").classList.toggle("hidden", b.dataset.role !== "trader");
  $("#supplier").classList.toggle("hidden", b.dataset.role !== "supplier");
  try { localStorage.setItem("tabproof:role", b.dataset.role); } catch { /* ignore */ }
}));
try { const r = localStorage.getItem("tabproof:role"); if (r) document.querySelector(`.role[data-role="${r}"]`)?.click(); } catch { /* ignore */ }

$("#connectBtn").addEventListener("click", connect);
$("#openBtn").addEventListener("click", openTab);
$("#payBtn").addEventListener("click", pay);
$("#payTab").addEventListener("change", () => { selectedTab = $("#payTab").value || selectedTab; renderPayInfo(); renderFeed(); });
$("#payAmount").addEventListener("input", checkPayWarn);
$("#cheatBtn").addEventListener("click", simulateCheat);
$("#copyBtn").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText($("#voucherJson").textContent); toast("Voucher copied.", "ok"); }
  catch { toast("Couldn't copy. Select the text and copy it manually.", "err"); }
});
$("#checkBtn").addEventListener("click", () => checkVoucherUI());
$("#redeemBtn").addEventListener("click", redeem);
$("#scanBtn").addEventListener("click", startScan);
$("#scanStop").addEventListener("click", stopScan);
$("#fraudBtn").addEventListener("click", async () => {
  let a, b;
  try { a = parseVoucherInput($("#fraudA").value); b = parseVoucherInput($("#fraudB").value); } catch (e) { return toast(esc(e.message), "err"); }
  remember(a); remember(b);
  await proveFraud(a, b);
});

// Tab card buttons (event delegation)
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-act]");
  if (!b) return;
  const id = b.dataset.id;
  selectedTab = id;
  renderFeed();
  switch (b.dataset.act) {
    case "feed": $("#feed").scrollIntoView({ behavior: "smooth" }); break;
    case "pay": $("#payTab").value = id; renderPayInfo(); $("#payAmount").focus(); break;
    case "topup": {
      const amt = prompt("Top up the bond by how much AVAX?", "0.01");
      if (!amt) return;
      let v; try { v = ethers.parseEther(amt); } catch { return toast("Enter a valid amount.", "err"); }
      await sendTx(`Top up tab #${id}`, (c) => c.topUp(id, { value: v }));
      break;
    }
    case "close": {
      const r = await sendTx(`Request close on tab #${id}`, (c) => c.requestClose(id));
      if (r) toast("Close requested. Your refund unlocks when the challenge window ends; the supplier can still redeem vouchers until then.", "ok", 9000);
      break;
    }
    case "finalize": await sendTx(`Finalize tab #${id}`, (c) => c.finalizeClose(id)); break;
    case "release":
      if (confirm(`Release the trader on tab #${id}? Any unredeemed vouchers should be redeemed first. The rest of the bond goes back to the trader.`)) {
        await sendTx(`Release trader on tab #${id}`, (c) => c.finalizeClose(id));
      }
      break;
  }
});

// Live countdowns
setInterval(() => {
  document.querySelectorAll("[data-close]").forEach((el) => { el.textContent = countdownText(Number(el.dataset.close)); });
  document.querySelectorAll('[data-act="finalize"]').forEach((btn) => {
    const t = tabs.get(btn.dataset.id);
    if (t && t.closeAt > 0n) btn.disabled = Math.floor(Date.now() / 1000) < Number(t.closeAt);
  });
}, 1000);

if (window.ethereum) {
  window.ethereum.on?.("accountsChanged", () => location.reload());
  window.ethereum.on?.("chainChanged", () => location.reload());
}

// ------------------------------------------------------------------ boot
$("#netBadge").textContent = NET.name;
if (!ADDRESS) {
  const g = $("#globalBanner");
  g.innerHTML = `No TabProof contract configured for ${esc(NET.name)}. Deploy it, then run <code>npm run web:sync</code>.`;
  g.classList.remove("hidden");
} else {
  $("#contractLine").innerHTML = `Contract ${addrUrl(ADDRESS) ? `<a href="${addrUrl(ADDRESS)}" target="_blank" rel="noopener">${ADDRESS}</a>` : ADDRESS} · ${esc(NET.name)}`;
  refresh();
  setInterval(refresh, 15000);
}
// Reconnect silently if the wallet already authorised this site.
window.ethereum?.request({ method: "eth_accounts" }).then((a) => { if (a?.length) connect(); }).catch(() => {});
