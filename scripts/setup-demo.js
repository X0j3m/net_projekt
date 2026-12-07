const fs = require("fs");
const path = require("path");
const { ethers } = require("ethers");
require("dotenv").config({ path: path.resolve(__dirname, "..", ".env") });

const ROOT_DIR = path.resolve(__dirname, "..");
const ENV_PATH = path.join(ROOT_DIR, ".env");
const FRONTEND_ENV_PATH = path.join(ROOT_DIR, "frontend", ".env");
const ADDRESSES_PATH = path.join(ROOT_DIR, "addresses.json");
const ARTIFACT_PATH = path.join(
  ROOT_DIR,
  "artifacts",
  "contracts",
  "AssetRegistry.sol",
  "AssetRegistry.json"
);
const FRONTEND_ABI_PATH = path.join(
  ROOT_DIR,
  "frontend",
  "src",
  "abi",
  "AssetRegistry.json"
);

const SEPOLIA_CHAIN_ID = 11155111n;
// Target balance for each user (only the missing difference is sent). Override with FUNDING_ETH in .env.
const FUNDING_AMOUNT_ETH = process.env.FUNDING_ETH || "0.02";

function updateEnvFile(filePath, updates) {
  let content = fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8") : "";
  const lines = content.length > 0 ? content.split(/\r?\n/) : [];
  const seen = new Set();

  const updatedLines = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || !line.includes("=")) {
      return line;
    }
    const eqIndex = line.indexOf("=");
    const key = line.slice(0, eqIndex).trim();
    if (Object.prototype.hasOwnProperty.call(updates, key)) {
      seen.add(key);
      return `${key}=${updates[key]}`;
    }
    return line;
  });

  for (const [key, value] of Object.entries(updates)) {
    if (!seen.has(key)) {
      updatedLines.push(`${key}=${value}`);
    }
  }

  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, updatedLines.join("\n").replace(/\n+$/, "") + "\n", "utf8");
}

/**
 * R7: the admin script never generates nor reads users' private keys.
 * It only reads PUBLIC addresses produced by `node scripts/keygen.js <name>`.
 */
function loadUserAddresses() {
  if (!fs.existsSync(ADDRESSES_PATH)) {
    throw new Error(
      `${ADDRESSES_PATH} not found. Each user must first generate their own key:\n` +
        "  node scripts/keygen.js alice\n  node scripts/keygen.js bob\n  node scripts/keygen.js charlie"
    );
  }
  const raw = JSON.parse(fs.readFileSync(ADDRESSES_PATH, "utf8"));
  const names = ["Alice", "Bob", "Charlie"];
  const missing = names.filter((n) => !raw[n] || !ethers.isAddress(raw[n]));
  if (missing.length > 0) {
    throw new Error(
      `Missing/invalid addresses for: ${missing.join(", ")}. Run: ` +
        missing.map((n) => `node scripts/keygen.js ${n.toLowerCase()}`).join(" && ")
    );
  }
  return names.map((name) => ({ name, address: ethers.getAddress(raw[name]) }));
}

