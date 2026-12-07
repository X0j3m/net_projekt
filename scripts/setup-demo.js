const fs = require("fs");
const path = require("path");
const { ethers } = require("ethers");
require("dotenv").config({ path: path.resolve(__dirname, "..", ".env") });

function updateEnvFile(filePath, updates) {
  let content = fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8") : "";
  for (const [key, value] of Object.entries(updates)) {
    const regex = new RegExp(`^${key}=.*$`, "m");
    const line = `${key}=${value}`;
    if (regex.test(content)) {
      content = content.replace(regex, line);
    } else {
      content = content.trimEnd() + (content.length ? "\n" : "") + line + "\n";
    }
  }
  fs.writeFileSync(filePath, content, "utf8");
}

async function main() {
  const rootDir = path.resolve(__dirname, "..");
  const frontendDir = path.join(rootDir, "frontend");
  const rpcPrimary = process.env.RPC_PRIMARY;
  const deployerKey = process.env.DEPLOYER_PRIVATE_KEY;

  if (!rpcPrimary || !deployerKey) {
    throw new Error("Brak RPC_PRIMARY lub DEPLOYER_PRIVATE_KEY w pliku .env");
  }

  const provider = new ethers.JsonRpcProvider(rpcPrimary);
  const network = await provider.getNetwork();
  if (network.chainId !== 11155111n) {
    throw new Error(`Oczekiwano sieci Ethereum Sepolia (Chain ID 11155111), otrzymano ${network.chainId}`);
  }

  const deployer = new ethers.Wallet(deployerKey, provider);
  const balance = await provider.getBalance(deployer.address);

  console.log("============================================================");
  console.log("AssetRegistry Demo Setup (Ethereum Sepolia - Chain ID 11155111)");
  console.log("============================================================");
  console.log(`Admin / Deployer : ${deployer.address}`);
  console.log(`Deployer Balance : ${ethers.formatEther(balance)} ETH`);

  // 1. Wdrożenie świeżego kontraktu
  const artifactPath = path.join(rootDir, "artifacts", "contracts", "AssetRegistry.sol", "AssetRegistry.json");
  if (!fs.existsSync(artifactPath)) {
    throw new Error("Brak skompilowanego kontraktu. Uruchom najpierw: npx hardhat compile");
  }
  const artifact = JSON.parse(fs.readFileSync(artifactPath, "utf8"));

  console.log("\n[1/4] Wdrażanie świeżego kontraktu AssetRegistry na Sepolii...");
  const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, deployer);
  const contract = await factory.deploy();
  console.log(`Tx wdrożenia: ${contract.deploymentTransaction().hash}`);
  await contract.waitForDeployment();

  const contractAddress = await contract.getAddress();
  const deployReceipt = await contract.deploymentTransaction().wait();
  const deployBlock = deployReceipt.blockNumber;

  console.log(`Adres kontraktu : ${contractAddress}`);
  console.log(`Blok wdrożenia  : ${deployBlock}`);

  // 2. Synchronizacja ABI do frontendu
  const abiDir = path.join(frontendDir, "src", "abi");
  fs.mkdirSync(abiDir, { recursive: true });
  fs.writeFileSync(path.join(abiDir, "AssetRegistry.json"), JSON.stringify(artifact.abi, null, 2), "utf8");
  console.log("\n[2/4] Zsynchronizowano ABI -> frontend/src/abi/AssetRegistry.json");

  // 3. Aktualizacja .env oraz frontend/.env
  updateEnvFile(path.join(rootDir, ".env"), {
    CONTRACT_ADDRESS: contractAddress,
    DEPLOY_BLOCK: String(deployBlock),
  });
  updateEnvFile(path.join(frontendDir, ".env"), {
    VITE_RPC_PRIMARY: process.env.RPC_PRIMARY,
    VITE_RPC_SECONDARY: process.env.RPC_SECONDARY,
    VITE_CONTRACT_ADDRESS: contractAddress,
    VITE_DEPLOY_BLOCK: String(deployBlock),
  });
  console.log("[3/4] Zaktualizowano .env oraz frontend/.env");

  // 4. Zasilenie wyłącznie publicznych adresów użytkowników (bez dostępu Admina do ich kluczy prywatnych!)
  console.log("\n[4/4] Zasilanie publicznych adresów użytkowników (Alice, Bob, Charlie)...");
  const recipientsPath = path.join(rootDir, "recipients.json");
  if (!fs.existsSync(recipientsPath)) {
    // Tworzy szablon z dotychczasowymi adresami testowymi, jeśli plik jeszcze nie istnieje
    const defaultRecipients = {
      Alice: "0x946593A695c859faF7dB04bb2C5c337F75A245d0",
      Bob: "0x16D2ACa0ED7A4bdC0667e11895b69e3E28ED5432",
      Charlie: "0x2bFa25be4722c48Ef53aC63831E92F2b31FC39C7",
    };
    fs.writeFileSync(recipientsPath, JSON.stringify(defaultRecipients, null, 2), "utf8");
    console.log("Utworzono plik publicznych adresów: recipients.json (Admin zna wyłącznie adresy publiczne).");
  }

  const recipients = JSON.parse(fs.readFileSync(recipientsPath, "utf8"));
  const minBalance = ethers.parseEther("0.004");
  const fundAmount = ethers.parseEther("0.005");

  for (const [name, address] of Object.entries(recipients)) {
    if (!ethers.isAddress(address)) {
      console.warn(`Pominięto ${name} — nieprawidłowy adres: ${address}`);
      continue;
    }
    const currentBal = await provider.getBalance(address);
    if (currentBal >= minBalance) {
      console.log(`- ${name} (${address}): saldo ${ethers.formatEther(currentBal)} ETH (wystarczające, pominięto przelew)`);
    } else {
      console.log(`- Wysyłanie 0.005 ETH do ${name} (${address})...`);
      const tx = await deployer.sendTransaction({ to: address, value: fundAmount });
      const rcpt = await tx.wait();
      console.log(`  Potwierdzono w bloku ${rcpt.blockNumber}. Tx: ${tx.hash}`);
    }
  }

  console.log("\n============================================================");
  console.log("SETUP ZAKOŃCZONY POMYŚLNIE");
  console.log("============================================================");
  console.log("WAŻNE (R7/T7): Skrypt Administratora nie wygenerował ani nie zapisał żadnych kluczy prywatnych użytkowników.");
  console.log("Każdy użytkownik (Alice, Bob, Charlie) generuje swój klucz lokalnie we własnym profilu przeglądarki / pliku portfela.");
}

main().catch((err) => {
  console.error("\nBłąd setupu:", err.message || err);
  process.exit(1);
});