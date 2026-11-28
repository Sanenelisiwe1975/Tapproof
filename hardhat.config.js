require("@nomicfoundation/hardhat-ethers");
require("@nomicfoundation/hardhat-chai-matchers");
require("@nomicfoundation/hardhat-verify");
require("dotenv").config();

// Accepts a 32-byte hex key (with or without 0x, quotes, whitespace or a pasted
// "PRIVATE_KEY=" prefix) or a 12/24-word mnemonic. Never prints the secret.
function fujiAccounts() {
  let raw = (process.env.PRIVATE_KEY || "").trim();
  raw = raw.replace(/^PRIVATE_KEY\s*=\s*/i, "").replace(/^['"]|['"]$/g, "").trim();
  if (!raw) return [];
  const words = raw.split(/\s+/);
  if (words.length === 12 || words.length === 24) return { mnemonic: words.join(" ") };
  const hex = raw.replace(/\s+/g, "").replace(/^0x/i, "");
  if (/^[0-9a-fA-F]{64}$/.test(hex)) return [`0x${hex}`];
  console.error(
    `PRIVATE_KEY is not a 64-hex-char key or 12/24-word phrase ` +
      `(got ${raw.length} chars, ${words.length} word(s)). Ignoring it.`
  );
  return [];
}

module.exports = {
  solidity: {
    version: "0.8.24",
    settings: { optimizer: { enabled: true, runs: 200 }, evmVersion: "paris" },
  },
  networks: {
    fuji: {
      url: process.env.FUJI_RPC_URL || "https://api.avax-test.network/ext/bc/C/rpc",
      chainId: 43113,
      accounts: fujiAccounts(),
    },
  },
  etherscan: {
    // Routescan's Etherscan-compatible API; no real key needed.
    apiKey: { avalancheFujiTestnet: "verifyContract" },
    customChains: [
      {
        network: "avalancheFujiTestnet",
        chainId: 43113,
        urls: {
          apiURL: "https://api.routescan.io/v2/network/testnet/evm/43113/etherscan",
          browserURL: "https://testnet.snowtrace.io",
        },
      },
    ],
  },
  sourcify: { enabled: false },
};
