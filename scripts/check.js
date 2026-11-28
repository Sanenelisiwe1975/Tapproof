// Usage: npm run check   — confirms the Fuji RPC, chain ID and deployer balance.
const hre = require("hardhat");

async function main() {
  const { ethers } = hre;
  const { chainId } = await ethers.provider.getNetwork();
  console.log(`Network ${hre.network.name}, chainId ${chainId}${chainId === 43113n ? " (Fuji ✓)" : " (NOT Fuji!)"}`);
  const [signer] = await ethers.getSigners();
  if (!signer) {
    console.log("No account: PRIVATE_KEY missing or malformed in .env");
    process.exitCode = 1;
    return;
  }
  const bal = await ethers.provider.getBalance(signer.address);
  console.log(`Account ${signer.address}`);
  console.log(`Balance ${ethers.formatEther(bal)} AVAX${bal > 0n ? " ✓" : "  ← fund it at https://faucet.avax.network"}`);
  if (process.env.SUPPLIER_ADDRESS) {
    const s = await ethers.provider.getBalance(process.env.SUPPLIER_ADDRESS);
    console.log(`Supplier ${process.env.SUPPLIER_ADDRESS} balance ${ethers.formatEther(s)} AVAX`);
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
