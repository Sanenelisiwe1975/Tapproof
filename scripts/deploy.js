// Usage: npx hardhat run scripts/deploy.js --network fuji
const fs = require("fs");
const path = require("path");
const hre = require("hardhat");

const CHALLENGE_PERIOD = 300; // seconds (demo)

async function main() {
  const { ethers, network } = hre;
  const [deployer] = await ethers.getSigners();
  if (!deployer) throw new Error("No deployer account: set PRIVATE_KEY in .env");

  const { chainId } = await ethers.provider.getNetwork();
  const bal = await ethers.provider.getBalance(deployer.address);
  console.log(`Network ${network.name} (chainId ${chainId})`);
  console.log(`Deployer ${deployer.address}  balance ${ethers.formatEther(bal)} AVAX`);

  const tp = await ethers.deployContract("TabProof", [CHALLENGE_PERIOD]);
  const tx = tp.deploymentTransaction();
  console.log(`Deploy tx ${tx.hash}`);
  await tp.waitForDeployment();
  const receipt = await tx.wait();
  const address = await tp.getAddress();
  console.log(`\nTabProof deployed at: ${address}\n`);

  const out = {
    network: network.name,
    chainId: Number(chainId),
    contract: "TabProof",
    address,
    challengePeriod: CHALLENGE_PERIOD,
    deployer: deployer.address,
    txHash: tx.hash,
    blockNumber: receipt.blockNumber,
    eip712Domain: { name: "TabProof", version: "1", chainId: Number(chainId), verifyingContract: address },
    explorer: `https://testnet.snowtrace.io/address/${address}`,
    deployedAt: new Date().toISOString(),
  };
  const dir = path.join(__dirname, "..", "deployments");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${network.name}.json`);
  fs.writeFileSync(file, JSON.stringify(out, null, 2) + "\n");
  console.log(`Wrote ${path.relative(process.cwd(), file)}`);
  // Root-level copy the team checklist / interact script expects.
  if (network.name === "fuji") {
    fs.writeFileSync(path.join(__dirname, "..", "deployed.fuji.json"), JSON.stringify(out, null, 2) + "\n");
    console.log("Wrote deployed.fuji.json");
  }

  // ABI for the off-chain side / web UI.
  const artifact = await hre.artifacts.readArtifact("TabProof");
  fs.writeFileSync(path.join(dir, "TabProof.abi.json"), JSON.stringify(artifact.abi, null, 2) + "\n");

  if (network.name === "hardhat" || network.name === "localhost") return;

  // Let the explorer index the bytecode before verifying.
  console.log("Waiting 20s for the explorer to index the bytecode...");
  await new Promise((r) => setTimeout(r, 20000));
  try {
    await hre.run("verify:verify", { address, constructorArguments: [CHALLENGE_PERIOD] });
  } catch (e) {
    console.warn(`Verification failed (deployment is fine): ${e.message}`);
    console.warn(`Retry: npx hardhat verify --network ${network.name} ${address} ${CHALLENGE_PERIOD}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
