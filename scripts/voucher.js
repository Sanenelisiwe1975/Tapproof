// TabProof off-chain vouchers (EIP-712). Shared with the contract tests — keep export names.
//
// A voucher says: "on tab <tabId>, voucher number <nonce>, I (the trader) now owe <total> wei in total."
// Signing is free (no transaction). The supplier redeems the latest one whenever they like.

const VOUCHER_TYPES = {
  Voucher: [
    { name: "tabId", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "total", type: "uint256" },
  ],
};

function domain(chainId, verifyingContract) {
  return {
    name: "TabProof",
    version: "1",
    chainId: BigInt(chainId),
    verifyingContract,
  };
}

/**
 * Sign a voucher with an ethers v6 signer. Returns the struct the contract expects:
 * { tabId, nonce, total, signature } (numbers as bigint).
 */
async function signVoucher(signer, chainId, verifyingContract, tabId, nonce, total) {
  const value = { tabId: BigInt(tabId), nonce: BigInt(nonce), total: BigInt(total) };
  const signature = await signer.signTypedData(domain(chainId, verifyingContract), VOUCHER_TYPES, value);
  return { ...value, signature };
}

/** Voucher -> JSON string (bigints as decimal strings), suitable for QR / WhatsApp. */
function encodeVoucher(v) {
  return JSON.stringify({
    tabId: v.tabId.toString(),
    nonce: v.nonce.toString(),
    total: v.total.toString(),
    signature: v.signature,
  });
}

/** JSON string (or already-parsed object) -> voucher with bigint fields. */
function decodeVoucher(input) {
  const o = typeof input === "string" ? JSON.parse(input) : input;
  if (!o || o.tabId == null || o.nonce == null || o.total == null || typeof o.signature !== "string") {
    throw new Error("Invalid voucher: expected { tabId, nonce, total, signature }");
  }
  return { tabId: BigInt(o.tabId), nonce: BigInt(o.nonce), total: BigInt(o.total), signature: o.signature };
}

module.exports = { VOUCHER_TYPES, domain, signVoucher, encodeVoucher, decodeVoucher };
