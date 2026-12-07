import { ethers } from "ethers";
import type { LocalUser, NetworkConfig } from "../types";

export const USERS_STORAGE_KEY = "asset_registry_users_v1";
export const ADMIN_KEY_STORAGE_KEY = "asset_registry_admin_key_v1";
export const CONFIG_OVERRIDE_STORAGE_KEY = "asset_registry_config_override_v1";

export function loadUsersFromStorage(): LocalUser[] {
  try {
    const raw = localStorage.getItem(USERS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter(
        (u) => u && typeof u.name === "string" && typeof u.address === "string" && typeof u.privateKey === "string"
      );
    }
    if (parsed && Array.isArray(parsed.users)) {
      return parsed.users;
    }
    return [];
  } catch {
    return [];
  }
}

export function saveUsersToStorage(users: LocalUser[]): void {
  localStorage.setItem(USERS_STORAGE_KEY, JSON.stringify(users));
}

export function generateLocalUsers(): LocalUser[] {
  const names: Array<"Alice" | "Bob" | "Charlie"> = ["Alice", "Bob", "Charlie"];
  const generated = names.map((name) => {
    const wallet = ethers.Wallet.createRandom();
    return {
      name,
      address: wallet.address,
      privateKey: wallet.privateKey,
    };
  });
  saveUsersToStorage(generated);
  return generated;
}

export function parseUsersJsonFile(jsonText: string): LocalUser[] {
  const parsed = JSON.parse(jsonText);
  const list = Array.isArray(parsed) ? parsed : parsed?.users;
  if (!Array.isArray(list)) {
    throw new Error("Nieprawidłowy format pliku users.json (oczekiwano tablicy users).");
  }
  const normalized: LocalUser[] = list.map((item) => {
    if (!item.name || !item.privateKey) {
      throw new Error("Każdy użytkownik w users.json musi posiadać pola name oraz privateKey.");
    }
    const wallet = new ethers.Wallet(item.privateKey);
    return {
      name: item.name,
      address: wallet.address,
      privateKey: wallet.privateKey,
    };
  });
  return normalized;
}

export function loadAdminKeyFromStorage(): string {
  return localStorage.getItem(ADMIN_KEY_STORAGE_KEY) || "";
}

export function saveAdminKeyToStorage(key: string): void {
  if (!key.trim()) {
    localStorage.removeItem(ADMIN_KEY_STORAGE_KEY);
  } else {
    localStorage.setItem(ADMIN_KEY_STORAGE_KEY, key.trim());
  }
}

export function getDefaultConfig(): NetworkConfig {
  return {
    rpcPrimary: import.meta.env.VITE_RPC_PRIMARY || "",
    rpcSecondary: import.meta.env.VITE_RPC_SECONDARY || "",
    contractAddress: import.meta.env.VITE_CONTRACT_ADDRESS || "",
    deployBlock: Number(import.meta.env.VITE_DEPLOY_BLOCK || "0") || 0,
    chainId: Number(import.meta.env.VITE_CHAIN_ID || "11155111") || 11155111,
  };
}

export function loadNetworkConfig(): NetworkConfig {
  const base = getDefaultConfig();
  try {
    const raw = localStorage.getItem(CONFIG_OVERRIDE_STORAGE_KEY);
    if (!raw) return base;
    const override = JSON.parse(raw);
    return {
      rpcPrimary: override.rpcPrimary || base.rpcPrimary,
      rpcSecondary: override.rpcSecondary || base.rpcSecondary,
      contractAddress: override.contractAddress || base.contractAddress,
      deployBlock:
        typeof override.deployBlock === "number" ? override.deployBlock : base.deployBlock,
      chainId: typeof override.chainId === "number" ? override.chainId : base.chainId,
    };
  } catch {
    return base;
  }
}

export function saveNetworkConfigOverride(config: NetworkConfig): void {
  localStorage.setItem(CONFIG_OVERRIDE_STORAGE_KEY, JSON.stringify(config));
}

export function clearNetworkConfigOverride(): void {
  localStorage.removeItem(CONFIG_OVERRIDE_STORAGE_KEY);
}