async function main() {
  const rpcPrimary = process.env.RPC_PRIMARY;
  const rpcSecondary = process.env.RPC_SECONDARY || "";
  const deployerKey = process.env.DEPLOYER_PRIVATE_KEY;

  if (!rpcPrimary || rpcPrimary.includes("YOUR_ALCHEMY_KEY")) {
    throw new Error("RPC_PRIMARY is missing or still has placeholder value in .env");
  }
  if (!rpcSecondary || rpcSecondary.includes("YOUR_INFURA_KEY")) {
    console.warn("Warning: RPC_SECONDARY is missing or uses placeholder in .env");
  }
  if (!deployerKey || !/^0x[0-9a-fA-F]{64}$/.test(deployerKey) || /^0x0+$/.test(deployerKey)) {
    throw new Error("DEPLOYER_PRIVATE_KEY is missing or invalid in .env");
  }
  // Fail fast before deploying anything if users have not generated their keys yet
  const users = loadUserAddresses();

  if (!fs.existsSync(ARTIFACT_PATH)) {
    throw new Error(
      `Compiled artifact not found at ${ARTIFACT_PATH}. Run "npm run compile" first.`
    );
  }

  const provider = new ethers.JsonRpcProvider(rpcPrimary);
  const network = await provider.getNetwork();
  if (network.chainId !== SEPOLIA_CHAIN_ID) {
    throw new Error(
      `Expected Ethereum Sepolia (Chain ID ${SEPOLIA_CHAIN_ID}), got ${network.chainId}`
    );
  }

  // NonceManager tracks the deployer's nonce locally, so consecutive transactions
  // (deploy + 3 funding transfers) never reuse a stale nonce returned by the RPC.
  const deployerWallet = new ethers.Wallet(deployerKey, provider);
  const deployer = new ethers.NonceManager(deployerWallet);
  const deployerBalance = await provider.getBalance(deployerWallet.address);
  console.log("============================================================");
  console.log("AssetRegistry Demo Setup (Ethereum Sepolia - Chain ID 11155111)");
  console.log("============================================================");
  console.log(`Admin / Deployer : ${deployerWallet.address}`);
  console.log(`Deployer Balance : ${ethers.formatEther(deployerBalance)} ETH`);
  console.log(`RPC_PRIMARY      : ${rpcPrimary}`);
  console.log(`RPC_SECONDARY    : ${rpcSecondary || "(not set)"}`);

  const minRequired = ethers.parseEther("0.01") + ethers.parseEther(FUNDING_AMOUNT_ETH) * 3n;
  if (deployerBalance < minRequired) {
    console.warn(
      `Warning: Deployer balance is low (${ethers.formatEther(deployerBalance)} ETH). ` +
        `Recommended >= ${ethers.formatEther(minRequired)} ETH for contract deployment + 3 x ${FUNDING_AMOUNT_ETH} ETH funding.`
    );
  }

  // 1. Deploy fresh AssetRegistry contract
  const artifact = JSON.parse(fs.readFileSync(ARTIFACT_PATH, "utf8"));
  const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, deployer);

  console.log("\n[1/4] Deploying fresh AssetRegistry contract to Sepolia...");
  const contract = await factory.deploy();
  const deployTx = contract.deploymentTransaction();
  console.log(`Deploy tx submitted: ${deployTx.hash}`);
  await contract.waitForDeployment();

  const contractAddress = await contract.getAddress();
  const deployBlock = await contract.deployBlock();
  console.log(`Contract deployed at: ${contractAddress}`);
  console.log(`Deploy block        : ${deployBlock.toString()}`);

  // 2. Sync ABI to frontend
  fs.mkdirSync(path.dirname(FRONTEND_ABI_PATH), { recursive: true });
  fs.writeFileSync(
    FRONTEND_ABI_PATH,
    JSON.stringify({ abi: artifact.abi }, null, 2) + "\n",
    "utf8"
  );
  console.log(`\n[2/4] Synced ABI -> ${FRONTEND_ABI_PATH}`);

  // 3. Save contract address & RPC config to root .env and frontend/.env
  updateEnvFile(ENV_PATH, {
    CONTRACT_ADDRESS: contractAddress,
    DEPLOY_BLOCK: deployBlock.toString(),
  });

  updateEnvFile(FRONTEND_ENV_PATH, {
    VITE_RPC_PRIMARY: rpcPrimary,
    VITE_RPC_SECONDARY: rpcSecondary,
    VITE_CONTRACT_ADDRESS: contractAddress,
    VITE_DEPLOY_BLOCK: deployBlock.toString(),
    VITE_CHAIN_ID: "11155111",
  });
  console.log(`[3/4] Updated ${ENV_PATH} and ${FRONTEND_ENV_PATH}`);

  // 4. Top up Alice, Bob and Charlie (addresses only - their keys stay with them)
  console.log(`\n[4/4] Funding users up to ${FUNDING_AMOUNT_ETH} ETH each (addresses from addresses.json)...`);
  const targetWei = ethers.parseEther(FUNDING_AMOUNT_ETH);

  for (const user of users) {
    const current = await provider.getBalance(user.address);
    if (current >= targetWei) {
      console.log(`${user.name} (${user.address}) already has ${ethers.formatEther(current)} ETH - skipping.`);
      continue;
    }
    const amountWei = targetWei - current;
    console.log(`Sending ${ethers.formatEther(amountWei)} ETH to ${user.name} (${user.address})...`);
    const tx = await deployer.sendTransaction({
      to: user.address,
      value: amountWei,
    });
    console.log(`  Tx submitted: ${tx.hash}`);
    const receipt = await tx.wait();
    const balance = await provider.getBalance(user.address, receipt.blockNumber);
    console.log(
      `  Confirmed in block ${receipt.blockNumber}. Balance: ${ethers.formatEther(balance)} ETH`
    );
  }

  console.log("\n============================================================");
  console.log("SETUP COMPLETE");
  console.log("============================================================");
  console.log(`Contract Address : ${contractAddress}`);
  console.log(`Deploy Block     : ${deployBlock.toString()}`);
  console.log(`Addresses File   : ${ADDRESSES_PATH}`);
  for (const user of users) {
    console.log(`  - ${user.name.padEnd(7)} : ${user.address}`);
  }
  console.log("\nNext: start the frontend (`npm run frontend:dev`); each user loads their own keys/<name>.json in the UI.");
}

main().catch((err) => {
  console.error("\nSetup failed:", err.message || err);
  process.exit(1);
});
