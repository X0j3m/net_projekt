import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ethers } from "ethers";
import {
  ASSET_REGISTRY_ABI,
  buildUnsignedTransferRawTx,
  createProvider,
  detectReplay,
  executeConflictPair,
  isRpcConnectivityError,
  markRpcUnhealthy,
  parseEthersError,
  prepareConflictTransactions,
  readAllContractAssets,
  readAssetAndHistory,
  readAssetSnapshotFromRpc,
  refreshConflictReceipts,
  resolveActiveRpc,
  signRawTransferTx,
} from "./lib/blockchain";
import {
  clearNetworkConfigOverride,
  generateLocalUsers,
  loadAdminKeyFromStorage,
  loadNetworkConfig,
  loadUsersFromStorage,
  mergeUsers,
  parseUserKeyFile,
  saveAdminKeyToStorage,
  saveNetworkConfigOverride,
  saveUsersToStorage,
  ADMIN_KEY_STORAGE_KEY,
  USERS_STORAGE_KEY,
} from "./lib/storage";
import type {
  AssetHistoryEvent,
  AssetState,
  ConflictExecutionResult,
  ConflictPreparedPair,
  LocalUser,
  MultiRpcSnapshot,
  NetworkConfig,
  OperationResult,
  RegistryAssetItem,
  RoleName,
} from "./types";

function shortenAddr(addr: string) {
  if (!addr || addr.length < 12) return addr;
  return `${addr.slice(0, 8)}...${addr.slice(-6)}`;
}

