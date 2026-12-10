/**
 * R7: each user generates THEIR OWN key pair locally.
 *
 *   node scripts/keygen.js alice      (or: npm run keygen -- alice)
 *
 * Writes:
 *   keys/<name>.json   - private key file, kept only by this user (never committed, never
 *                        read by the admin scripts)
 *   addresses.json     - PUBLIC addresses only; this is the only thing the admin's
 *                        setup script (setup-demo.js) reads, e.g. to fund the accounts.
 */
const fs = require("fs");
const path = require("path");
const { ethers } = require("ethers");

const ROOT_DIR = path.resolve(__dirname, "..");
const KEYS_DIR = path.join(ROOT_DIR, "keys");
const ADDRESSES_PATH = path.join(ROOT_DIR, "addresses.json");
const ALLOWED = ["Alice", "Bob", "Charlie"];

function main() {
  const rawName = process.argv[2];
  const force = process.argv.includes("--force");
  const name = ALLOWED.find((n) => n.toLowerCase() === String(rawName || "").toLowerCase());
  if (!name) {
    console.error(`Usage: node scripts/keygen.js <${ALLOWED.join("|").toLowerCase()}> [--force]`);
    process.exit(1);
  }

  const keyPath = path.join(KEYS_DIR, `${name.toLowerCase()}.json`);
  if (fs.existsSync(keyPath) && !force) {
    const existing = JSON.parse(fs.readFileSync(keyPath, "utf8"));
    console.error(
      `Key file ${keyPath} already exists (address ${existing.address}).\n` +
        "Use --force to generate a NEW key (funds on the old address will no longer be usable)."
    );
    process.exit(1);
  }

  const wallet = ethers.Wallet.createRandom();
  fs.mkdirSync(KEYS_DIR, { recursive: true });
  fs.writeFileSync(
    keyPath,
    JSON.stringify(
      { name, address: wallet.address, privateKey: wallet.privateKey, createdAt: new Date().toISOString() },
      null,
      2
    ) + "\n",
    { encoding: "utf8", mode: 0o600 }
  );

  const addresses = fs.existsSync(ADDRESSES_PATH)
    ? JSON.parse(fs.readFileSync(ADDRESSES_PATH, "utf8"))
    : {};
  addresses[name] = wallet.address;
  fs.writeFileSync(ADDRESSES_PATH, JSON.stringify(addresses, null, 2) + "\n", "utf8");

  console.log(`Generated key for ${name}`);
  console.log(`  Address (public)  : ${wallet.address}  -> saved to addresses.json`);
  console.log(`  Private key file  : ${keyPath}  (keep it to yourself, load it in the UI)`);
}

main();

