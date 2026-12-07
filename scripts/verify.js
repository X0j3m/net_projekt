const fs = require("fs");
const path = require("path");
const { ethers } = require("ethers");

const ROOT_DIR = path.resolve(__dirname, "..");
require("dotenv").config({ path: path.join(ROOT_DIR, ".env") });

const FRONTEND_ENV_PATH = path.join(ROOT_DIR, "frontend", ".env");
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
const USERS_PATH = path.join(ROOT_DIR, "users.json");

const STATUS_LABELS = ["ACTIVE", "REDEEMED"];

function readEnvFallback(filePath, key) {
  if (!fs.existsSync(filePath)) return undefined;
  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (trimmed.slice(0, eqIdx).trim() === key) {
      return trimmed.slice(eqIdx + 1).trim();
    }
  }
  return undefined;
}

function loadAbi() {
  if (fs.existsSync(ARTIFACT_PATH)) {
    return JSON.parse(fs.readFileSync(ARTIFACT_PATH, "utf8")).abi;
  }
  if (fs.existsSync(FRONTEND_ABI_PATH)) {
    return JSON.parse(fs.readFileSync(FRONTEND_ABI_PATH, "utf8")).abi;
  }
  throw new Error("Contract ABI not found. Run `npm run compile` first.");
}

function loadAddressLabels() {
  const labels = new Map();
  if (fs.existsSync(USERS_PATH)) {
    try {
      const data = JSON.parse(fs.readFileSync(USERS_PATH, "utf8"));
      if (Array.isArray(data.users)) {
        for (const u of data.users) {
          if (u.address && u.name) {
            labels.set(u.address.toLowerCase(), u.name);
          }
        }
      }
    } catch {
      // Ignore invalid users.json
    }
  }
  return labels;
}

function formatAddr(addr, labels) {
  if (!addr) return "-";
  const label = labels.get(addr.toLowerCase());
  return label ? `${addr} (${label})` : addr;
}

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function queryRangeWithRetry(contract, filter, fromBlock, toBlock, maxRetries = 4) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await contract.queryFilter(filter, fromBlock, toBlock);
    } catch (err) {
      const msg = String(err?.message || err).toLowerCase();
      const isRateLimit =
        msg.includes("429") ||
        msg.includes("-32007") ||
        msg.includes("rate limit") ||
        msg.includes("request limit") ||
        msg.includes("too many requests");
      if (isRateLimit && attempt < maxRetries) {
        await sleep(1000 * (attempt + 1));
        continue;
      }
      throw err;
    }
  }
}

