// Browser (ESM) twin of scripts/voucher.js — keep the two in sync.
export const VOUCHER_TYPES = {
  Voucher: [
    { name: "tabId", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "total", type: "uint256" },
  ],
};

export function domain(chainId, verifyingContract) {
  return { name: "TabProof", version: "1", chainId: BigInt(chainId), verifyingContract };
}

export async function signVoucher(signer, chainId, verifyingContract, tabId, nonce, total) {
  const value = { tabId: BigInt(tabId), nonce: BigInt(nonce), total: BigInt(total) };
  const signature = await signer.signTypedData(domain(chainId, verifyingContract), VOUCHER_TYPES, value);
  return { ...value, signature };
}

export function encodeVoucher(v) {
  return JSON.stringify({ tabId: v.tabId.toString(), nonce: v.nonce.toString(), total: v.total.toString(), signature: v.signature });
}

export function decodeVoucher(input) {
  const o = typeof input === "string" ? JSON.parse(input) : input;
  if (!o || o.tabId == null || o.nonce == null || o.total == null || typeof o.signature !== "string") {
    throw new Error("Invalid voucher: expected { tabId, nonce, total, signature }");
  }
  return { tabId: BigInt(o.tabId), nonce: BigInt(o.nonce), total: BigInt(o.total), signature: o.signature };
}
