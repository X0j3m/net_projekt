import { ethers } from "ethers";
import { RoleName, StoredUserWallet } from "../types";

const ADMIN_KEY_STORAGE = "asset_registry_admin_pk_v2";
const USER_WALLETS_STORAGE = "asset_registry_user_wallets_v2";
const PUBLIC_DIRECTORY_STORAGE = "asset_registry_public_dir_v2";

// Domyślne publiczne adresy z recipients.json (Admin zna wyłącznie adresy publiczne, nigdy klucze!)
const DEFAULT_PUBLIC_DIRECTORY: Record<Exclude<RoleName, "Admin">, string> = {
  Alice: "0x946593A695c859faF7dB04bb2C5c337F75A245d0",
  Bob: "0x16D2ACa0ED7A4bdC0667e11895b69e3E28ED5432",
  Charlie: "0x2bFa25be4722c48Ef53aC63831E92F2b31FC39C7",
};

export function getAdminPrivateKey(): string {
  return localStorage.getItem(ADMIN_KEY_STORAGE) || "";
}

export function setAdminPrivateKey(pk: string): void {
  const trimmed = pk.trim();
  if (!trimmed) {
    localStorage.removeItem(ADMIN_KEY_STORAGE);
  } else {
    localStorage.setItem(ADMIN_KEY_STORAGE, trimmed);
  }
}

export function getStoredUserWallets(): Partial<Record<Exclude<RoleName, "Admin">, StoredUserWallet>> {
  try {
    const raw = localStorage.getItem(USER_WALLETS_STORAGE);
    if (!raw) return {};
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

export function saveSingleUserWallet(wallet: StoredUserWallet): void {
  const current = getStoredUserWallets();
  current[wallet.name] = wallet;
  localStorage.setItem(USER_WALLETS_STORAGE, JSON.stringify(current));
  savePublicAddress(wallet.name, wallet.address);
}

export function removeUserWallet(name: Exclude<RoleName, "Admin">): void {
  const current = getStoredUserWallets();
  delete current[name];
  localStorage.setItem(USER_WALLETS_STORAGE, JSON.stringify(current));
}

export function generateLocalUserWallet(name: Exclude<RoleName, "Admin">): StoredUserWallet {
  const randomWallet = ethers.Wallet.createRandom();
  const entry: StoredUserWallet = {
    name,
    address: randomWallet.address,
    privateKey: randomWallet.privateKey,
  };
  saveSingleUserWallet(entry);
  return entry;
}

export function getPublicDirectory(): Record<Exclude<RoleName, "Admin">, string> {
  try {
    const raw = localStorage.getItem(PUBLIC_DIRECTORY_STORAGE);
    const saved = raw ? JSON.parse(raw) : {};
    return { ...DEFAULT_PUBLIC_DIRECTORY, ...saved };
  } catch {
    return { ...DEFAULT_PUBLIC_DIRECTORY };
  }
}

export function savePublicAddress(name: Exclude<RoleName, "Admin">, address: string): void {
  if (!ethers.isAddress(address)) return;
  const dir = getPublicDirectory();
  dir[name] = ethers.getAddress(address);
  localStorage.setItem(PUBLIC_DIRECTORY_STORAGE, JSON.stringify(dir));
}

export function clearAllLocalStorageKeys(): void {
  localStorage.removeItem(ADMIN_KEY_STORAGE);
  localStorage.removeItem(USER_WALLETS_STORAGE);
}

export function inspectLocalStorageSecuritySnapshot(): string {
  const adminPk = getAdminPrivateKey();
  const userWallets = getStoredUserWallets();
  const userNamesWithKeys = Object.keys(userWallets);

  return JSON.stringify(
    {
      adminPrivateKeyPresent: Boolean(adminPk),
      adminPrivateKeyPreview: adminPk ? `${adminPk.slice(0, 10)}...${adminPk.slice(-6)}` : null,
      userPrivateKeysStoredInThisBrowser: userNamesWithKeys,
      securityAssertionT7:
        userNamesWithKeys.length === 0
          ? "POTWIERDZONE (R7/T7): W tej instancji przeglądarki (Admin) nie ma ŻADNYCH kluczy prywatnych Alice, Boba ani Charliego."
          : `UWAGA: W tej przeglądarce załadowano lokalne klucze użytkowników: ${userNamesWithKeys.join(", ")}. Aby pokazać izolację Admina (T7), użyj osobnego profilu/okna Incognito dla użytkowników.`,
      rawStorageEntries: {
        [ADMIN_KEY_STORAGE]: adminPk ? "[STORED]" : "[EMPTY]",
        [USER_WALLETS_STORAGE]: userWallets,
      },
    },
    null,
    2
  );
}