async function queryFilterChunked(contract, filter, fromBlock, toBlock, chunkSize = 5) {
  const step = Math.max(1, Math.floor(chunkSize));
  const startBlock = Math.max(0, Number(fromBlock));
  const endBlock = Number(toBlock);
  if (startBlock > endBlock) return [];

  const totalChunks = Math.ceil((endBlock - startBlock + 1) / step);
  const concurrency = Math.min(3, totalChunks);
  const chunkResults = new Array(totalChunks);
  let nextChunkIndex = 0;

  async function worker() {
    while (nextChunkIndex < totalChunks) {
      const idx = nextChunkIndex++;
      const currentStart = startBlock + idx * step;
      const currentEnd = Math.min(currentStart + step - 1, endBlock);
      chunkResults[idx] = await queryRangeWithRetry(contract, filter, currentStart, currentEnd);
      if (nextChunkIndex < totalChunks) {
        await sleep(200);
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return chunkResults.flat();
}

async function main() {
  const uuid = process.argv[2];
  if (!uuid) {
    console.error("Usage: node scripts/verify.js <uuid> [contractAddress]");
    process.exit(1);
  }

  const rpcSecondary =
    process.env.RPC_SECONDARY || readEnvFallback(FRONTEND_ENV_PATH, "VITE_RPC_SECONDARY");
  const contractAddress =
    process.argv[3] ||
    process.env.CONTRACT_ADDRESS ||
    readEnvFallback(FRONTEND_ENV_PATH, "VITE_CONTRACT_ADDRESS");

  if (!rpcSecondary || rpcSecondary.includes("YOUR_INFURA_KEY")) {
    throw new Error("RPC_SECONDARY is missing or invalid in .env");
  }
  if (!contractAddress || !ethers.isAddress(contractAddress)) {
    throw new Error("CONTRACT_ADDRESS is missing or invalid in .env");
  }

  const provider = new ethers.JsonRpcProvider(rpcSecondary);
  const network = await provider.getNetwork();
  const latestBlock = await provider.getBlockNumber();

  const abi = loadAbi();
  const contract = new ethers.Contract(contractAddress, abi, provider);
  const labels = loadAddressLabels();

  const admin = await contract.admin();
  labels.set(admin.toLowerCase(), "Admin");

  const deployBlockEnv =
    process.env.DEPLOY_BLOCK || readEnvFallback(FRONTEND_ENV_PATH, "VITE_DEPLOY_BLOCK");
  let deployBlock = deployBlockEnv ? Number(deployBlockEnv) : 0;
  try {
    const onChainDeployBlock = await contract.deployBlock();
    deployBlock = Number(onChainDeployBlock);
  } catch {
    // Fallback to env deploy block
  }

  console.log("============================================================");
  console.log("INDEPENDENT ASSET VERIFICATION (Test T10 - RPC_SECONDARY)");
  console.log("============================================================");
  console.log(`RPC_SECONDARY    : ${rpcSecondary}`);
  console.log(`Chain ID         : ${network.chainId.toString()}`);
  console.log(`Latest Block     : ${latestBlock}`);
  console.log(`Contract Address : ${contractAddress}`);
  console.log(`Deploy Block     : ${deployBlock}`);
  console.log(`Queried UUID     : ${uuid}`);
  console.log("------------------------------------------------------------");

  const exists = await contract.assetExists(uuid);
  if (!exists) {
    console.log(`Asset "${uuid}" DOES NOT EXIST on chain (at block ${latestBlock}).`);
    process.exit(0);
  }

  const [assetUuid, owner, statusCode] = await contract.getAsset(uuid);
  const statusText = STATUS_LABELS[Number(statusCode)] || `UNKNOWN(${statusCode})`;

  console.log(`UUID             : ${assetUuid}`);
  console.log(`Owner            : ${formatAddr(owner, labels)}`);
  console.log(`Status           : ${statusText}`);
  console.log("------------------------------------------------------------");
  console.log("Chronological Event History:");

  const issuedLogs = await queryFilterChunked(
    contract,
    contract.filters.AssetIssued(),
    deployBlock,
    latestBlock
  );
  const transferredLogs = await queryFilterChunked(
    contract,
    contract.filters.AssetTransferred(),
    deployBlock,
    latestBlock
  );
  const redeemedLogs = await queryFilterChunked(
    contract,
    contract.filters.AssetRedeemed(),
    deployBlock,
    latestBlock
  );

  const events = [...issuedLogs, ...transferredLogs, ...redeemedLogs]
    .filter((log) => log.args && log.args.uuid === uuid)
    .sort((a, b) => {
      if (a.blockNumber !== b.blockNumber) return a.blockNumber - b.blockNumber;
      if (a.transactionIndex !== b.transactionIndex) {
        return a.transactionIndex - b.transactionIndex;
      }
      return a.index - b.index;
    });

  if (events.length === 0) {
    console.log("  No events found.");
  } else {
    events.forEach((ev, idx) => {
      const name = ev.fragment.name;
      const ts = Number(ev.args.timestamp);
      const iso = new Date(ts * 1000).toISOString();
      if (name === "AssetIssued") {
        console.log(
          `  #${idx + 1} [ISSUE]    uuid=${ev.args.uuid} | to=${formatAddr(ev.args.to, labels)} | time=${iso} | block=${ev.blockNumber} | txHash=${ev.transactionHash}`
        );
      } else if (name === "AssetTransferred") {
        console.log(
          `  #${idx + 1} [TRANSFER] uuid=${ev.args.uuid} | from=${formatAddr(ev.args.from, labels)} -> to=${formatAddr(ev.args.to, labels)} | time=${iso} | block=${ev.blockNumber} | txHash=${ev.transactionHash}`
        );
      } else if (name === "AssetRedeemed") {
        console.log(
          `  #${idx + 1} [REDEEM]   uuid=${ev.args.uuid} | owner=${formatAddr(ev.args.owner, labels)} | time=${iso} | block=${ev.blockNumber} | txHash=${ev.transactionHash}`
        );
      }
    });
  }
  console.log("============================================================");
}

main().catch((err) => {
  console.error("Verification failed:", err.message || err);
  process.exit(1);
});
