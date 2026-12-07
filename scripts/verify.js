const fs = require("fs");
const path = require("path");
const { ethers } = require("ethers");
require("dotenv").config({ path: path.resolve(__dirname, "..", ".env") });

const ACTION_NAMES = ["ISSUE", "TRANSFER", "REDEEM"];
const STATUS_NAMES = ["ACTIVE", "REDEEMED"];

async function main() {
  const uuid = process.argv[2];
  if (!uuid) {
    console.error("Użycie: node scripts/verify.js <uuid>");
    process.exit(1);
  }

  const rpcSecondary = process.env.RPC_SECONDARY;
  const contractAddress = process.env.CONTRACT_ADDRESS;

  if (!rpcSecondary || !contractAddress) {
    throw new Error("Brak RPC_SECONDARY lub CONTRACT_ADDRESS w pliku .env");
  }

  const rootDir = path.resolve(__dirname, "..");
  const abiPath = path.join(rootDir, "frontend", "src", "abi", "AssetRegistry.json");
  const abi = JSON.parse(fs.readFileSync(abiPath, "utf8"));

  const provider = new ethers.JsonRpcProvider(rpcSecondary);
  const network = await provider.getNetwork();
  const latestBlock = await provider.getBlockNumber();
  const contract = new ethers.Contract(contractAddress, abi, provider);

  const recipientsPath = path.join(rootDir, "recipients.json");
  const knownLabels = {};
  if (fs.existsSync(recipientsPath)) {
    const rec = JSON.parse(fs.readFileSync(recipientsPath, "utf8"));
    for (const [name, addr] of Object.entries(rec)) {
      knownLabels[addr.toLowerCase()] = name;
    }
  }

  const formatAddr = (addr) => {
    const label = knownLabels[addr.toLowerCase()];
    return label ? `${addr} (${label})` : addr;
  };

  console.log("============================================================");
  console.log("INDEPENDENT ASSET VERIFICATION (Test T10 - RPC_SECONDARY)");
  console.log("============================================================");
  console.log(`RPC_SECONDARY    : ${rpcSecondary}`);
  console.log(`Chain ID         : ${network.chainId}`);
  console.log(`Latest Block     : ${latestBlock}`);
  console.log(`Contract Address : ${contractAddress}`);
  console.log(`Queried UUID     : ${uuid}`);
  console.log("------------------------------------------------------------");

  const exists = await contract.assetExists(uuid);
  if (!exists) {
    console.log(`Status           : NIE ISTNIEJE w kontrakcie`);
    console.log("============================================================");
    return;
  }

  // Odczyt stanu oraz pełnej historii z kontraktu (1 wywołanie RPC - bez limitów eth_getLogs!)
  const [assetData, history] = await Promise.all([
    contract.getAsset(uuid),
    contract.getAssetHistory(uuid),
  ]);

  const owner = assetData[1];
  const status = STATUS_NAMES[Number(assetData[2])] || "UNKNOWN";

  console.log(`UUID             : ${assetData[0]}`);
  console.log(`Owner            : ${formatAddr(owner)}`);
  console.log(`Status           : ${status}`);
  console.log("------------------------------------------------------------");
  console.log(`Chronological Event History (${history.length} wpisów bezpośrednio z kontraktu):`);

  history.forEach((entry, idx) => {
    const action = ACTION_NAMES[Number(entry.action)] || "UNKNOWN";
    const timeIso = new Date(Number(entry.timestamp) * 1000).toISOString();
    const blockNum = Number(entry.blockNumber);

    if (action === "ISSUE") {
      console.log(`  #${idx + 1} [ISSUE]    uuid=${uuid} | to=${formatAddr(entry.to)} | time=${timeIso} | block=${blockNum}`);
    } else if (action === "TRANSFER") {
      console.log(`  #${idx + 1} [TRANSFER] uuid=${uuid} | from=${formatAddr(entry.from)} -> to=${formatAddr(entry.to)} | time=${timeIso} | block=${blockNum}`);
    } else {
      console.log(`  #${idx + 1} [REDEEM]   uuid=${uuid} | owner=${formatAddr(entry.from)} | time=${timeIso} | block=${blockNum}`);
    }
  });
  console.log("============================================================");
}

main().catch((err) => {
  console.error("Verification failed:", err.message || err);
  process.exit(1);
});