export default function App() {
  const [config, setConfig] = useState<NetworkConfig>(() => loadNetworkConfig());
  const [showConfigEditor, setShowConfigEditor] = useState(false);

  const [users, setUsers] = useState<LocalUser[]>(() => loadUsersFromStorage());
  const [adminKey, setAdminKey] = useState<string>(() => loadAdminKeyFromStorage());
  const [activeRole, setActiveRole] = useState<RoleName>("Admin");
  const [showLocalStorageModal, setShowLocalStorageModal] = useState(false);

  const [simulateOutage, setSimulateOutage] = useState(false);
  const [activeRpcLabel, setActiveRpcLabel] = useState<string>("RPC #1 (Primary)");
  const [activeRpcFailover, setActiveRpcFailover] = useState(false);
  const [balances, setBalances] = useState<Record<string, string>>({});
  const [adminAddressOnChain, setAdminAddressOnChain] = useState<string>("");

  const [busy, setBusy] = useState(false);
  const [lastResult, setLastResult] = useState<OperationResult | null>(null);

  // Main asset operations state (R1-R6)
  const [issueUuid, setIssueUuid] = useState("A1");
  const [issueTo, setIssueTo] = useState("");
  const [transferUuid, setTransferUuid] = useState("A1");
  const [transferTo, setTransferTo] = useState("");
  const [redeemUuid, setRedeemUuid] = useState("A1");

  // Asset lookup & history state (R2, R9, T11)
  const [lookupUuid, setLookupUuid] = useState("A1");
  const [assetState, setAssetState] = useState<AssetState | null>(null);
  const [assetHistory, setAssetHistory] = useState<AssetHistoryEvent[]>([]);
  const [allUuids, setAllUuids] = useState<string[]>([]);
  const [multiRpcSnapshots, setMultiRpcSnapshots] = useState<MultiRpcSnapshot[] | null>(null);

  // All assets & user balance overview
  const [allAssets, setAllAssets] = useState<RegistryAssetItem[]>([]);
  const [allAssetsMeta, setAllAssetsMeta] = useState<{
    blockNumber: number;
    rpcSource: string;
  } | null>(null);
  const [allAssetsLoading, setAllAssetsLoading] = useState(false);
  const [allAssetsError, setAllAssetsError] = useState<string | null>(null);

  // Low-level tests state (T7, T8, T13, T14)
  const [t7Uuid, setT7Uuid] = useState("A2");
  const [t7Recipient, setT7Recipient] = useState("");
  const [t7OtherSigner, setT7OtherSigner] = useState<"Bob" | "Charlie">("Charlie");

  const [rawUuid, setRawUuid] = useState("A2");
  const [rawRecipient, setRawRecipient] = useState("");
  const [rawTxHex, setRawTxHex] = useState("");
  const [rawTxMeta, setRawTxMeta] = useState<{ nonce: number; txHash: string; from: string } | null>(
    null
  );

  const [conflictUuid, setConflictUuid] = useState("A5");
  const [conflictPair, setConflictPair] = useState<ConflictPreparedPair | null>(null);
  const [conflictResult, setConflictResult] = useState<ConflictExecutionResult | null>(null);

  const adminWalletAddress = useMemo(() => {
    try {
      if (adminKey && /^0x[0-9a-fA-F]{64}$/.test(adminKey.trim())) {
        return new ethers.Wallet(adminKey.trim()).address;
      }
    } catch {
      // ignore invalid key
    }
    return adminAddressOnChain || "";
  }, [adminKey, adminAddressOnChain]);

  const userMap = useMemo(() => {
    const map: Record<string, LocalUser> = {};
    for (const u of users) {
      map[u.name] = u;
    }
    return map;
  }, [users]);

  // Default recipient selections once users are loaded
  useEffect(() => {
    if (userMap.Alice && !issueTo) setIssueTo(userMap.Alice.address);
    if (userMap.Bob && !transferTo) setTransferTo(userMap.Bob.address);
    if (userMap.Bob && !t7Recipient) setT7Recipient(userMap.Bob.address);
    if (userMap.Bob && !rawRecipient) setRawRecipient(userMap.Bob.address);
  }, [userMap, issueTo, transferTo, t7Recipient, rawRecipient]);

  const addressLabel = useCallback(
    (addr: string | null) => {
      if (!addr) return "-";
      const lower = addr.toLowerCase();
      if (adminWalletAddress && lower === adminWalletAddress.toLowerCase()) {
        return `${addr} (Admin)`;
      }
      const found = users.find((u) => u.address.toLowerCase() === lower);
      return found ? `${addr} (${found.name})` : addr;
    },
    [users, adminWalletAddress]
  );

  const ownerWithShortAddr = useCallback(
    (addr: string) => {
      if (!addr) return "-";
      const lower = addr.toLowerCase();
      const short = shortenAddr(addr);
      if (adminWalletAddress && lower === adminWalletAddress.toLowerCase()) {
        return `Admin (${short})`;
      }
      const found = users.find((u) => u.address.toLowerCase() === lower);
      return found ? `${found.name} (${short})` : `Nieznany (${short})`;
    },
    [users, adminWalletAddress]
  );

  const userAssetBalances = useMemo(() => {
    const targets: Array<"Alice" | "Bob" | "Charlie"> = ["Alice", "Bob", "Charlie"];
    return targets.map((name) => {
      const user = userMap[name];
      const addrLower = user?.address?.toLowerCase() || "";
      const owned = addrLower
        ? allAssets.filter((asset) => asset.owner.toLowerCase() === addrLower)
        : [];
      const activeCount = owned.filter((asset) => asset.status === "ACTIVE").length;
      return {
        name,
        address: user?.address || "",
        totalCount: owned.length,
        activeCount,
      };
    });
  }, [userMap, allAssets]);

  const getActivePrivateKey = useCallback((): string => {
    if (activeRole === "Admin") {
      if (!adminKey.trim()) {
        throw new Error("Brak klucza prywatnego Admina w localStorage. Wprowadź klucz w panelu Admina.");
      }
      return adminKey.trim();
    }
    const u = userMap[activeRole];
    if (!u) {
      throw new Error(`Brak klucza dla ${activeRole}. Wczytaj users.json lub wygeneruj użytkowników.`);
    }
    return u.privateKey;
  }, [activeRole, adminKey, userMap]);

  const recordResult = (res: Omit<OperationResult, "timestamp">) => {
    setLastResult({
      ...res,
      timestamp: new Date().toLocaleTimeString("pl-PL"),
    });
  };

  const refreshBalances = useCallback(async () => {
    try {
      const rpcInfo = await resolveActiveRpc(config, simulateOutage);
      const provider = createProvider(rpcInfo.url, config.chainId);
      const entries: Array<[string, string]> = [];
      if (adminWalletAddress) entries.push(["Admin", adminWalletAddress]);
      for (const u of users) entries.push([u.name, u.address]);

      const fetched = await Promise.all(
        entries.map(async ([role, addr]) => {
          try {
            const bal = await provider.getBalance(addr);
            return [role, Number(ethers.formatEther(bal)).toFixed(5)] as const;
          } catch {
            return [role, "err"] as const;
          }
        })
      );
      setBalances(Object.fromEntries(fetched));
    } catch {
      // ignore if RPC unconfigured
    }
  }, [config, simulateOutage, users, adminWalletAddress]);

  const handleLookupAsset = useCallback(
    async (targetUuid?: string) => {
      const id = (targetUuid ?? lookupUuid).trim();
      if (!id) return;
      if (!config.contractAddress) {
        recordResult({
          status: "REJECTED / FAILED",
          action: "Odczyt aktywa",
          message: "Brak adresu kontraktu (CONTRACT_ADDRESS). Uruchom najpierw scripts/setup-demo.js.",
        });
        return;
      }
      setBusy(true);
      try {
        const data = await readAssetAndHistory(config, id, simulateOutage);
        setAssetState(data.state);
        setAssetHistory(data.history);
        setAllUuids(data.allUuids);
        setAdminAddressOnChain(data.adminAddress);
        setLookupUuid(id);
      } catch (err) {
        recordResult({
          status: "REJECTED / FAILED",
          action: `Odczyt aktywa (${id})`,
          message: parseEthersError(err),
        });
      } finally {
        setBusy(false);
      }
    },
    [config, lookupUuid, simulateOutage]
  );

  const refreshAllAssets = useCallback(async () => {
    if (!config.contractAddress) {
      setAllAssets([]);
      setAllAssetsMeta(null);
      setAllAssetsError("Brak adresu kontraktu (CONTRACT_ADDRESS).");
      return;
    }
    setAllAssetsLoading(true);
    setAllAssetsError(null);
    try {
      const snapshot = await readAllContractAssets(config, simulateOutage);
      setAllAssets(snapshot.assets);
      setAllAssetsMeta({
        blockNumber: snapshot.blockNumber,
        rpcSource: snapshot.rpcSource,
      });
      setAllUuids(snapshot.assets.map((a) => a.uuid));
    } catch (err) {
      setAllAssetsError(parseEthersError(err));
    } finally {
      setAllAssetsLoading(false);
    }
  }, [config, simulateOutage]);

  useEffect(() => {
    refreshBalances();
  }, [refreshBalances]);

  // R12: live indicator of the RPC endpoint currently used (manual simulation or automatic failover)
  useEffect(() => {
    let cancelled = false;
    const check = async () => {
      try {
        const info = await resolveActiveRpc(config, simulateOutage);
        if (!cancelled) {
          setActiveRpcLabel(info.label);
          setActiveRpcFailover(info.failover);
        }
      } catch (err) {
        if (!cancelled) {
          setActiveRpcLabel(`Brak dostępnego RPC: ${parseEthersError(err)}`);
          setActiveRpcFailover(true);
        }
      }
    };
    check();
    const id = setInterval(check, 15000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [config, simulateOutage]);

  useEffect(() => {
    if (config.contractAddress && (config.rpcPrimary || config.rpcSecondary)) {
      handleLookupAsset("A1");
      refreshAllAssets();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config.contractAddress, simulateOutage]);

  const executeContractWrite = async (
    actionLabel: string,
    uuidForRefresh: string,
    invoke: (contract: ethers.Contract) => Promise<ethers.ContractTransactionResponse>
  ) => {
    setBusy(true);
    let rpcLabel = "";
    try {
      if (!config.contractAddress) {
        throw new Error("Brak adresu kontraktu. Uruchom scripts/setup-demo.js.");
      }
      const pk = getActivePrivateKey();

      // R12: if the selected RPC fails before the transaction is broadcast,
      // mark it unavailable and retry once through the other independent RPC.
      let tx: ethers.ContractTransactionResponse | null = null;
      for (let attempt = 0; attempt < 2 && !tx; attempt++) {
        const rpcInfo = await resolveActiveRpc(config, simulateOutage);
        rpcLabel = `${rpcInfo.label} (${rpcInfo.url})`;
        const provider = createProvider(rpcInfo.url, config.chainId);
        const wallet = new ethers.Wallet(pk, provider);
        const contract = new ethers.Contract(config.contractAddress, ASSET_REGISTRY_ABI, wallet);
        try {
          tx = await invoke(contract);
        } catch (err) {
          if (attempt === 0 && isRpcConnectivityError(err)) {
            markRpcUnhealthy(rpcInfo.url);
            continue;
          }
          throw err;
        }
      }
      if (!tx) throw new Error("Nie udało się wysłać transakcji przez żaden punkt RPC.");
      const receipt = await tx.wait();
      if (!receipt || receipt.status !== 1) {
        recordResult({
          status: "REJECTED / FAILED",
          action: actionLabel,
          message: "Transakcja została odrzucona na blockchainie (status=0).",
          txHash: tx.hash,
          blockNumber: receipt?.blockNumber,
          rpcUsed: rpcLabel,
        });
      } else {
        recordResult({
          status: "SUCCESS",
          action: actionLabel,
          message: `Operacja potwierdzona przez sieć Sepolia (wykonawca: ${activeRole}).`,
          txHash: tx.hash,
          blockNumber: receipt.blockNumber,
          rpcUsed: rpcLabel,
        });
      }
      await refreshBalances();
      await refreshAllAssets();
      if (uuidForRefresh) {
        await handleLookupAsset(uuidForRefresh);
      }
    } catch (err) {
      recordResult({
        status: "REJECTED / FAILED",
        action: actionLabel,
        message: parseEthersError(err),
        rpcUsed: rpcLabel || undefined,
      });
      if (uuidForRefresh) {
        await handleLookupAsset(uuidForRefresh);
      }
    } finally {
      setBusy(false);
    }
  };

  // R7: each user loads ONLY their own key file (keys/<name>.json generated by `npm run keygen`)
  const handleImportUsersFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    if (files.length === 0) return;
    try {
      const imported: LocalUser[] = [];
      for (const file of files) {
        imported.push(parseUserKeyFile(await file.text()));
      }
      const merged = mergeUsers(users, imported);
      saveUsersToStorage(merged);
      setUsers(merged);
      recordResult({
        status: "SUCCESS",
        action: "Import kluczy użytkowników",
        message: `Wczytano klucz(e): ${imported.map((u) => u.name).join(", ")} (przechowywane wyłącznie lokalnie w przeglądarce).`,
      });
    } catch (err) {
      recordResult({
        status: "REJECTED / FAILED",
        action: "Import kluczy użytkowników",
        message: parseEthersError(err),
      });
    } finally {
      e.target.value = "";
    }
  };

  const handleGenerateLocalUsers = () => {
    const generated = generateLocalUsers();
    setUsers(generated);
    recordResult({
      status: "SUCCESS",
      action: "Generowanie lokalnych użytkowników",
      message: "Wygenerowano nowe pary kluczy dla Alice, Bob, Charlie w localStorage (pamiętaj o zasileniu ich ETH na Sepolii!).",
    });
  };

  const handleCompareBothRpcs = async () => {
    const id = lookupUuid.trim();
    if (!id || !config.contractAddress) return;
    setBusy(true);
    try {
      const [primary, secondary] = await Promise.all([
        simulateOutage
          ? Promise.resolve<MultiRpcSnapshot>({
              sourceLabel: "RPC #1 (Primary)",
              rpcUrl: config.rpcPrimary,
              ok: false,
              error: "Symulacja awarii RPC #1 jest włączona (połączenie zablokowane).",
            })
          : readAssetSnapshotFromRpc(
              config.rpcPrimary,
              "RPC #1 (Primary)",
              config.contractAddress,
              id,
              config.chainId
            ),
        readAssetSnapshotFromRpc(
          config.rpcSecondary,
          "RPC #2 (Secondary)",
          config.contractAddress,
          id,
          config.chainId
        ),
      ]);
      setMultiRpcSnapshots([primary, secondary]);
    } finally {
      setBusy(false);
    }
  };

  // T7: Unauthorized transfer WITHOUT Alice's valid signature (unsigned / zeroed signature raw tx)
  const handleT7UnsignedTransfer = async () => {
    setBusy(true);
    try {
      const target = t7Recipient.trim();
      if (!ethers.isAddress(target)) throw new Error("Nieprawidłowy adres odbiorcy.");
      const rpcInfo = await resolveActiveRpc(config, simulateOutage);
      const provider = createProvider(rpcInfo.url, config.chainId);
      const badRawTx = await buildUnsignedTransferRawTx({
        config,
        uuid: t7Uuid.trim(),
        to: target,
        simulatePrimaryOutage: simulateOutage,
      });
      const hash = (await provider.send("eth_sendRawTransaction", [badRawTx])) as string;
      recordResult({
        status: "SUCCESS",
        action: "T7: Transfer bez podpisu",
        message: "Nieoczekiwanie zaakceptowano.",
        txHash: hash,
        rpcUsed: rpcInfo.label,
      });
    } catch (err) {
      recordResult({
        status: "REJECTED / FAILED",
        action: `T7: Transfer bez podpisu Alice (${t7Uuid})`,
        message: `Odrzucono przez węzeł RPC (brak prawidłowego podpisu ECDSA): ${parseEthersError(err)}`,
      });
      await handleLookupAsset(t7Uuid.trim());
    } finally {
      setBusy(false);
    }
  };

  // T7: Transfer signed with another user's private key (Bob or Charlie)
  const handleT7WrongSignerTransfer = async () => {
    setBusy(true);
    try {
      const other = userMap[t7OtherSigner];
      if (!other) throw new Error(`Brak klucza dla ${t7OtherSigner}.`);
      const target = t7Recipient.trim();
      if (!ethers.isAddress(target)) throw new Error("Nieprawidłowy adres odbiorcy.");

      const rpcInfo = await resolveActiveRpc(config, simulateOutage);
      const provider = createProvider(rpcInfo.url, config.chainId);
      const wallet = new ethers.Wallet(other.privateKey, provider);
      const contract = new ethers.Contract(config.contractAddress, ASSET_REGISTRY_ABI, wallet);

      const tx = await contract.transfer(t7Uuid.trim(), target);
      await tx.wait();
      recordResult({
        status: "SUCCESS",
        action: `T7: Transfer podpisany przez ${t7OtherSigner}`,
        message: "Transakcja wykonana.",
        txHash: tx.hash,
        rpcUsed: rpcInfo.label,
      });
    } catch (err) {
      recordResult({
        status: "REJECTED / FAILED",
        action: `T7: Transfer podpisany przez ${t7OtherSigner} (${t7Uuid})`,
        message: `Odrzucono przez smart contract (podpis nie należy do aktualnego właściciela): ${parseEthersError(err)}`,
      });
      await handleLookupAsset(t7Uuid.trim());
    } finally {
      setBusy(false);
    }
  };

  // T7 & T8: Generate Raw TX signed locally with Alice's key
  const handleGenerateRawTx = async () => {
    setBusy(true);
    try {
      const alice = userMap.Alice;
      if (!alice) throw new Error("Brak klucza Alice w localStorage.");
      const target = rawRecipient.trim();
      if (!ethers.isAddress(target)) throw new Error("Nieprawidłowy adres odbiorcy.");

      const res = await signRawTransferTx({
        privateKey: alice.privateKey,
        config,
        uuid: rawUuid.trim(),
        to: target,
        simulatePrimaryOutage: simulateOutage,
      });
      setRawTxHex(res.rawHex);
      setRawTxMeta({ nonce: res.nonce, txHash: res.txHash, from: res.from });
      recordResult({
        status: "SUCCESS",
        action: "T7: Podpisano Raw TX lokalnie kluczem Alice",
        message: `Wygenerowano surową transakcję (nonce=${res.nonce}, txHash=${res.txHash}). Nie została jeszcze wysłana.`,
      });
    } catch (err) {
      recordResult({
        status: "REJECTED / FAILED",
        action: "T7: Generowanie Raw TX",
        message: parseEthersError(err),
      });
    } finally {
      setBusy(false);
    }
  };

  // T7 & T8: Broadcast exact stored Raw TX without re-signing
  const handleBroadcastRawTx = async () => {
    if (!rawTxHex.trim()) return;
    setBusy(true);
    let rpcLabel = "";
    try {
      const rpcInfo = await resolveActiveRpc(config, simulateOutage);
      rpcLabel = `${rpcInfo.label} (${rpcInfo.url})`;
      const provider = createProvider(rpcInfo.url, config.chainId);

      // T8: reject re-submission of an already used signed operation before broadcasting
      const replayReason = await detectReplay(provider, rawTxHex.trim());
      if (replayReason) {
        recordResult({
          status: "REJECTED / FAILED",
          action: `T8: Ponowne wysłanie tego samego Raw TX (${rawUuid})`,
          message: replayReason,
          txHash: rawTxMeta?.txHash,
          rpcUsed: rpcLabel,
        });
        await handleLookupAsset(rawUuid.trim());
        return;
      }

      const txHash = (await provider.send("eth_sendRawTransaction", [rawTxHex.trim()])) as string;
      const receipt = await provider.waitForTransaction(txHash, 1, 60000);
      if (!receipt || receipt.status !== 1) {
        recordResult({
          status: "REJECTED / FAILED",
          action: `T7/T8: Wysłanie Raw TX (${rawUuid})`,
          message: "Transakcja odrzucona w bloku (status=0).",
          txHash,
          blockNumber: receipt?.blockNumber,
          rpcUsed: rpcLabel,
        });
      } else {
        recordResult({
          status: "SUCCESS",
          action: `T7/T8: Wysłanie Raw TX (${rawUuid})`,
          message: "Surowa transakcja Alice została zaakceptowana i zatwierdzona na blockchainie!",
          txHash,
          blockNumber: receipt.blockNumber,
          rpcUsed: rpcLabel,
        });
      }
      await refreshBalances();
      await refreshAllAssets();
      await handleLookupAsset(rawUuid.trim());
    } catch (err) {
      recordResult({
        status: "REJECTED / FAILED",
        action: `T8: Ponowne wysłanie tego samego Raw TX (${rawUuid})`,
        message: `Odrzucono przez węzeł (ochrona przed replay / konflikt nonce): ${parseEthersError(err)}`,
        rpcUsed: rpcLabel || undefined,
      });
      await handleLookupAsset(rawUuid.trim());
    } finally {
      setBusy(false);
    }
  };

  // T13 Step 1: Prepare & sign two conflicting transactions with same nonce
  const handlePrepareConflict = async () => {
    setBusy(true);
    setConflictResult(null);
    try {
      const alice = userMap.Alice;
      const bob = userMap.Bob;
      const charlie = userMap.Charlie;
      if (!alice || !bob || !charlie) {
        throw new Error("Wymagani użytkownicy Alice, Bob i Charlie w localStorage.");
      }
      const pair = await prepareConflictTransactions({
        alicePrivateKey: alice.privateKey,
        config,
        uuid: conflictUuid.trim(),
        bobAddress: bob.address,
        charlieAddress: charlie.address,
      });
      setConflictPair(pair);
      recordResult({
        status: "SUCCESS",
        action: "T13: Przygotowano dwie konfliktujące transakcje",
        message: `Podpisano lokalnie T1 (${pair.uuid} -> Bob) oraz T2 (${pair.uuid} -> Charlie) z tym samym nonce=${pair.nonce}.`,
      });
    } catch (err) {
      recordResult({
        status: "REJECTED / FAILED",
        action: "T13: Przygotowanie konfliktu",
        message: parseEthersError(err),
      });
    } finally {
      setBusy(false);
    }
  };

  // T13 & T14 Step 2: Send T1 -> RPC_PRIMARY and T2 -> RPC_SECONDARY simultaneously (Promise.all)
  const handleExecuteConflict = async () => {
    if (!conflictPair) return;
    if (simulateOutage) {
      recordResult({
        status: "REJECTED / FAILED",
        action: "T13: Wykonanie konfliktu",
        message: "Wyłącz najpierw 'Symuluj awarię RPC #1', aby wysłać T1 przez RPC_PRIMARY i T2 przez RPC_SECONDARY.",
      });
      return;
    }
    setBusy(true);
    try {
      const res = await executeConflictPair(config, conflictPair);
      setConflictResult(res);

      const pOwner = res.primarySnapshot.owner;
      const sOwner = res.secondarySnapshot.owner;
      const converged = Boolean(pOwner && sOwner && pOwner.toLowerCase() === sOwner.toLowerCase());

      recordResult({
        status: converged ? "SUCCESS" : "REJECTED / FAILED",
        action: `T13/T14: Konflikt nonce=${conflictPair.nonce} (${conflictPair.uuid})`,
        message: converged
          ? `Sieć zatwierdziła dokładnie jedną z operacji — oba RPC wskazują jednego właściciela: ${addressLabel(pOwner || null)}. Finalizacja bloku na Sepolii trwa ok. 13–15 min; tabela T14 odświeża się automatycznie.`
          : "Wysłano obie transakcje. Oczekiwanie na zatwierdzenie/finalizację — tabela T14 odświeża się automatycznie.",
      });
      await refreshBalances();
      await refreshAllAssets();
      await handleLookupAsset(conflictPair.uuid);
    } catch (err) {
      recordResult({
        status: "REJECTED / FAILED",
        action: "T13/T14: Wykonanie konfliktu",
        message: parseEthersError(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleRefreshConflictFinalization = async () => {
    if (!conflictPair) return;
    setBusy(true);
    try {
      const [receipts, primarySnapshot, secondarySnapshot] = await Promise.all([
        refreshConflictReceipts(config, conflictPair),
        readAssetSnapshotFromRpc(
          config.rpcPrimary,
          "RPC #1 (Primary)",
          config.contractAddress,
          conflictPair.uuid,
          config.chainId
        ),
        readAssetSnapshotFromRpc(
          config.rpcSecondary,
          "RPC #2 (Secondary)",
          config.contractAddress,
          conflictPair.uuid,
          config.chainId
        ),
      ]);
      setConflictResult((prev) =>
        prev ? { ...prev, ...receipts, primarySnapshot, secondarySnapshot } : prev
      );
      await refreshAllAssets();
      await handleLookupAsset(conflictPair.uuid);
    } finally {
      setBusy(false);
    }
  };

  // T14: the conflict is settled when the block containing the winning transaction is
  // FINALIZED on both independent sources and both report the same owner at that block.
  const conflictFinality = useMemo(() => {
    if (!conflictResult) return null;
    const winnerBlock =
      conflictResult.tx1ReceiptStatus === "MINED_SUCCESS"
        ? conflictResult.tx1Block
        : conflictResult.tx2ReceiptStatus === "MINED_SUCCESS"
          ? conflictResult.tx2Block
          : undefined;
    const snaps = [conflictResult.primarySnapshot, conflictResult.secondarySnapshot];
    const finalizedOnBoth =
      winnerBlock !== undefined &&
      snaps.every(
        (s) =>
          s.ok &&
          s.finalizedBlockNumber !== null &&
          s.finalizedBlockNumber !== undefined &&
          s.finalizedBlockNumber >= winnerBlock
      );
    const owners = snaps.map((s) => (s.finalizedOwner || "").toLowerCase());
    const sameFinalOwner = finalizedOnBoth && owners[0] !== "" && owners[0] === owners[1];
    return { winnerBlock, finalizedOnBoth, sameFinalOwner };
  }, [conflictResult]);

  useEffect(() => {
    if (!conflictPair || !conflictResult || conflictFinality?.sameFinalOwner) return;
    const id = setInterval(() => {
      if (!busy) handleRefreshConflictFinalization();
    }, 30000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conflictPair, conflictResult, conflictFinality?.sameFinalOwner, busy]);

  const recipientSelector = (
    value: string,
    onChange: (val: string) => void,
    idPrefix: string
  ) => (
    <div className="field">
      <label htmlFor={idPrefix}>Odbiorca (adres)</label>
      <div className="row">
        <select
          id={`${idPrefix}-preset`}
          value={
            users.find((u) => u.address.toLowerCase() === value.toLowerCase())?.address || "custom"
          }
          onChange={(e) => {
            if (e.target.value !== "custom") onChange(e.target.value);
          }}
          style={{ maxWidth: 160 }}
        >
          <option value="custom">Własny adres</option>
          {users.map((u) => (
            <option key={u.name} value={u.address}>
              {u.name}
            </option>
          ))}
        </select>
        <input
          id={idPrefix}
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="0x..."
          className="mono"
        />
      </div>
    </div>
  );

  return (
    <div className="container">
      {/* HEADER */}
      <header className="header">
        <div>
          <h1>AssetRegistry — System Zarządzania Aktywami Cyfrowymi</h1>
          <div className="meta-row">
            <span className="badge">Ścieżka B: Ethereum Sepolia (Chain ID: {config.chainId})</span>
            <span className={`badge ${activeRpcFailover ? "warn" : "ok"}`}>
              Aktywny punkt dostępu: {activeRpcLabel}
            </span>
            {config.contractAddress ? (
              <span>
                Kontrakt:{" "}
                <a
                  href={`https://sepolia.etherscan.io/address/${config.contractAddress}`}
                  target="_blank"
                  rel="noreferrer"
                  className="mono"
                >
                  {shortenAddr(config.contractAddress)}
                </a>
              </span>
            ) : (
              <span className="badge err">Brak CONTRACT_ADDRESS</span>
            )}
          </div>
        </div>

        <div className="row">
          <label className={`outage-toggle ${simulateOutage ? "active" : ""}`}>
            <input
              type="checkbox"
              checked={simulateOutage}
              onChange={(e) => setSimulateOutage(e.target.checked)}
            />
            <span>Symuluj awarię RPC #1 (R12)</span>
          </label>
          <button
            type="button"
            className="secondary"
            onClick={() => setShowConfigEditor((v) => !v)}
          >
            {showConfigEditor ? "Ukryj konfigurację" : "Konfiguracja RPC"}
          </button>
        </div>
      </header>

      {/* OPTIONAL CONFIG EDITOR */}
      {showConfigEditor && (
        <section className="card">
          <h2>Konfiguracja RPC i Kontraktu (z .env lub nadpisana w localStorage)</h2>
          <div className="grid-2">
            <div className="field">
              <label>RPC_PRIMARY (Dostawca #1)</label>
              <input
                type="text"
                value={config.rpcPrimary}
                onChange={(e) => setConfig({ ...config, rpcPrimary: e.target.value })}
              />
            </div>
            <div className="field">
              <label>RPC_SECONDARY (Dostawca #2)</label>
              <input
                type="text"
                value={config.rpcSecondary}
                onChange={(e) => setConfig({ ...config, rpcSecondary: e.target.value })}
              />
            </div>
            <div className="field">
              <label>CONTRACT_ADDRESS</label>
              <input
                type="text"
                className="mono"
                value={config.contractAddress}
                onChange={(e) => setConfig({ ...config, contractAddress: e.target.value })}
              />
            </div>
            <div className="field">
              <label>DEPLOY_BLOCK</label>
              <input
                type="number"
                value={config.deployBlock}
                onChange={(e) => setConfig({ ...config, deployBlock: Number(e.target.value) || 0 })}
              />
            </div>
          </div>
          <div className="row">
            <button
              type="button"
              onClick={() => {
                saveNetworkConfigOverride(config);
                recordResult({
                  status: "SUCCESS",
                  action: "Zapis konfiguracji",
                  message: "Zapisano konfigurację RPC/kontraktu w localStorage.",
                });
              }}
            >
              Zapisz w przeglądarce
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                clearNetworkConfigOverride();
                const fresh = loadNetworkConfig();
                setConfig(fresh);
              }}
            >
              Przywróć z .env
            </button>
          </div>
        </section>
      )}

      {/* GLOBAL OPERATION RESULT BANNER */}
      {lastResult && (
        <div
          className={`result-banner ${lastResult.status === "SUCCESS" ? "success" : "failed"}`}
        >
          <div className="result-banner-title">
            <span>
              WYNIK OPERACJI: <strong>{lastResult.status}</strong> — {lastResult.action}
            </span>
            <span className="small-muted">{lastResult.timestamp}</span>
          </div>
          <div>{lastResult.message}</div>
          <div className="meta-row" style={{ marginTop: 6 }}>
            {lastResult.txHash && (
              <span>
                txHash:{" "}
                <a
                  href={`https://sepolia.etherscan.io/tx/${lastResult.txHash}`}
                  target="_blank"
                  rel="noreferrer"
                  className="mono"
                >
                  {lastResult.txHash}
                </a>
              </span>
            )}
            {lastResult.blockNumber !== undefined && <span>Blok: #{lastResult.blockNumber}</span>}
            {lastResult.rpcUsed && <span>RPC: {lastResult.rpcUsed}</span>}
          </div>
        </div>
      )}

      {/* USER PANEL (R7) */}
      <section className="card">
        <h2>Panel Użytkowników i Kluczy Prywatnych (R7 — bez centralnej bazy)</h2>
        <div className="role-grid">
          {(["Admin", "Alice", "Bob", "Charlie"] as RoleName[]).map((role) => {
            const addr = role === "Admin" ? adminWalletAddress : userMap[role]?.address || "";
            const hasKey =
              role === "Admin" ? Boolean(adminKey.trim()) : Boolean(userMap[role]?.privateKey);
            return (
              <button
                type="button"
                key={role}
                className={`role-card ${activeRole === role ? "selected" : ""}`}
                onClick={() => setActiveRole(role)}
              >
                <div className="role-name">
                  <span>{role}</span>
                  <span className={`badge ${hasKey ? "ok" : "warn"}`}>
                    {hasKey ? "Klucz OK" : "Brak klucza"}
                  </span>
                </div>
                <div className="role-addr mono">{addr || "Nie wczytano"}</div>
                <div className="role-bal">
                  Saldo: {balances[role] !== undefined ? `${balances[role]} ETH` : "-"}
                </div>
              </button>
            );
          })}
        </div>

        <div className="row" style={{ marginBottom: 12 }}>
          <label className="file-btn">
            Wczytaj klucz użytkownika (keys/&lt;imię&gt;.json)
            <input
              type="file"
              accept=".json,application/json"
              multiple
              onChange={handleImportUsersFile}
            />
          </label>
          <button type="button" className="secondary" onClick={handleGenerateLocalUsers}>
            Generuj nowych użytkowników (localStorage)
          </button>
          <button
            type="button"
            className="secondary"
            onClick={() => setShowLocalStorageModal((v) => !v)}
          >
            {showLocalStorageModal
              ? "Ukryj klucze w localStorage"
              : "Pokaż klucze w localStorage (Test T7)"}
          </button>
          <button type="button" className="secondary" onClick={refreshBalances} disabled={busy}>
            Odśwież salda ETH
          </button>
        </div>

        <div className="field" style={{ maxWidth: 680 }}>
          <label htmlFor="admin-key-input">
            Klucz prywatny Admina (Deployer — przechowywany wyłącznie lokalnie w przeglądarce do wywołań issue)
          </label>
          <input
            id="admin-key-input"
            type="password"
            className="mono"
            placeholder="0x... (wklej DEPLOYER_PRIVATE_KEY do wykonywania operacji ISSUE)"
            value={adminKey}
            onChange={(e) => {
              setAdminKey(e.target.value);
              saveAdminKeyToStorage(e.target.value);
            }}
          />
        </div>

        {showLocalStorageModal && (
          <div className="op-box">
            <strong>Inspektor localStorage (dowód dla Testu T7 — klucze wyłącznie po stronie klienta):</strong>
            <div className="small-muted" style={{ marginTop: 4 }}>
              W aplikacji nie istnieje żadna centralna baza danych ani backend. Podpisy ECDSA są
              wykonywane lokalnie w przeglądarce przez ethers.js, a smart contract weryfikuje{" "}
              <code>msg.sender</code> (odzyskany z podpisu transakcji).
            </div>
            <pre className="pre-box">
              {`localStorage["${USERS_STORAGE_KEY}"] =\n${JSON.stringify(users, null, 2)}\n\n` +
                `// Klucze wygenerowane przez samych użytkowników (npm run keygen <imię>),\n` +
                `// skrypt administratora (setup-demo) zna wyłącznie ich adresy (addresses.json).\n` +
                `// Klucz Admina jest przechowywany osobno: localStorage["${ADMIN_KEY_STORAGE_KEY}"].`}
            </pre>
          </div>
        )}
      </section>

      {/* ALL CONTRACT ASSETS & USER BALANCES */}
      <section className="card">
        <div className="section-header-row">
          <h2>Wszystkie aktywa w kontrakcie i stan posiadania (Balance)</h2>
          <div className="row">
            {allAssetsMeta && (
              <span className="small-muted">Blok #{allAssetsMeta.blockNumber}</span>
            )}
            <button
              type="button"
              className="secondary"
              onClick={refreshAllAssets}
              disabled={busy || allAssetsLoading}
            >
              {allAssetsLoading ? "Odświeżanie..." : "Odśwież"}
            </button>
          </div>
        </div>

        {allAssetsError && (
          <div className="result-banner failed" style={{ marginBottom: 12 }}>
            <strong>Błąd odczytu aktywów z kontraktu:</strong> {allAssetsError}
          </div>
        )}

        <h3 style={{ marginTop: 0 }}>Podsumowanie posiadanych aktywów</h3>
        <div className="balance-summary-grid">
          {userAssetBalances.map((item) => (
            <div key={item.name} className="balance-card">
              <div className="balance-card-header">
                <span className="balance-card-name">{item.name}</span>
                <span className="small-muted mono" title={item.address || undefined}>
                  {item.address ? shortenAddr(item.address) : "Brak adresu"}
                </span>
              </div>
              <div className="balance-metrics">
                <div>
                  <div className="balance-metric-label">Wszystkie</div>
                  <div className="balance-metric-value">{item.totalCount}</div>
                </div>
                <div>
                  <div className="balance-metric-label">Tylko ACTIVE</div>
                  <div className="balance-metric-value" style={{ color: "var(--success-text)" }}>
                    {item.activeCount}
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>

        <h3>Lista wszystkich wydanych aktywów ({allAssets.length})</h3>
        {allAssets.length === 0 ? (
          <div className="small-muted">
            {allAssetsLoading
              ? "Trwa odczyt listy aktywów z kontraktu..."
              : "Brak wydanych aktywów w kontrakcie."}
          </div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>UUID</th>
                  <th>Właściciel</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {allAssets.map((asset) => (
                  <tr key={asset.uuid}>
                    <td>
                      <button
                        type="button"
                        className="chip mono"
                        onClick={() => handleLookupAsset(asset.uuid)}
                        title="Kliknij, aby zobaczyć szczegóły i historię w podglądzie aktywa"
                      >
                        {asset.uuid}
                      </button>
                    </td>
                    <td className="mono" title={asset.owner}>
                      {ownerWithShortAddr(asset.owner)}
                    </td>
                    <td>
                      <span className={`badge ${asset.status === "ACTIVE" ? "ok" : "warn"}`}>
                        {asset.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {allAssetsMeta && (
          <div className="small-muted" style={{ marginTop: 10 }}>
            Źródło odczytu (getAllAssetUuids + getAsset): {allAssetsMeta.rpcSource}
          </div>
        )}
      </section>

      {/* MAIN OPERATIONS + ASSET STATE & HISTORY */}
      <div className="grid-2">
        {/* R1-R6 OPERATIONS */}
        <section className="card">
          <h2>
            Operacje na Aktywach (R1–R6) — Aktywny podpisujący:{" "}
            <span style={{ color: "#7cb2ff" }}>{activeRole}</span>
          </h2>

          <div className="op-box">
            <h3>1. ISSUE — Utwórz nowe aktywo (tylko Admin)</h3>
            <div className="field">
              <label htmlFor="issue-uuid">UUID aktywa</label>
              <input
                id="issue-uuid"
                type="text"
                value={issueUuid}
                onChange={(e) => setIssueUuid(e.target.value)}
                placeholder="np. A1"
              />
            </div>
            {recipientSelector(issueTo, setIssueTo, "issue-to")}
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                executeContractWrite(`ISSUE (${issueUuid})`, issueUuid.trim(), (c) =>
                  c.issue(issueUuid.trim(), issueTo.trim())
                )
              }
            >
              {busy ? "Przetwarzanie..." : "Wykonaj ISSUE"}
            </button>
          </div>

          <div className="op-box">
            <h3>2. TRANSFER — Przekaż aktywo (tylko aktualny właściciel, ACTIVE)</h3>
            <div className="field">
              <label htmlFor="transfer-uuid">UUID aktywa</label>
              <input
                id="transfer-uuid"
                type="text"
                value={transferUuid}
                onChange={(e) => setTransferUuid(e.target.value)}
                placeholder="np. A1"
              />
            </div>
            {recipientSelector(transferTo, setTransferTo, "transfer-to")}
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                executeContractWrite(`TRANSFER (${transferUuid})`, transferUuid.trim(), (c) =>
                  c.transfer(transferUuid.trim(), transferTo.trim())
                )
              }
            >
              {busy ? "Przetwarzanie..." : "Wykonaj TRANSFER"}
            </button>
          </div>

          <div className="op-box">
            <h3>3. REDEEM — Wykorzystaj aktywo (status → REDEEMED)</h3>
            <div className="field">
              <label htmlFor="redeem-uuid">UUID aktywa</label>
              <input
                id="redeem-uuid"
                type="text"
                value={redeemUuid}
                onChange={(e) => setRedeemUuid(e.target.value)}
                placeholder="np. A1"
              />
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                executeContractWrite(`REDEEM (${redeemUuid})`, redeemUuid.trim(), (c) =>
                  c.redeem(redeemUuid.trim())
                )
              }
            >
              {busy ? "Przetwarzanie..." : "Wykonaj REDEEM"}
            </button>
          </div>
        </section>

        {/* R2, R9, T11 ASSET INSPECTOR */}
        <section className="card">
          <h2>Podgląd Stanu Aktywa & Historia Zdarzeń (R2, R9, T11)</h2>
          <div className="row" style={{ marginBottom: 10 }}>
            <input
              type="text"
              value={lookupUuid}
              onChange={(e) => setLookupUuid(e.target.value)}
              placeholder="Podaj UUID aktywa (np. A1)"
              style={{ flex: 1 }}
            />
            <button type="button" onClick={() => handleLookupAsset()} disabled={busy}>
              Sprawdź stan i historię
            </button>
            <button
              type="button"
              className="secondary"
              onClick={handleCompareBothRpcs}
              disabled={busy}
            >
              Porównaj RPC #1 i RPC #2 (T11)
            </button>
          </div>

          <div className="row" style={{ marginBottom: 12 }}>
            <span className="small-muted">Szybki wybór:</span>
            {Array.from(new Set(["A1", "A2", "A3", "A4", "A5", ...allUuids])).map((id) => (
              <button
                type="button"
                key={id}
                className="chip"
                onClick={() => handleLookupAsset(id)}
              >
                {id}
              </button>
            ))}
          </div>

          {assetState && (
            <div className="op-box">
              <div className="row" style={{ justifyContent: "space-between", marginBottom: 6 }}>
                <strong>Stan na blockchainie (UUID: {assetState.uuid})</strong>
                <span className="small-muted">Blok #{assetState.blockNumber}</span>
              </div>
              {assetState.exists ? (
                <div>
                  <div>
                    <strong>Właściciel:</strong>{" "}
                    <span className="mono">{addressLabel(assetState.owner)}</span>
                  </div>
                  <div style={{ marginTop: 4 }}>
                    <strong>Status:</strong>{" "}
                    <span
                      className={`badge ${assetState.status === "ACTIVE" ? "ok" : "warn"}`}
                    >
                      {assetState.status}
                    </span>
                  </div>
                  <div className="small-muted" style={{ marginTop: 6 }}>
                    Źródło odczytu: {assetState.rpcSource}
                  </div>
                </div>
              ) : (
                <div className="small-muted">
                  Aktywo o UUID &quot;{assetState.uuid}&quot; nie istnieje jeszcze w kontrakcie.
                </div>
              )}
            </div>
          )}

          {multiRpcSnapshots && (
            <div className="op-box">
              <strong>Niezależny odczyt z dwóch źródeł RPC (Test T11):</strong>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Źródło</th>
                      <th>Status RPC</th>
                      <th>Właściciel</th>
                      <th>Status aktywa</th>
                      <th>Blok</th>
                    </tr>
                  </thead>
                  <tbody>
                    {multiRpcSnapshots.map((s) => (
                      <tr key={s.sourceLabel}>
                        <td>{s.sourceLabel}</td>
                        <td>
                          {s.ok ? (
                            <span className="badge ok">OK</span>
                          ) : (
                            <span className="badge err">{s.error}</span>
                          )}
                        </td>
                        <td className="mono">
                          {s.ok ? (s.exists ? addressLabel(s.owner || null) : "Brak aktywa") : "-"}
                        </td>
                        <td>{s.ok ? s.status || "-" : "-"}</td>
                        <td>{s.ok ? `#${s.blockNumber}` : "-"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <h3>Chronologiczna historia operacji (R9 — getHistory() zapisane w kontrakcie)</h3>
          {assetHistory.length === 0 ? (
            <div className="small-muted">Brak zdarzeń dla tego UUID.</div>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Typ</th>
                    <th>Od (from)</th>
                    <th>Do (to / owner)</th>
                    <th>Blok / Czas</th>
                    <th>ID operacji (opId / txHash)</th>
                  </tr>
                </thead>
                <tbody>
                  {assetHistory.map((ev, idx) => (
                    <tr key={ev.opId}>
                      <td>{idx + 1}</td>
                      <td>
                        <span className="badge">{ev.type}</span>
                      </td>
                      <td className="mono">{ev.from ? addressLabel(ev.from) : "-"}</td>
                      <td className="mono">{ev.to ? addressLabel(ev.to) : addressLabel(ev.owner)}</td>
                      <td>
                        #{ev.blockNumber}
                        <div className="small-muted">
                          {new Date(ev.timestamp * 1000).toLocaleString("pl-PL")}
                        </div>
                      </td>
                      <td className="mono">
                        <strong>#{ev.opId}</strong>
                        {ev.txHash && (
                          <div>
                            <a
                              href={`https://sepolia.etherscan.io/tx/${ev.txHash}`}
                              target="_blank"
                              rel="noreferrer"
                            >
                              {shortenAddr(ev.txHash)}
                            </a>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      {/* LOW-LEVEL TESTS PANEL (T7, T8, T13, T14) */}
      <section className="card">
        <h2>Panel Testów Niskopoziomowych (T7, T8, T13, T14)</h2>

        {/* T7 UNAUTHORIZED */}
        <div className="op-box">
          <h3>Test T7: Nieautoryzowany transfer (bez podpisu Alice lub z podpisem innego użytkownika)</h3>
          <div className="grid-2">
            <div className="field">
              <label>UUID aktywa (np. A2)</label>
              <input type="text" value={t7Uuid} onChange={(e) => setT7Uuid(e.target.value)} />
            </div>
            {recipientSelector(t7Recipient, setT7Recipient, "t7-to")}
          </div>
          <div className="row">
            <button type="button" className="danger" onClick={handleT7UnsignedTransfer} disabled={busy}>
              Wyślij transfer BEZ podpisu Alice (surowy tx z zerowym podpisem)
            </button>
            <select
              value={t7OtherSigner}
              onChange={(e) => setT7OtherSigner(e.target.value as "Bob" | "Charlie")}
              style={{ width: 140 }}
            >
              <option value="Bob">Klucz Bob</option>
              <option value="Charlie">Klucz Charlie</option>
            </select>
            <button
              type="button"
              className="danger"
              onClick={handleT7WrongSignerTransfer}
              disabled={busy}
            >
              Wyślij transfer podpisany przez {t7OtherSigner}
            </button>
          </div>
        </div>

        {/* T7 & T8 RAW TX & REPLAY */}
        <div className="op-box">
          <h3>Test T7 &amp; T8: Generator surowej transakcji (Raw TX hex) oraz test powtórzenia (Replay)</h3>
          <div className="grid-2">
            <div className="field">
              <label>UUID aktywa (np. A2)</label>
              <input type="text" value={rawUuid} onChange={(e) => setRawUuid(e.target.value)} />
            </div>
            {recipientSelector(rawRecipient, setRawRecipient, "raw-to")}
          </div>
          <div className="row" style={{ marginBottom: 10 }}>
            <button type="button" onClick={handleGenerateRawTx} disabled={busy}>
              Generuj i podpisz Raw TX (kluczem Alice)
            </button>
            <button
              type="button"
              className="secondary"
              onClick={handleBroadcastRawTx}
              disabled={busy || !rawTxHex}
            >
              Wyślij ten sam Raw TX (1. klik = T7 PASS, 2. klik = T8 REJECTED)
            </button>
          </div>
          {rawTxMeta && (
            <div className="small-muted" style={{ marginBottom: 6 }}>
              Podpisano lokalnie: from=<span className="mono">{rawTxMeta.from}</span> | nonce=
              <strong>{rawTxMeta.nonce}</strong> | txHash=<span className="mono">{rawTxMeta.txHash}</span>
            </div>
          )}
          <textarea
            rows={3}
            className="mono"
            value={rawTxHex}
            onChange={(e) => setRawTxHex(e.target.value)}
            placeholder="Wygenerowany podpisany Raw TX hex (0x02...) pojawi się tutaj..."
          />
        </div>

        {/* T13 & T14 CONFLICT GENERATOR */}
        <div className="op-box">
          <h3>Test T13 &amp; T14: Generator konfliktu (ten sam nonce, T1→RPC_PRIMARY vs T2→RPC_SECONDARY)</h3>
          <div className="row" style={{ marginBottom: 10 }}>
            <div className="field" style={{ maxWidth: 220, marginBottom: 0 }}>
              <label>UUID aktywa (np. A5)</label>
              <input
                type="text"
                value={conflictUuid}
                onChange={(e) => setConflictUuid(e.target.value)}
              />
            </div>
            <button type="button" onClick={handlePrepareConflict} disabled={busy}>
              1. Podpisz lokalnie T1 ({conflictUuid}→Bob) i T2 ({conflictUuid}→Charlie) z tym samym nonce
            </button>
            <button
              type="button"
              className="danger"
              onClick={handleExecuteConflict}
              disabled={busy || !conflictPair}
            >
              2. Wyślij jednocześnie (Promise.all): T1→RPC #1, T2→RPC #2
            </button>
            {conflictResult && (
              <button
                type="button"
                className="secondary"
                onClick={handleRefreshConflictFinalization}
                disabled={busy}
              >
                Odśwież stan z obu RPC (T14)
              </button>
            )}
          </div>

          {conflictPair && (
            <div className="pre-box">
              {`Przygotowano parę konfliktującą (nonce = ${conflictPair.nonce}):\n`}
              {`${conflictPair.tx1Label} | txHash=${conflictPair.tx1Hash}\nRawTX1: ${conflictPair.tx1RawHex}\n\n`}
              {`${conflictPair.tx2Label} | txHash=${conflictPair.tx2Hash}\nRawTX2: ${conflictPair.tx2RawHex}`}
            </div>
          )}

          {conflictResult && (
            <div style={{ marginTop: 12 }}>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Transakcja</th>
                      <th>Wysłano przez</th>
                      <th>Odpowiedź RPC (eth_sendRawTransaction)</th>
                      <th>Status finalizacji</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td>{conflictPair?.tx1Label}</td>
                      <td className="mono">RPC_PRIMARY</td>
                      <td>
                        {conflictResult.tx1Broadcast.ok ? (
                          <span className="badge ok">ACCEPTED ({shortenAddr(conflictResult.tx1Broadcast.hash || "")})</span>
                        ) : (
                          <span className="badge err">REJECTED: {conflictResult.tx1Broadcast.error}</span>
                        )}
                      </td>
                      <td>
                        <strong>{conflictResult.tx1ReceiptStatus}</strong>
                        {conflictResult.tx1Block ? ` (Blok #${conflictResult.tx1Block})` : ""}
                      </td>
                    </tr>
                    <tr>
                      <td>{conflictPair?.tx2Label}</td>
                      <td className="mono">RPC_SECONDARY</td>
                      <td>
                        {conflictResult.tx2Broadcast.ok ? (
                          <span className="badge ok">ACCEPTED ({shortenAddr(conflictResult.tx2Broadcast.hash || "")})</span>
                        ) : (
                          <span className="badge err">REJECTED: {conflictResult.tx2Broadcast.error}</span>
                        )}
                      </td>
                      <td>
                        <strong>{conflictResult.tx2ReceiptStatus}</strong>
                        {conflictResult.tx2Block ? ` (Blok #${conflictResult.tx2Block})` : ""}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>

              <h3 style={{ marginTop: 12 }}>
                Ostateczny stan odczytany niezależnie z RPC #1 i RPC #2 (Test T14):
              </h3>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Niezależne źródło</th>
                      <th>Ostateczny właściciel ({conflictPair?.uuid})</th>
                      <th>Status</th>
                      <th>Najnowszy blok</th>
                      <th>Ostatni blok sfinalizowany (nr / hash)</th>
                      <th>Stan w bloku sfinalizowanym</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[conflictResult.primarySnapshot, conflictResult.secondarySnapshot].map((snap) => (
                      <tr key={snap.sourceLabel}>
                        <td>{snap.sourceLabel}</td>
                        <td className="mono">
                          {snap.ok ? addressLabel(snap.owner || null) : snap.error}
                        </td>
                        <td>{snap.ok ? snap.status || "-" : "-"}</td>
                        <td>{snap.ok ? `#${snap.blockNumber}` : "-"}</td>
                        <td className="mono">
                          {snap.ok && snap.finalizedBlockNumber != null ? (
                            <>
                              #{snap.finalizedBlockNumber}
                              <div className="small-muted">{shortenAddr(snap.finalizedBlockHash || "")}</div>
                            </>
                          ) : (
                            "-"
                          )}
                        </td>
                        <td className="mono">
                          {snap.ok && snap.finalizedExists
                            ? `${addressLabel(snap.finalizedOwner || null)} / ${snap.finalizedStatus ?? "-"}`
                            : snap.ok
                              ? "Aktywo jeszcze nie w bloku sfinalizowanym"
                              : "-"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {conflictFinality && (
                <div
                  className={`result-banner ${conflictFinality.sameFinalOwner ? "success" : "failed"}`}
                  style={{ marginTop: 10 }}
                >
                  {conflictFinality.sameFinalOwner ? (
                    <>
                      <strong>T14: stan kanoniczny SFINALIZOWANY.</strong> Blok z zatwierdzoną operacją (#
                      {conflictFinality.winnerBlock}) jest sfinalizowany według obu niezależnych źródeł i oba
                      wskazują tego samego właściciela {conflictPair?.uuid}:{" "}
                      {addressLabel(conflictResult.primarySnapshot.finalizedOwner || null)}.
                    </>
                  ) : (
                    <>
                      <strong>T14: oczekiwanie na finalizację.</strong>{" "}
                      {conflictFinality.winnerBlock !== undefined
                        ? `Operacja zatwierdzona w bloku #${conflictFinality.winnerBlock}, ale blok nie jest jeszcze sfinalizowany na obu źródłach.`
                        : "Żadna z operacji nie jest jeszcze zatwierdzona w bloku."}{" "}
                      Finalizacja na Sepolii trwa ok. 13–15 minut; stan odświeża się automatycznie co 30 s.
                    </>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

