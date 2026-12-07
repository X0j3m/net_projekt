import React, { useEffect, useState } from "react";
import { ethers } from "ethers";
import {
  AssetDetails,
  AssetStatus,
  FinalizedComparisonResult,
  OperationBanner,
  RoleName,
  StoredUserWallet,
} from "./types";
import {
  clearAllLocalStorageKeys,
  generateLocalUserWallet,
  getAdminPrivateKey,
  getPublicDirectory,
  getStoredUserWallets,
  inspectLocalStorageSecuritySnapshot,
  removeUserWallet,
  savePublicAddress,
  saveSingleUserWallet,
  setAdminPrivateKey,
} from "./lib/storage";
import {
  buildAndBroadcastUnsignedTransfer,
  checkFinalizedConsensusT14,
  CONTRACT_ADDRESS,
  createAndSendSignedRawTransfer,
  executeConflictRaceT13,
  executeIssue,
  executeRedeem,
  executeTransfer,
  extractReadableError,
  fetchAllAssetsSummary,
  fetchAssetDetails,
  getActiveProvider,
  replaySignedRawTransaction,
} from "./lib/blockchain";

const USER_ROLES: Array<Exclude<RoleName, "Admin">> = ["Alice", "Bob", "Charlie"];

export function App() {
  const [activeRole, setActiveRole] = useState<RoleName>("Admin");
  const [adminPkInput, setAdminPkInput] = useState<string>(() => getAdminPrivateKey());
  const [userWallets, setUserWallets] = useState<Partial<Record<Exclude<RoleName, "Admin">, StoredUserWallet>>>(() =>
    getStoredUserWallets()
  );
  const [publicDir, setPublicDir] = useState<Record<Exclude<RoleName, "Admin">, string>>(() => getPublicDirectory());
  const [balances, setBalances] = useState<Record<RoleName, string>>({
    Admin: "...",
    Alice: "...",
    Bob: "...",
    Charlie: "...",
  });

  const [simulateRpcFailure, setSimulateRpcFailure] = useState<boolean>(false);
  const [banner, setBanner] = useState<OperationBanner | null>(null);
  const [storageAuditJson, setStorageAuditJson] = useState<string | null>(null);

  // Formularze operacji
  const [issueUuid, setIssueUuid] = useState("A1");
  const [issueRecipientRole, setIssueRecipientRole] = useState<Exclude<RoleName, "Admin"> | "CUSTOM">("Alice");
  const [issueCustomAddr, setIssueCustomAddr] = useState(publicDir.Alice);

  const [transferUuid, setTransferUuid] = useState("A1");
  const [transferRecipientRole, setTransferRecipientRole] = useState<Exclude<RoleName, "Admin"> | "CUSTOM">("Bob");
  const [transferCustomAddr, setTransferCustomAddr] = useState(publicDir.Bob);

  const [redeemUuid, setRedeemUuid] = useState("A1");

  // Podgląd aktywa i tabela zbiorcza
  const [inspectUuid, setInspectUuid] = useState("A1");
  const [assetDetails, setAssetDetails] = useState<AssetDetails | null>(null);
  const [secondaryCompareDetails, setSecondaryCompareDetails] = useState<AssetDetails | null>(null);
  const [allAssets, setAllAssets] = useState<Array<{ uuid: string; owner: string; status: AssetStatus }>>([]);
  const [summaryMeta, setSummaryMeta] = useState<{ block: number; rpc: string } | null>(null);

  // Panel testów niskopoziomowych (T7, T8, T13, T14)
  const [rawTxUuid, setRawTxUuid] = useState("A2");
  const [rawTxRecipient, setRawTxRecipient] = useState(publicDir.Bob);
  const [savedRawTxHex, setSavedRawTxHex] = useState("");

  const [raceUuid, setRaceUuid] = useState("A5");
  const [raceLog, setRaceLog] = useState<string>("");
  const [raceTxBlock, setRaceTxBlock] = useState<number>(0);
  const [finalizedResult, setFinalizedResult] = useState<FinalizedComparisonResult | null>(null);

  const adminAddress = (() => {
    try {
      return adminPkInput ? new ethers.Wallet(adminPkInput).address : "Brak klucza Admina";
    } catch {
      return "Nieprawidłowy klucz Admina";
    }
  })();

  const formatAddressLabel = (addr: string): string => {
    const lower = addr.toLowerCase();
    if (adminAddress.startsWith("0x") && adminAddress.toLowerCase() === lower) {
      return `Admin (${addr.slice(0, 8)}...${addr.slice(-6)})`;
    }
    for (const role of USER_ROLES) {
      if (publicDir[role]?.toLowerCase() === lower) {
        return `${role} (${addr.slice(0, 8)}...${addr.slice(-6)})`;
      }
    }
    return `${addr.slice(0, 10)}...${addr.slice(-6)}`;
  };

  const showBanner = (
    status: OperationBanner["status"],
    title: string,
    message: string,
    txHash?: string,
    rpcUsed?: string
  ) => {
    setBanner({
      status,
      title,
      message,
      txHash,
      rpcUsed,
      timestamp: new Date().toLocaleTimeString(),
    });
  };

  const refreshBalancesAndSummary = async () => {
    try {
      const { provider } = getActiveProvider(simulateRpcFailure);
      const nextBalances: Record<RoleName, string> = {
        Admin: "0.00000",
        Alice: "0.00000",
        Bob: "0.00000",
        Charlie: "0.00000",
      };

      if (adminAddress.startsWith("0x")) {
        const bal = await provider.getBalance(adminAddress);
        nextBalances.Admin = Number(ethers.formatEther(bal)).toFixed(5);
      }

      for (const role of USER_ROLES) {
        const addr = userWallets[role]?.address || publicDir[role];
        if (ethers.isAddress(addr)) {
          const bal = await provider.getBalance(addr);
          nextBalances[role] = Number(ethers.formatEther(bal)).toFixed(5);
        }
      }
      setBalances(nextBalances);

      const summary = await fetchAllAssetsSummary(simulateRpcFailure);
      setAllAssets(summary.assets);
      setSummaryMeta({ block: summary.blockNumber, rpc: summary.rpcLabel });
    } catch (err) {
      console.error("Błąd odświeżania sald:", err);
    }
  };

  useEffect(() => {
    refreshBalancesAndSummary();
  }, [simulateRpcFailure, adminPkInput, userWallets, publicDir]);

  useEffect(() => {
    if (issueRecipientRole !== "CUSTOM") {
      setIssueCustomAddr(publicDir[issueRecipientRole]);
    }
  }, [issueRecipientRole, publicDir]);

  useEffect(() => {
    if (transferRecipientRole !== "CUSTOM") {
      setTransferCustomAddr(publicDir[transferRecipientRole]);
    }
  }, [transferRecipientRole, publicDir]);

  const handleSaveAdminKey = (val: string) => {
    setAdminPkInput(val);
    setAdminPrivateKey(val);
  };

  const handleGenerateLocalWallet = (role: Exclude<RoleName, "Admin">) => {
    const created = generateLocalUserWallet(role);
    setUserWallets(getStoredUserWallets());
    setPublicDir(getPublicDirectory());
    showBanner(
      "SUCCESS",
      `Wygenerowano lokalny klucz dla ${role} (R7)`,
      `Adres: ${created.address}. Pobierz plik portfela (${role.toLowerCase()}-wallet.json), aby przekazać Adminowi wyłącznie adres publiczny.`
    );
  };

  const handleDownloadWalletFile = (role: Exclude<RoleName, "Admin">) => {
    const w = userWallets[role];
    if (!w) return;
    const blob = new Blob([JSON.stringify(w, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${role.toLowerCase()}-wallet.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportSingleWalletFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (!parsed.name || !parsed.address || !parsed.privateKey || !USER_ROLES.includes(parsed.name)) {
        throw new Error("Nieprawidłowy format pojedynczego pliku portfela użytkownika (oczekiwano pól: name, address, privateKey).");
      }
      saveSingleUserWallet(parsed as StoredUserWallet);
      setUserWallets(getStoredUserWallets());
      setPublicDir(getPublicDirectory());
      showBanner("SUCCESS", `Zaimportowano portfel użytkownika ${parsed.name}`, `Adres: ${parsed.address}`);
    } catch (err) {
      showBanner("REJECTED / FAILED", "Błąd importu pliku portfela", extractReadableError(err));
    } finally {
      e.target.value = "";
    }
  };

  const getActiveSignerPrivateKey = (): string => {
    if (activeRole === "Admin") {
      if (!adminPkInput) throw new Error("Brak klucza prywatnego Admina w tym oknie przeglądarki.");
      return adminPkInput;
    }
    const w = userWallets[activeRole];
    if (!w?.privateKey) {
      throw new Error(
        `Brak klucza prywatnego dla ${activeRole} w tej przeglądarce (R7/T7: klucze użytkowników są odizolowane od Admina). Wczytaj ${activeRole.toLowerCase()}-wallet.json w oknie użytkownika.`
      );
    }
    return w.privateKey;
  };

  const handleIssue = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const pk = getActiveSignerPrivateKey();
      showBanner("PENDING", `Wysyłanie ISSUE (${issueUuid})...`, "Oczekiwanie na potwierdzenie bloku na Sepolii...");
      const res = await executeIssue(pk, issueUuid, issueCustomAddr, simulateRpcFailure);
      showBanner(
        "SUCCESS",
        `ISSUE (${issueUuid})`,
        `Utworzono aktywo ${issueUuid} dla ${formatAddressLabel(issueCustomAddr)} w bloku #${res.blockNumber}.`,
        res.txHash,
        res.rpcLabel
      );
      setInspectUuid(issueUuid);
      await handleInspectAsset(issueUuid);
      await refreshBalancesAndSummary();
    } catch (err) {
      showBanner("REJECTED / FAILED", `ISSUE (${issueUuid})`, extractReadableError(err));
    }
  };

  const handleTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const pk = getActiveSignerPrivateKey();
      showBanner("PENDING", `Wysyłanie TRANSFER (${transferUuid})...`, "Oczekiwanie na potwierdzenie bloku...");
      const res = await executeTransfer(pk, transferUuid, transferCustomAddr, simulateRpcFailure);
      showBanner(
        "SUCCESS",
        `TRANSFER (${transferUuid})`,
        `Przekazano aktywo ${transferUuid} do ${formatAddressLabel(transferCustomAddr)} w bloku #${res.blockNumber}.`,
        res.txHash,
        res.rpcLabel
      );
      setInspectUuid(transferUuid);
      await handleInspectAsset(transferUuid);
      await refreshBalancesAndSummary();
    } catch (err) {
      showBanner("REJECTED / FAILED", `TRANSFER (${transferUuid})`, extractReadableError(err));
    }
  };

  const handleRedeem = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const pk = getActiveSignerPrivateKey();
      showBanner("PENDING", `Wysyłanie REDEEM (${redeemUuid})...`, "Oczekiwanie na potwierdzenie bloku...");
      const res = await executeRedeem(pk, redeemUuid, simulateRpcFailure);
      showBanner(
        "SUCCESS",
        `REDEEM (${redeemUuid})`,
        `Aktywo ${redeemUuid} oznaczone jako REDEEMED w bloku #${res.blockNumber}.`,
        res.txHash,
        res.rpcLabel
      );
      setInspectUuid(redeemUuid);
      await handleInspectAsset(redeemUuid);
      await refreshBalancesAndSummary();
    } catch (err) {
      showBanner("REJECTED / FAILED", `REDEEM (${redeemUuid})`, extractReadableError(err));
    }
  };

  const handleInspectAsset = async (targetUuid = inspectUuid) => {
    try {
      setSecondaryCompareDetails(null);
      const details = await fetchAssetDetails(targetUuid.trim(), simulateRpcFailure, false);
      setAssetDetails(details);
    } catch (err) {
      setAssetDetails(null);
      showBanner("REJECTED / FAILED", `Odczyt aktywa (${targetUuid})`, extractReadableError(err));
    }
  };

  const handleCompareBothRpcsT11 = async () => {
    try {
      const [primaryRes, secondaryRes] = await Promise.all([
        fetchAssetDetails(inspectUuid.trim(), false, false),
        fetchAssetDetails(inspectUuid.trim(), false, true),
      ]);
      setAssetDetails(primaryRes);
      setSecondaryCompareDetails(secondaryRes);
      const match =
        primaryRes.owner.toLowerCase() === secondaryRes.owner.toLowerCase() &&
        primaryRes.status === secondaryRes.status;
      showBanner(
        match ? "SUCCESS" : "REJECTED / FAILED",
        `Porównanie RPC #1 i RPC #2 dla ${inspectUuid} (T11)`,
        match
          ? `Spójny stan na obu węzłach: Właściciel=${formatAddressLabel(primaryRes.owner)}, Status=${primaryRes.status}.`
          : "Wykryto rozbieżność między RPC #1 a RPC #2!"
      );
    } catch (err) {
      showBanner("REJECTED / FAILED", "Błąd porównania RPC (T11)", extractReadableError(err));
    }
  };

  // Test T7: Wysyłka bez podpisu
  const handleTestUnsignedT7 = async () => {
    try {
      const aliceAddr = userWallets.Alice?.address || publicDir.Alice;
      await buildAndBroadcastUnsignedTransfer(aliceAddr, transferUuid, publicDir.Bob, simulateRpcFailure);
      showBanner("SUCCESS", "Nieoczekiwany sukces", "Niepodpisana transakcja nie powinna zostać przyjęta.");
    } catch (err) {
      showBanner(
        "REJECTED / FAILED",
        "TEST T7 — Transakcja bez podpisu odrzucona",
        `Węzeł odrzucił niepodpisaną transakcję zgodnie z oczekiwaniem: ${extractReadableError(err)}`
      );
    }
  };

  // Test T8: Utwórz i wyślij Raw TX
  const handleSendSignedRawT8 = async () => {
    try {
      const pk = getActiveSignerPrivateKey();
      showBanner("PENDING", "TEST T8 — Wysyłanie podpisanej surowej transakcji (Raw TX)...", "Trwa zapis w bloku...");
      const res = await createAndSendSignedRawTransfer(pk, rawTxUuid, rawTxRecipient, simulateRpcFailure);
      setSavedRawTxHex(res.signedRawHex);
      showBanner(
        "SUCCESS",
        "TEST T8 — Wysłano Raw TX (zapisano hex do próby Replay)",
        `Transakcja zatwierdzona w bloku #${res.blockNumber}. Kliknij teraz „Ponownie wyślij ten sam Raw TX (Replay Attack)”.`,
        res.txHash,
        res.rpcLabel
      );
      await refreshBalancesAndSummary();
    } catch (err) {
      showBanner("REJECTED / FAILED", "Błąd wysyłki Raw TX", extractReadableError(err));
    }
  };

  // Test T8: Ponowna emisja (Replay)
  const handleReplayRawT8 = async () => {
    if (!savedRawTxHex) {
      showBanner("REJECTED / FAILED", "Brak surowej transakcji", "Najpierw wygeneruj i wyślij Raw TX lub wklej hex transakcji.");
      return;
    }
    try {
      const res = await replaySignedRawTransaction(savedRawTxHex, simulateRpcFailure);
      if (res.rejected) {
        showBanner("REJECTED / FAILED", "TEST T8 — REJECTED (replay)", res.reason, res.txHash, res.rpcLabel);
      } else {
        showBanner("SUCCESS", "Transakcja przyjęta", res.reason, res.txHash, res.rpcLabel);
      }
    } catch (err) {
      showBanner("REJECTED / FAILED", "TEST T8 — REJECTED (replay)", extractReadableError(err));
    }
  };

  // Test T13: Konflikt dwóch sprzecznych transakcji Alice z tym samym nonce
  const handleStartConflictRaceT13 = async () => {
    const alicePk = userWallets.Alice?.privateKey;
    if (!alicePk) {
      showBanner(
        "REJECTED / FAILED",
        "TEST T13 — Brak klucza Alice w tej przeglądarce",
        "Przełącz się na profil/okno użytkownika Alice (gdzie załadowany jest klucz Alice), aby podpisać obie transakcje konfliktu."
      );
      return;
    }
    try {
      showBanner("PENDING", `TEST T13 — Wyścig transakcji dla ${raceUuid}...`, "Wysyłanie T1 (Alice -> Bob) na RPC #1 oraz T2 (Alice -> Charlie) na RPC #2...");
      const res = await executeConflictRaceT13(alicePk, raceUuid, publicDir.Bob, publicDir.Charlie);
      const summary = [
        `Użyty wspólny nonce Alice: ${res.sharedNonce}`,
        `T1 (${raceUuid} -> Bob): ${res.tx1Outcome}`,
        `T2 (${raceUuid} -> Charlie): ${res.tx2Outcome}`,
        res.winningTxHash
          ? `Zwycięska transakcja: ${res.winningTxHash} (blok #${res.winningBlockNumber}). Odczekaj ~13 min na finalizację epoki na Sepolii i kliknij weryfikację T14.`
          : "Oczekiwanie na potwierdzenie jednej z transakcji...",
      ].join("\n");
      setRaceLog(summary);
      if (res.winningBlockNumber) {
        setRaceTxBlock(res.winningBlockNumber);
      }
      showBanner(
        "SUCCESS",
        `TEST T13 — Zakończono wyścig dla ${raceUuid}`,
        `Zwycięski blok: #${res.winningBlockNumber ?? "nieznany"}. Przejdź do kroku T14 po osiągnięciu finalizacji (~13 min na Sepolii).`,
        res.winningTxHash || undefined
      );
      await refreshBalancesAndSummary();
    } catch (err) {
      showBanner("REJECTED / FAILED", "Błąd testu konfliktu T13", extractReadableError(err));
    }
  };

  // Test T14: Weryfikacja stanu w bloku "finalized" na obu RPC
  const handleVerifyFinalizedT14 = async () => {
    try {
      const res = await checkFinalizedConsensusT14(raceUuid, raceTxBlock);
      setFinalizedResult(res);
      if (res.bothFinalized && res.ownersMatch) {
        showBanner(
          "SUCCESS",
          `TEST T14 — Konsensus FINALIZED potwierdzony (${raceUuid})`,
          `Blok transakcji (#${res.txBlockNumber}) ≤ blok sfinalizowany (#${res.primary.finalizedBlockNumber} / #${res.secondary.finalizedBlockNumber}). Oba RPC zwracają zwycięzcę: ${formatAddressLabel(res.primary.owner)}.`
        );
      } else {
        showBanner(
          "REJECTED / FAILED",
          `TEST T14 — Transakcja jeszcze nie jest w bloku FINALIZED`,
          `Blok transakcji: #${res.txBlockNumber}, obecny blok finalized: RPC #1 = #${res.primary.finalizedBlockNumber}, RPC #2 = #${res.secondary.finalizedBlockNumber}. Finalizacja na Sepolii trwa ~13 minut — odczekaj i sprawdź ponownie.`
        );
      }
    } catch (err) {
      showBanner("REJECTED / FAILED", "Błąd weryfikacji finalized (T14)", extractReadableError(err));
    }
  };

  return (
    <div style={{ maxWidth: 1280, margin: "0 auto", padding: "24px", fontFamily: "system-ui, sans-serif", color: "#e2e8f0", background: "#0b1120", minHeight: "100vh" }}>
      <header style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 16, borderBottom: "1px solid #1e293b", paddingBottom: 16, marginBottom: 20 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 22 }}>System Zarządzania Cyfrowymi Aktywami — Ethereum Sepolia (Chain ID: 11155111)</h1>
          <div style={{ fontSize: 13, color: "#94a3b8", marginTop: 4 }}>
            Kontrakt: <code>{CONTRACT_ADDRESS}</code> | Zero centralnej bazy (R11) | Historia w kontrakcie (R9)
          </div>
        </div>
        <label style={{ display: "flex", alignItems: "center", gap: 8, background: simulateRpcFailure ? "#7f1d1d" : "#1e293b", padding: "10px 14px", borderRadius: 8, cursor: "pointer", border: "1px solid #334155" }}>
          <input
            type="checkbox"
            checked={simulateRpcFailure}
            onChange={(e) => setSimulateRpcFailure(e.target.checked)}
          />
          <strong>Symuluj awarię RPC #1 (R12 — Failover na RPC #2)</strong>
        </label>
      </header>

      {banner && (
        <div
          style={{
            padding: 16,
            borderRadius: 8,
            marginBottom: 20,
            border: `1px solid ${banner.status === "SUCCESS" ? "#10b981" : banner.status === "PENDING" ? "#f59e0b" : "#ef4444"}`,
            background: banner.status === "SUCCESS" ? "#064e3b" : banner.status === "PENDING" ? "#451a03" : "#450a0a",
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 700 }}>
            <span>WYNIK OPERACJI: {banner.status} — {banner.title}</span>
            <span>{banner.timestamp}</span>
          </div>
          <div style={{ marginTop: 6, whiteSpace: "pre-wrap" }}>{banner.message}</div>
          {banner.txHash && (
            <div style={{ marginTop: 6, fontSize: 13 }}>
              txHash: <code>{banner.txHash}</code>{" "}
              <a href={`https://sepolia.etherscan.io/tx/${banner.txHash}`} target="_blank" rel="noreferrer" style={{ color: "#38bdf8" }}>
                (Etherscan Sepolia)
              </a>
            </div>
          )}
          {banner.rpcUsed && <div style={{ marginTop: 4, fontSize: 12, color: "#cbd5e1" }}>Węzeł: {banner.rpcUsed}</div>}
        </div>
      )}

      {/* PANEL UŻYTKOWNIKÓW I IZOLACJI KLUCZY (R7 / T7) */}
      <section style={{ background: "#111827", border: "1px solid #1e293b", borderRadius: 10, padding: 18, marginBottom: 20 }}>
        <h2 style={{ marginTop: 0, fontSize: 17 }}>Panel Ról, Izolacji Kluczy Prywatnych i Adresów Publicznych (R7 / T7)</h2>
        <p style={{ fontSize: 13, color: "#94a3b8", marginTop: 0 }}>
          Każdy użytkownik generuje swój klucz prywatny lokalnie we własnym oknie/profilu przeglądarki lub wczytuje wyłącznie swój plik portfela. Administrator zna jedynie publiczne adresy odbiorców.
        </p>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 12, marginBottom: 14 }}>
          {(["Admin", "Alice", "Bob", "Charlie"] as RoleName[]).map((role) => {
            const isSelected = activeRole === role;
            const hasLocalKey = role === "Admin" ? Boolean(adminPkInput) : Boolean(userWallets[role]?.privateKey);
            const displayAddr = role === "Admin" ? adminAddress : userWallets[role]?.address || publicDir[role];

            return (
              <div
                key={role}
                onClick={() => setActiveRole(role)}
                style={{
                  padding: 12,
                  borderRadius: 8,
                  cursor: "pointer",
                  border: isSelected ? "2px solid #3b82f6" : "1px solid #334155",
                  background: isSelected ? "#1e293b" : "#0f172a",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <strong>{role}</strong>
                  <span style={{ fontSize: 11, padding: "2px 6px", borderRadius: 4, background: hasLocalKey ? "#065f46" : "#374151", color: "#fff" }}>
                    {hasLocalKey ? "Klucz lokalny OK" : "Tylko adres pub."}
                  </span>
                </div>
                <div style={{ fontSize: 12, color: "#94a3b8", marginTop: 6, wordBreak: "break-all" }}>{displayAddr}</div>
                <div style={{ fontSize: 13, color: "#34d399", marginTop: 6 }}>Saldo: {balances[role]} ETH</div>

                {role !== "Admin" && (
                  <div style={{ display: "flex", gap: 6, marginTop: 8, flexWrap: "wrap" }} onClick={(e) => e.stopPropagation()}>
                    <button type="button" onClick={() => handleGenerateLocalWallet(role)} style={{ fontSize: 11, padding: "4px 6px" }}>
                      Generuj lokalnie
                    </button>
                    {hasLocalKey && (
                      <>
                        <button type="button" onClick={() => handleDownloadWalletFile(role)} style={{ fontSize: 11, padding: "4px 6px" }}>
                          Pobierz JSON
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            removeUserWallet(role);
                            setUserWallets(getStoredUserWallets());
                          }}
                          style={{ fontSize: 11, padding: "4px 6px" }}
                        >
                          Usuń klucz
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center", marginBottom: 12 }}>
          <label style={{ background: "#2563eb", color: "#fff", padding: "8px 12px", borderRadius: 6, cursor: "pointer", fontSize: 13 }}>
            Wczytaj pojedynczy plik portfela użytkownika (*.json)
            <input type="file" accept=".json" onChange={handleImportSingleWalletFile} style={{ display: "none" }} />
          </label>
          <button type="button" onClick={() => setStorageAuditJson(inspectLocalStorageSecuritySnapshot())} style={{ padding: "8px 12px" }}>
            Audyt izolacji localStorage (Test T7)
          </button>
          <button
            type="button"
            onClick={() => {
              clearAllLocalStorageKeys();
              setAdminPkInput("");
              setUserWallets({});
              setStorageAuditJson(null);
            }}
            style={{ padding: "8px 12px" }}
          >
            Wyczyść klucze z tego okna
          </button>
          <button type="button" onClick={refreshBalancesAndSummary} style={{ padding: "8px 12px" }}>
            Odśwież salda i listę aktywów
          </button>
        </div>

        <div>
          <label style={{ fontSize: 13, display: "block", marginBottom: 4 }}>
            Klucz prywatny Admina (wypełniaj WYŁĄCZNIE w oknie Administratora):
          </label>
          <input
            type="password"
            value={adminPkInput}
            onChange={(e) => handleSaveAdminKey(e.target.value)}
            placeholder="0x..."
            style={{ width: "100%", maxWidth: 520, padding: 8, borderRadius: 6, border: "1px solid #334155", background: "#0f172a", color: "#fff" }}
          />
        </div>

        {storageAuditJson && (
          <pre style={{ marginTop: 12, padding: 12, background: "#020617", border: "1px solid #334155", borderRadius: 6, fontSize: 12, overflowX: "auto" }}>
            {storageAuditJson}
          </pre>
        )}
      </section>

      {/* ZBIORCZY STAN POSIADANIA AKTYWÓW */}
      <section style={{ background: "#111827", border: "1px solid #1e293b", borderRadius: 10, padding: 18, marginBottom: 20 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
          <h2 style={{ margin: 0, fontSize: 17 }}>Wszystkie aktywa w kontrakcie i stan posiadania ({allAssets.length})</h2>
          {summaryMeta && <span style={{ fontSize: 12, color: "#94a3b8" }}>Blok #{summaryMeta.block}</span>}
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 12, marginBottom: 14 }}>
          {USER_ROLES.map((role) => {
            const addr = (userWallets[role]?.address || publicDir[role]).toLowerCase();
            const ownedAll = allAssets.filter((a) => a.owner.toLowerCase() === addr);
            const ownedActive = ownedAll.filter((a) => a.status === "ACTIVE");
            return (
              <div key={role} style={{ background: "#0f172a", padding: 12, borderRadius: 8, border: "1px solid #1e293b" }}>
                <strong>{role}</strong>
                <div style={{ fontSize: 13, marginTop: 4 }}>
                  Wszystkie: <strong>{ownedAll.length}</strong> | Tylko ACTIVE: <strong style={{ color: "#34d399" }}>{ownedActive.length}</strong>
                </div>
              </div>
            );
          })}
        </div>

        {allAssets.length > 0 && (
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
            <thead>
              <tr style={{ borderBottom: "1px solid #334155", textAlign: "left", color: "#94a3b8" }}>
                <th style={{ padding: 8 }}>UUID</th>
                <th style={{ padding: 8 }}>Aktualny właściciel</th>
                <th style={{ padding: 8 }}>Status</th>
              </tr>
            </thead>
            <tbody>
              {allAssets.map((a) => (
                <tr key={a.uuid} style={{ borderBottom: "1px solid #1e293b" }}>
                  <td style={{ padding: 8 }}>
                    <button type="button" onClick={() => { setInspectUuid(a.uuid); handleInspectAsset(a.uuid); }}>
                      {a.uuid}
                    </button>
                  </td>
                  <td style={{ padding: 8 }}>{formatAddressLabel(a.owner)}</td>
                  <td style={{ padding: 8, color: a.status === "ACTIVE" ? "#34d399" : "#f59e0b", fontWeight: 600 }}>{a.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {/* OPERACJE GŁÓWNE + PODGLĄD HISTORII */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 20, marginBottom: 20 }}>
        <section style={{ background: "#111827", border: "1px solid #1e293b", borderRadius: 10, padding: 18 }}>
          <h2 style={{ marginTop: 0, fontSize: 17 }}>Operacje na aktywach — Aktywny podpisujący: <span style={{ color: "#60a5fa" }}>{activeRole}</span></h2>

          <form onSubmit={handleIssue} style={{ marginBottom: 16, paddingBottom: 16, borderBottom: "1px solid #1e293b" }}>
            <h3 style={{ margin: "0 0 8px 0", fontSize: 15 }}>1. ISSUE (tylko Admin)</h3>
            <div style={{ display: "flex", gap: 8, marginBottom: 8 }}>
              <input value={issueUuid} onChange={(e) => setIssueUuid(e.target.value)} placeholder="UUID (np. A1)" style={{ padding: 8, flex: 1, background: "#0f172a", color: "#fff", border: "1px solid #334155" }} />
              <select value={issueRecipientRole} onChange={(e) => setIssueRecipientRole(e.target.value as any)} style={{ padding: 8, background: "#0f172a", color: "#fff", border: "1px solid #334155" }}>
                <option value="Alice">Alice</option>
                <option value="Bob">Bob</option>
                <option value="Charlie">Charlie</option>
                <option value="CUSTOM">Własny adres</option>
              </select>
            </div>
            <input value={issueCustomAddr} onChange={(e) => { setIssueCustomAddr(e.target.value); if (issueRecipientRole !== "CUSTOM") savePublicAddress(issueRecipientRole, e.target.value); }} placeholder="Adres odbiorcy 0x..." style={{ width: "100%", padding: 8, marginBottom: 8, background: "#0f172a", color: "#fff", border: "1px solid #334155" }} />
            <button type="submit" style={{ padding: "8px 14px", background: "#2563eb", color: "#fff", border: "none", borderRadius: 6 }}>Wykonaj ISSUE</button>
          </form>

          <form onSubmit={handleTransfer} style={{ marginBottom: 16, paddingBottom: 16, borderBottom: "1px solid #1e293b" }}>
            <h3 style={{ margin: "0 0 8px 0", fontSize: 15 }}>2. TRANSFER (tylko właściciel, status ACTIVE)</h3>
            <div style={{ display: "flex", gap: 8, marginBottom: 8 }}>
              <input value={transferUuid} onChange={(e) => setTransferUuid(e.target.value)} placeholder="UUID" style={{ padding: 8, flex: 1, background: "#0f172a", color: "#fff", border: "1px solid #334155" }} />
              <select value={transferRecipientRole} onChange={(e) => setTransferRecipientRole(e.target.value as any)} style={{ padding: 8, background: "#0f172a", color: "#fff", border: "1px solid #334155" }}>
                <option value="Alice">Alice</option>
                <option value="Bob">Bob</option>
                <option value="Charlie">Charlie</option>
                <option value="CUSTOM">Własny adres</option>
              </select>
            </div>
            <input value={transferCustomAddr} onChange={(e) => setTransferCustomAddr(e.target.value)} placeholder="Adres odbiorcy 0x..." style={{ width: "100%", padding: 8, marginBottom: 8, background: "#0f172a", color: "#fff", border: "1px solid #334155" }} />
            <button type="submit" style={{ padding: "8px 14px", background: "#2563eb", color: "#fff", border: "none", borderRadius: 6 }}>Wykonaj TRANSFER</button>
          </form>

          <form onSubmit={handleRedeem}>
            <h3 style={{ margin: "0 0 8px 0", fontSize: 15 }}>3. REDEEM (tylko właściciel, nieodwracalne)</h3>
            <div style={{ display: "flex", gap: 8 }}>
              <input value={redeemUuid} onChange={(e) => setRedeemUuid(e.target.value)} placeholder="UUID" style={{ padding: 8, flex: 1, background: "#0f172a", color: "#fff", border: "1px solid #334155" }} />
              <button type="submit" style={{ padding: "8px 14px", background: "#2563eb", color: "#fff", border: "none", borderRadius: 6 }}>Wykonaj REDEEM</button>
            </div>
          </form>
        </section>

        <section style={{ background: "#111827", border: "1px solid #1e293b", borderRadius: 10, padding: 18 }}>
          <h2 style={{ marginTop: 0, fontSize: 17 }}>Podgląd stanu i historii z kontraktu (R2, R9, T11)</h2>
          <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
            <input value={inspectUuid} onChange={(e) => setInspectUuid(e.target.value)} placeholder="UUID" style={{ padding: 8, width: 120, background: "#0f172a", color: "#fff", border: "1px solid #334155" }} />
            <button type="button" onClick={() => handleInspectAsset(inspectUuid)}>Sprawdź stan i historię</button>
            <button type="button" onClick={handleCompareBothRpcsT11}>Porównaj RPC #1 i #2 (T11)</button>
          </div>

          {assetDetails && (
            <div style={{ background: "#0f172a", padding: 12, borderRadius: 8, marginBottom: 12 }}>
              <div><strong>UUID:</strong> {assetDetails.uuid} (Blok #{assetDetails.blockNumber})</div>
              <div><strong>Właściciel:</strong> {formatAddressLabel(assetDetails.owner)}</div>
              <div><strong>Status:</strong> <span style={{ color: assetDetails.status === "ACTIVE" ? "#34d399" : "#f59e0b" }}>{assetDetails.status}</span></div>
              <div style={{ fontSize: 12, color: "#94a3b8", marginTop: 4 }}>Źródło: {assetDetails.sourceRpcLabel}</div>
            </div>
          )}

          {secondaryCompareDetails && (
            <div style={{ background: "#0f172a", padding: 12, borderRadius: 8, marginBottom: 12, border: "1px solid #3b82f6" }}>
              <div><strong>Odczyt z RPC #2 (Secondary):</strong> Blok #{secondaryCompareDetails.blockNumber}</div>
              <div><strong>Właściciel:</strong> {formatAddressLabel(secondaryCompareDetails.owner)} | <strong>Status:</strong> {secondaryCompareDetails.status}</div>
            </div>
          )}

          {assetDetails && (
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
              <thead>
                <tr style={{ borderBottom: "1px solid #334155", textAlign: "left", color: "#94a3b8" }}>
                  <th style={{ padding: 6 }}>#</th>
                  <th style={{ padding: 6 }}>Akcja</th>
                  <th style={{ padding: 6 }}>Od</th>
                  <th style={{ padding: 6 }}>Do</th>
                  <th style={{ padding: 6 }}>Blok / Czas</th>
                </tr>
              </thead>
              <tbody>
                {assetDetails.history.map((h, i) => (
                  <tr key={i} style={{ borderBottom: "1px solid #1e293b" }}>
                    <td style={{ padding: 6 }}>{i + 1}</td>
                    <td style={{ padding: 6 }}><strong>{h.action}</strong></td>
                    <td style={{ padding: 6 }}>{h.action === "ISSUE" ? "-" : formatAddressLabel(h.from)}</td>
                    <td style={{ padding: 6 }}>{formatAddressLabel(h.to)}</td>
                    <td style={{ padding: 6 }}>#{h.blockNumber}<br />{new Date(h.timestamp * 1000).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>

      {/* TESTY NISKOPOZIOMOWE: T7, T8, T13, T14 */}
      <section style={{ background: "#111827", border: "1px solid #1e293b", borderRadius: 10, padding: 18 }}>
        <h2 style={{ marginTop: 0, fontSize: 17 }}>Testy Niskopoziomowe: Podpis, Replay (T7, T8) oraz Konflikt i Finalizacja (T13, T14)</h2>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 20 }}>
          <div style={{ background: "#0f172a", padding: 14, borderRadius: 8 }}>
            <h3 style={{ marginTop: 0, fontSize: 15 }}>T7 & T8: Niepodpisana transakcja oraz Replay Attack</h3>
            <button type="button" onClick={handleTestUnsignedT7} style={{ marginBottom: 12, padding: "8px 12px" }}>
              Test T7: Wyślij transfer bez podpisu (Unsigned TX)
            </button>

            <div style={{ display: "flex", gap: 8, marginBottom: 8 }}>
              <input value={rawTxUuid} onChange={(e) => setRawTxUuid(e.target.value)} placeholder="UUID (np. A2)" style={{ padding: 6, width: 100, background: "#020617", color: "#fff", border: "1px solid #334155" }} />
              <input value={rawTxRecipient} onChange={(e) => setRawTxRecipient(e.target.value)} placeholder="Adres odbiorcy" style={{ padding: 6, flex: 1, background: "#020617", color: "#fff", border: "1px solid #334155" }} />
            </div>
            <div style={{ display: "flex", gap: 8, marginBottom: 8 }}>
              <button type="button" onClick={handleSendSignedRawT8} style={{ padding: "8px 10px" }}>1. Utwórz i wyślij Raw TX</button>
              <button type="button" onClick={handleReplayRawT8} style={{ padding: "8px 10px", background: "#991b1b", color: "#fff", border: "none", borderRadius: 4 }}>
                2. Ponownie wyślij ten sam Raw TX (T8 Replay)
              </button>
            </div>
            <textarea
              value={savedRawTxHex}
              onChange={(e) => setSavedRawTxHex(e.target.value)}
              rows={3}
              placeholder="0x02f8... (podpisana surowa transakcja Raw TX)"
              style={{ width: "100%", padding: 6, background: "#020617", color: "#94a3b8", border: "1px solid #334155", fontSize: 11 }}
            />
          </div>

          <div style={{ background: "#0f172a", padding: 14, borderRadius: 8 }}>
            <h3 style={{ marginTop: 0, fontSize: 15 }}>T13 & T14: Wyścig z tym samym nonce i weryfikacja bloku FINALIZED</h3>
            <div style={{ display: "flex", gap: 8, marginBottom: 8, alignItems: "center" }}>
              <input value={raceUuid} onChange={(e) => setRaceUuid(e.target.value)} placeholder="UUID (np. A5)" style={{ padding: 6, width: 100, background: "#020617", color: "#fff", border: "1px solid #334155" }} />
              <button type="button" onClick={handleStartConflictRaceT13} style={{ padding: "8px 12px", background: "#2563eb", color: "#fff", border: "none", borderRadius: 4 }}>
                T13: Wyślij konflikt (T1→Bob na RPC#1, T2→Charlie na RPC#2)
              </button>
            </div>
            {raceLog && <pre style={{ fontSize: 11, background: "#020617", padding: 8, borderRadius: 4, whiteSpace: "pre-wrap" }}>{raceLog}</pre>}

            <div style={{ display: "flex", gap: 8, marginTop: 10, alignItems: "center" }}>
              <label style={{ fontSize: 12 }}>Blok zwycięskiej tx:</label>
              <input type="number" value={raceTxBlock} onChange={(e) => setRaceTxBlock(Number(e.target.value))} style={{ padding: 6, width: 110, background: "#020617", color: "#fff", border: "1px solid #334155" }} />
              <button type="button" onClick={handleVerifyFinalizedT14} style={{ padding: "8px 12px" }}>
                T14: Sprawdź stan w bloku FINALIZED (oba RPC)
              </button>
            </div>

            {finalizedResult && (
              <div style={{ marginTop: 10, fontSize: 12, background: "#020617", padding: 10, borderRadius: 6, border: `1px solid ${finalizedResult.bothFinalized ? "#10b981" : "#f59e0b"}` }}>
                <div><strong>Warunek finalizacji (txBlock ≤ finalizedBlock):</strong> {finalizedResult.bothFinalized ? "SPEŁNIONY (FINALIZED)" : "OCZEKIWANIE (~13 min na Sepolii)"}</div>
                <div style={{ marginTop: 6 }}>
                  <strong>{finalizedResult.primary.rpcLabel}:</strong><br />
                  Właściciel (finalized): {formatAddressLabel(finalizedResult.primary.owner)} | Blok finalized: #{finalizedResult.primary.finalizedBlockNumber}<br />
                  Hash bloku finalized: <code>{finalizedResult.primary.finalizedBlockHash}</code>
                </div>
                <div style={{ marginTop: 6 }}>
                  <strong>{finalizedResult.secondary.rpcLabel}:</strong><br />
                  Właściciel (finalized): {formatAddressLabel(finalizedResult.secondary.owner)} | Blok finalized: #{finalizedResult.secondary.finalizedBlockNumber}<br />
                  Hash bloku finalized: <code>{finalizedResult.secondary.finalizedBlockHash}</code>
                </div>
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}

export default App;