const fs = require("fs");
const path = require("path");
const { ethers } = require("ethers");
require("dotenv").config({ path: path.resolve(__dirname, "..", ".env") });

const ROOT_DIR = path.resolve(__dirname, "..");
const ENV_PATH = path.join(ROOT_DIR, ".env");
const FRONTEND_ENV_PATH = path.join(ROOT_DIR, "frontend", ".env");
const USERS_PATH = path.join(ROOT_DIR, "users.json");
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
const FUNDING_AMOUNT_ETH = "0.005";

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

function loadOrCreateUsers(forceNew) {
  if (!forceNew && fs.existsSync(USERS_PATH)) {
    const raw = JSON.parse(fs.readFileSync(USERS_PATH, "utf8"));
    if (
      raw &&
      Array.isArray(raw.users) &&
      raw.users.length === 3 &&
      raw.users.every((u) => u.name && u.address && u.privateKey)
    ) {
      console.log(`Loaded existing users from ${USERS_PATH}`);
      return raw.users;
    }
  }

  const names = ["Alice", "Bob", "Charlie"];
  const users = names.map((name) => {
    const wallet = ethers.Wallet.createRandom();
    return {
      name,
      address: wallet.address,
      privateKey: wallet.privateKey,
    };
  });

  const payload = {
    generatedAt: new Date().toISOString(),
    network: "sepolia",
    chainId: Number(SEPOLIA_CHAIN_ID),
    users,
  };
  fs.writeFileSync(USERS_PATH, JSON.stringify(payload, null, 2) + "\n", "utf8");
  console.log(`Generated new wallets for Alice, Bob, Charlie -> ${USERS_PATH}`);
  return users;
}

async function main() {
  const forceNewUsers = process.argv.includes("--new-users");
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

  const deployer = new ethers.Wallet(deployerKey, provider);
  const deployerBalance = await provider.getBalance(deployer.address);
  console.log("============================================================");
  console.log("AssetRegistry Demo Setup (Ethereum Sepolia - Chain ID 11155111)");
  console.log("============================================================");
  console.log(`Admin / Deployer : ${deployer.address}`);
  console.log(`Deployer Balance : ${ethers.formatEther(deployerBalance)} ETH`);
  console.log(`RPC_PRIMARY      : ${rpcPrimary}`);
  console.log(`RPC_SECONDARY    : ${rpcSecondary || "(not set)"}`);

  const minRequired = ethers.parseEther("0.02");
  if (deployerBalance < minRequired) {
    console.warn(
      `Warning: Deployer balance is low (${ethers.formatEther(deployerBalance)} ETH). ` +
        `Recommended >= 0.02 ETH for contract deployment + 3 x 0.005 ETH funding.`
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

  // 4. Load or generate Alice, Bob, Charlie and fund each with 0.005 ETH
  console.log("\n[4/4] Preparing and funding users (Alice, Bob, Charlie)...");
  const users = loadOrCreateUsers(forceNewUsers);
  const amountWei = ethers.parseEther(FUNDING_AMOUNT_ETH);

  for (const user of users) {
    console.log(`Sending ${FUNDING_AMOUNT_ETH} ETH to ${user.name} (${user.address})...`);
    const tx = await deployer.sendTransaction({
      to: user.address,
      value: amountWei,
    });
    console.log(`  Tx submitted: ${tx.hash}`);
    const receipt = await tx.wait();
    const balance = await provider.getBalance(user.address);
    console.log(
      `  Confirmed in block ${receipt.blockNumber}. Balance: ${ethers.formatEther(balance)} ETH`
    );
  }

  console.log("\n============================================================");
  console.log("SETUP COMPLETE");
  console.log("============================================================");
  console.log(`Contract Address : ${contractAddress}`);
  console.log(`Deploy Block     : ${deployBlock.toString()}`);
  console.log(`Users File       : ${USERS_PATH}`);
  for (const user of users) {
    console.log(`  - ${user.name.padEnd(7)} : ${user.address}`);
  }
  console.log("\nNext: Start the frontend (`npm run frontend:dev`) and import users.json in the UI.");
}

main().catch((err) => {
  console.error("\nSetup failed:", err.message || err);
  process.exit(1);
});
