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
const ADDRESSES_PATH = path.join(ROOT_DIR, "addresses.json");

const STATUS_LABELS = ["ACTIVE", "REDEEMED"];
const OP_TYPES = ["ISSUE", "TRANSFER", "REDEEM"];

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
  if (fs.existsSync(ADDRESSES_PATH)) {
    try {
      const data = JSON.parse(fs.readFileSync(ADDRESSES_PATH, "utf8"));
      for (const [name, address] of Object.entries(data)) {
        if (typeof address === "string") labels.set(address.toLowerCase(), name);
      }
    } catch {
      // Ignore invalid addresses.json
    }
  }
  return labels;
}

function formatAddr(addr, labels) {
  if (!addr) return "-";
  const label = labels.get(addr.toLowerCase());
  return label ? `${addr} (${label})` : addr;
}

function parseArgs(argv) {
  const args = { positional: [], rpc: "secondary" };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--rpc") args.rpc = argv[++i];
    else if (argv[i].startsWith("--rpc=")) args.rpc = argv[i].slice(6);
    else args.positional.push(argv[i]);
  }
  return args;
}

function resolveRpc(choice) {
  const primary = process.env.RPC_PRIMARY || readEnvFallback(FRONTEND_ENV_PATH, "VITE_RPC_PRIMARY");
  const secondary =
    process.env.RPC_SECONDARY || readEnvFallback(FRONTEND_ENV_PATH, "VITE_RPC_SECONDARY");
  if (!choice || choice === "secondary") return { label: "RPC_SECONDARY", url: secondary };
  if (choice === "primary") return { label: "RPC_PRIMARY", url: primary };
  return { label: "custom RPC", url: choice };
}

async function readState(contract, uuid, blockTag) {
  const overrides = blockTag !== undefined ? { blockTag } : {};
  const exists = await contract.assetExists(uuid, overrides);
  if (!exists) return { exists: false };
  const [, owner, statusCode] = await contract.getAsset(uuid, overrides);
  return { exists: true, owner, status: STATUS_LABELS[Number(statusCode)] || `UNKNOWN(${statusCode})` };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const uuid = args.positional[0];
  if (!uuid) {
    console.error(
      "Usage: node scripts/verify.js <uuid> [contractAddress] [--rpc primary|secondary|<url>]"
    );
    process.exit(1);
  }

  const rpc = resolveRpc(args.rpc);
  const contractAddress =
    args.positional[1] ||
    process.env.CONTRACT_ADDRESS ||
    readEnvFallback(FRONTEND_ENV_PATH, "VITE_CONTRACT_ADDRESS");

  if (!rpc.url || rpc.url.includes("YOUR_")) {
    throw new Error(`${rpc.label} is missing or invalid (.env or --rpc <url>)`);
  }
  if (!contractAddress || !ethers.isAddress(contractAddress)) {
    throw new Error("CONTRACT_ADDRESS is missing or invalid in .env");
  }

  const provider = new ethers.JsonRpcProvider(rpc.url);
  const [network, latestBlock, finalizedBlock] = await Promise.all([
    provider.getNetwork(),
    provider.getBlockNumber(),
    provider.getBlock("finalized").catch(() => null),
  ]);

  const abi = loadAbi();
  const contract = new ethers.Contract(contractAddress, abi, provider);
  const labels = loadAddressLabels();
  const admin = await contract.admin();
  labels.set(admin.toLowerCase(), "Admin");

  console.log("============================================================");
  console.log("INDEPENDENT ASSET VERIFICATION (direct RPC read, no frontend)");
  console.log("============================================================");
  console.log(`RPC              : ${rpc.label} (${rpc.url})`);
  console.log(`Chain ID         : ${network.chainId.toString()}`);
  console.log(`Latest Block     : ${latestBlock}`);
  if (finalizedBlock) {
    console.log(`Finalized Block  : ${finalizedBlock.number} (hash ${finalizedBlock.hash})`);
  }
  console.log(`Contract Address : ${contractAddress}`);
  console.log(`Queried UUID     : ${uuid}`);
  console.log("------------------------------------------------------------");

  const latest = await readState(contract, uuid);
  if (!latest.exists) {
    console.log(`Asset "${uuid}" DOES NOT EXIST on chain (at block ${latestBlock}).`);
    process.exit(0);
  }
  console.log(`Owner  (latest)    : ${formatAddr(latest.owner, labels)}`);
  console.log(`Status (latest)    : ${latest.status}`);

  if (finalizedBlock) {
    let fin;
    try {
      fin = await readState(contract, uuid, finalizedBlock.number);
    } catch {
      fin = { exists: false };
    }
    if (fin.exists) {
      console.log(`Owner  (finalized) : ${formatAddr(fin.owner, labels)}`);
      console.log(`Status (finalized) : ${fin.status}`);
    } else {
      console.log("Finalized state    : asset not yet included in a finalized block");
    }
  }

  console.log("------------------------------------------------------------");
  console.log("Chronological operation history (on-chain getHistory):");

  const ops = await contract.getHistory(uuid);
  const txHashes = new Map();
  const blocks = [...new Set(ops.map((op) => Number(op.blockNumber)))];
  for (const blockNumber of blocks) {
    try {
      const logs = await provider.getLogs({
        address: contractAddress,
        topics: [null, ethers.id(uuid)],
        fromBlock: blockNumber,
        toBlock: blockNumber,
      });
      for (const log of logs) {
        const parsed = contract.interface.parseLog(log);
        if (parsed) txHashes.set(String(parsed.args.opId), log.transactionHash);
      }
    } catch {
      // txHash is supplementary
    }
  }

  if (ops.length === 0) {
    console.log("  No operations found.");
  }
  ops.forEach((op, idx) => {
    const type = OP_TYPES[Number(op.opType)] || "UNKNOWN";
    const from = op.from === ethers.ZeroAddress ? "-" : formatAddr(op.from, labels);
    const to = op.to === ethers.ZeroAddress ? "-" : formatAddr(op.to, labels);
    const iso = new Date(Number(op.timestamp) * 1000).toISOString();
    const txHash = txHashes.get(op.opId.toString()) || "-";
    console.log(
      `  #${idx + 1} [${type.padEnd(8)}] opId=${op.opId} | uuid=${uuid} | from=${from} | to=${to} | block=${op.blockNumber} | time=${iso} | txHash=${txHash}`
    );
  });
  console.log("============================================================");
}

main().catch((err) => {
  console.error("Verification failed:", err.message || err);
  process.exit(1);
});

