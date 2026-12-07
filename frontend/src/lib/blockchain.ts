import { ethers } from "ethers";
import AssetRegistryAbi from "../abi/AssetRegistry.json";
import {
  AssetDetails,
  AssetStatus,
  FinalizedComparisonResult,
  HistoryEventItem,
} from "../types";

export const RPC_PRIMARY_URL = import.meta.env.VITE_RPC_PRIMARY as string;
export const RPC_SECONDARY_URL = import.meta.env.VITE_RPC_SECONDARY as string;
export const CONTRACT_ADDRESS = import.meta.env.VITE_CONTRACT_ADDRESS as string;
export const EXPECTED_CHAIN_ID = 11155111n;

const ACTION_MAP: Record<number, "ISSUE" | "TRANSFER" | "REDEEM"> = {
  0: "ISSUE",
  1: "TRANSFER",
  2: "REDEEM",
};

export function extractReadableError(err: unknown): string {
  if (!err) return "Nieznany błąd";
  if (typeof err === "string") return err;
  const anyErr = err as Record<string, any>;
  if (anyErr?.reason) return String(anyErr.reason);
  if (anyErr?.info?.error?.message) return String(anyErr.info.error.message);
  if (anyErr?.error?.message) return String(anyErr.error.message);
  if (anyErr?.shortMessage) return String(anyErr.shortMessage);
  if (anyErr?.message) return String(anyErr.message);
  return String(err);
}

export function getProvider(useSecondary: boolean, simulatePrimaryFailure = false): ethers.JsonRpcProvider {
  if (!useSecondary && simulatePrimaryFailure) {
    throw new Error("Symulowana awaria RPC #1 (Primary) — aktywne przełączenie na RPC #2 (Secondary).");
  }
  const url = useSecondary ? RPC_SECONDARY_URL : RPC_PRIMARY_URL;
  if (!url) {
    throw new Error(useSecondary ? "Brak VITE_RPC_SECONDARY w frontend/.env" : "Brak VITE_RPC_PRIMARY w frontend/.env");
  }
  return new ethers.JsonRpcProvider(url);
}

export function getActiveProvider(simulatePrimaryFailure: boolean): {
  provider: ethers.JsonRpcProvider;
  rpcLabel: string;
  isSecondary: boolean;
} {
  if (simulatePrimaryFailure) {
    return {
      provider: getProvider(true, false),
      rpcLabel: `RPC #2 (Secondary / Failover) (${RPC_SECONDARY_URL})`,
      isSecondary: true,
    };
  }
  return {
    provider: getProvider(false, false),
    rpcLabel: `RPC #1 (Primary) (${RPC_PRIMARY_URL})`,
    isSecondary: false,
  };
}

export function getReadContract(provider: ethers.Provider): ethers.Contract {
  if (!CONTRACT_ADDRESS) {
    throw new Error("Brak VITE_CONTRACT_ADDRESS w frontend/.env");
  }
  return new ethers.Contract(CONTRACT_ADDRESS, AssetRegistryAbi, provider);
}

export function getWriteContract(privateKey: string, provider: ethers.Provider): ethers.Contract {
  const wallet = new ethers.Wallet(privateKey, provider);
  return new ethers.Contract(CONTRACT_ADDRESS, AssetRegistryAbi, wallet);
}

export async function fetchAssetDetails(
  uuid: string,
  simulatePrimaryFailure: boolean,
  forceSecondary = false
): Promise<AssetDetails> {
  const { provider, rpcLabel } = forceSecondary
    ? { provider: getProvider(true, false), rpcLabel: `RPC #2 (Secondary) (${RPC_SECONDARY_URL})` }
    : getActiveProvider(simulatePrimaryFailure);

  const contract = getReadContract(provider);
  const blockNumber = await provider.getBlockNumber();

  const exists: boolean = await contract.assetExists(uuid);
  if (!exists) {
    throw new Error(`Aktywo o UUID "${uuid}" nie istnieje w kontrakcie.`);
  }

  // Pojedyncze wywołania view — zero skanowania eth_getLogs!
  const [assetRaw, historyRaw] = await Promise.all([
    contract.getAsset(uuid),
    contract.getAssetHistory(uuid),
  ]);

  const status: AssetStatus = Number(assetRaw[2]) === 0 ? "ACTIVE" : "REDEEMED";

  const history: HistoryEventItem[] = historyRaw.map((item: any) => ({
    action: ACTION_MAP[Number(item.action)] || "ISSUE",
    from: String(item.from),
    to: String(item.to),
    timestamp: Number(item.timestamp),
    blockNumber: Number(item.blockNumber),
  }));

  return {
    uuid: String(assetRaw[0]),
    owner: String(assetRaw[1]),
    status,
    history,
    sourceRpcLabel: rpcLabel,
    blockNumber,
  };
}

export async function fetchAllAssetsSummary(simulatePrimaryFailure: boolean): Promise<{
  assets: Array<{ uuid: string; owner: string; status: AssetStatus }>;
  blockNumber: number;
  rpcLabel: string;
}> {
  const { provider, rpcLabel } = getActiveProvider(simulatePrimaryFailure);
  const contract = getReadContract(provider);
  const [uuids, blockNumber] = await Promise.all([
    contract.getAllAssetUuids() as Promise<string[]>,
    provider.getBlockNumber(),
  ]);

  const assets = await Promise.all(
    uuids.map(async (uuid) => {
      const data = await contract.getAsset(uuid);
      return {
        uuid: String(data[0]),
        owner: String(data[1]),
        status: (Number(data[2]) === 0 ? "ACTIVE" : "REDEEMED") as AssetStatus,
      };
    })
  );

  return { assets, blockNumber, rpcLabel };
}

export async function executeIssue(
  adminPrivateKey: string,
  uuid: string,
  recipientAddress: string,
  simulatePrimaryFailure: boolean
) {
  const { provider, rpcLabel } = getActiveProvider(simulatePrimaryFailure);
  const contract = getWriteContract(adminPrivateKey, provider);
  const tx = await contract.issue(uuid.trim(), recipientAddress.trim());
  const receipt = await tx.wait();
  return { txHash: tx.hash as string, blockNumber: receipt.blockNumber as number, rpcLabel };
}

export async function executeTransfer(
  senderPrivateKey: string,
  uuid: string,
  recipientAddress: string,
  simulatePrimaryFailure: boolean
) {
  const { provider, rpcLabel } = getActiveProvider(simulatePrimaryFailure);
  const contract = getWriteContract(senderPrivateKey, provider);
  const tx = await contract.transfer(uuid.trim(), recipientAddress.trim());
  const receipt = await tx.wait();
  return { txHash: tx.hash as string, blockNumber: receipt.blockNumber as number, rpcLabel };
}

export async function executeRedeem(
  ownerPrivateKey: string,
  uuid: string,
  simulatePrimaryFailure: boolean
) {
  const { provider, rpcLabel } = getActiveProvider(simulatePrimaryFailure);
  const contract = getWriteContract(ownerPrivateKey, provider);
  const tx = await contract.redeem(uuid.trim());
  const receipt = await tx.wait();
  return { txHash: tx.hash as string, blockNumber: receipt.blockNumber as number, rpcLabel };
}

// Test T7: Próba wysłania niepodpisanej transakcji transferu
export async function buildAndBroadcastUnsignedTransfer(
  fromAddress: string,
  uuid: string,
  toAddress: string,
  simulatePrimaryFailure: boolean
) {
  const { provider, rpcLabel } = getActiveProvider(simulatePrimaryFailure);
  const iface = new ethers.Interface(AssetRegistryAbi);
  const data = iface.encodeFunctionData("transfer", [uuid.trim(), toAddress.trim()]);
  const nonce = await provider.getTransactionCount(fromAddress, "pending");
  const feeData = await provider.getFeeData();

  const unsignedTx = ethers.Transaction.from({
    to: CONTRACT_ADDRESS,
    data,
    nonce,
    chainId: EXPECTED_CHAIN_ID,
    gasLimit: 120000n,
    maxFeePerGas: feeData.maxFeePerGas ?? ethers.parseUnits("20", "gwei"),
    maxPriorityFeePerGas: feeData.maxPriorityFeePerGas ?? ethers.parseUnits("2", "gwei"),
  });

  const serializedUnsigned = unsignedTx.unsignedSerialized;
  const response = await provider.broadcastTransaction(serializedUnsigned);
  await response.wait();
  return { txHash: response.hash, rpcLabel };
}

// Test T8: Generowanie i wysyłka surowej podpisanej transakcji (Raw TX)
export async function createAndSendSignedRawTransfer(
  senderPrivateKey: string,
  uuid: string,
  toAddress: string,
  simulatePrimaryFailure: boolean
) {
  const { provider, rpcLabel } = getActiveProvider(simulatePrimaryFailure);
  const wallet = new ethers.Wallet(senderPrivateKey, provider);
  const iface = new ethers.Interface(AssetRegistryAbi);
  const data = iface.encodeFunctionData("transfer", [uuid.trim(), toAddress.trim()]);
  const nonce = await provider.getTransactionCount(wallet.address, "pending");
  const feeData = await provider.getFeeData();

  const signedRawHex = await wallet.signTransaction({
    to: CONTRACT_ADDRESS,
    data,
    nonce,
    chainId: EXPECTED_CHAIN_ID,
    gasLimit: 120000n,
    maxFeePerGas: feeData.maxFeePerGas ?? ethers.parseUnits("20", "gwei"),
    maxPriorityFeePerGas: feeData.maxPriorityFeePerGas ?? ethers.parseUnits("2", "gwei"),
  });

  const response = await provider.broadcastTransaction(signedRawHex);
  const receipt = await response.wait();
  return {
    signedRawHex,
    txHash: response.hash,
    blockNumber: receipt?.blockNumber,
    rpcLabel,
  };
}

// Test T8 (Poprawka #3): Jednoznaczne odrzucenie Replay Attack
export async function replaySignedRawTransaction(
  rawTxHex: string,
  simulatePrimaryFailure: boolean
): Promise<{
  rejected: boolean;
  reason: string;
  txHash?: string;
  rpcLabel: string;
}> {
  const { provider, rpcLabel } = getActiveProvider(simulatePrimaryFailure);
  const parsed = ethers.Transaction.from(rawTxHex.trim());

  if (!parsed.hash || !parsed.from) {
    return {
      rejected: true,
      reason: "REJECTED (replay): Nieprawidłowy format surowej transakcji hex.",
      rpcLabel,
    };
  }

  // 1. Sprawdź, czy transakcja o tym hashu jest już w sieci lub mempoolu
  const existingTx = await provider.getTransaction(parsed.hash);
  if (existingTx) {
    return {
      rejected: true,
      txHash: parsed.hash,
      reason: `REJECTED (replay): Transakcja o hashu ${parsed.hash} już istnieje w sieci (blok: ${existingTx.blockNumber ?? "pending"}). Ponowna emisja zablokowana.`,
      rpcLabel,
    };
  }

  // 2. Sprawdź, czy nonce transakcji jest niższy od bieżącego nonce nadawcy
  const currentNonce = await provider.getTransactionCount(parsed.from, "latest");
  if (parsed.nonce < currentNonce) {
    return {
      rejected: true,
      txHash: parsed.hash,
      reason: `REJECTED (replay): Nonce transakcji (${parsed.nonce}) jest niższy niż bieżący nonce konta nadawcy (${currentNonce}).`,
      rpcLabel,
    };
  }

  // 3. Próba emisji do RPC (węzeł odrzuci duplikat/nonce)
  try {
    const response = await provider.broadcastTransaction(rawTxHex.trim());
    await response.wait();
    return {
      rejected: false,
      txHash: response.hash,
      reason: "Transakcja zaakceptowana przez sieć.",
      rpcLabel,
    };
  } catch (err) {
    return {
      rejected: true,
      txHash: parsed.hash,
      reason: `REJECTED (replay): Węzeł RPC odrzucił transakcję — ${extractReadableError(err)}`,
      rpcLabel,
    };
  }
}

// Test T13: Jednoczesna wysyłka dwóch sprzecznych transakcji (ten sam nonce) na dwa różne RPC
export async function executeConflictRaceT13(
  alicePrivateKey: string,
  uuid: string,
  bobAddress: string,
  charlieAddress: string
) {
  const primaryProvider = getProvider(false, false);
  const secondaryProvider = getProvider(true, false);

  const walletPrimary = new ethers.Wallet(alicePrivateKey, primaryProvider);
  const walletSecondary = new ethers.Wallet(alicePrivateKey, secondaryProvider);

  const sharedNonce = await primaryProvider.getTransactionCount(walletPrimary.address, "pending");
  const feeData = await primaryProvider.getFeeData();
  const iface = new ethers.Interface(AssetRegistryAbi);

  const tx1Raw = await walletPrimary.signTransaction({
    to: CONTRACT_ADDRESS,
    data: iface.encodeFunctionData("transfer", [uuid.trim(), bobAddress.trim()]),
    nonce: sharedNonce,
    chainId: EXPECTED_CHAIN_ID,
    gasLimit: 120000n,
    maxFeePerGas: feeData.maxFeePerGas ?? ethers.parseUnits("25", "gwei"),
    maxPriorityFeePerGas: feeData.maxPriorityFeePerGas ?? ethers.parseUnits("2", "gwei"),
  });

  const tx2Raw = await walletSecondary.signTransaction({
    to: CONTRACT_ADDRESS,
    data: iface.encodeFunctionData("transfer", [uuid.trim(), charlieAddress.trim()]),
    nonce: sharedNonce,
    chainId: EXPECTED_CHAIN_ID,
    gasLimit: 120000n,
    maxFeePerGas: feeData.maxFeePerGas ?? ethers.parseUnits("25", "gwei"),
    maxPriorityFeePerGas: feeData.maxPriorityFeePerGas ?? ethers.parseUnits("2", "gwei"),
  });

  const [resPrimary, resSecondary] = await Promise.allSettled([
    primaryProvider.broadcastTransaction(tx1Raw),
    secondaryProvider.broadcastTransaction(tx2Raw),
  ]);

  let winningTxHash: string | null = null;
  let winningBlockNumber: number | null = null;

  const waitPromises: Promise<void>[] = [];

  if (resPrimary.status === "fulfilled") {
    waitPromises.push(
      resPrimary.value.wait().then((rcpt) => {
        if (rcpt && rcpt.status === 1) {
          winningTxHash = resPrimary.value.hash;
          winningBlockNumber = rcpt.blockNumber;
        }
      }).catch(() => {})
    );
  }

  if (resSecondary.status === "fulfilled") {
    waitPromises.push(
      resSecondary.value.wait().then((rcpt) => {
        if (rcpt && rcpt.status === 1) {
          winningTxHash = resSecondary.value.hash;
          winningBlockNumber = rcpt.blockNumber;
        }
      }).catch(() => {})
    );
  }

  await Promise.all(waitPromises);

  return {
    sharedNonce,
    tx1Outcome:
      resPrimary.status === "fulfilled"
        ? `Wysłano na RPC #1 (hash: ${resPrimary.value.hash})`
        : `Odrzucono przez RPC #1: ${extractReadableError(resPrimary.reason)}`,
    tx2Outcome:
      resSecondary.status === "fulfilled"
        ? `Wysłano na RPC #2 (hash: ${resSecondary.value.hash})`
        : `Odrzucono przez RPC #2: ${extractReadableError(resSecondary.reason)}`,
    winningTxHash,
    winningBlockNumber,
  };
}

// Test T14 (Poprawka #2): Odczyt ze stanu "finalized" na obu RPC + warunek txBlock <= finalizedBlock
export async function checkFinalizedConsensusT14(
  uuid: string,
  txBlockNumber: number
): Promise<FinalizedComparisonResult> {
  const primaryProvider = getProvider(false, false);
  const secondaryProvider = getProvider(true, false);

  const [finalizedPrimary, finalizedSecondary] = await Promise.all([
    primaryProvider.getBlock("finalized"),
    secondaryProvider.getBlock("finalized"),
  ]);

  if (!finalizedPrimary || !finalizedSecondary) {
    throw new Error("Nie udało się pobrać bloku 'finalized' z jednego z węzłów RPC.");
  }

  const contractPrimary = getReadContract(primaryProvider);
  const contractSecondary = getReadContract(secondaryProvider);

  const [assetPrimary, assetSecondary] = await Promise.all([
    contractPrimary.getAsset(uuid.trim(), { blockTag: "finalized" }),
    contractSecondary.getAsset(uuid.trim(), { blockTag: "finalized" }),
  ]);

  const ownerPrimary = String(assetPrimary[1]);
  const ownerSecondary = String(assetSecondary[1]);
  const statusPrimary: AssetStatus = Number(assetPrimary[2]) === 0 ? "ACTIVE" : "REDEEMED";
  const statusSecondary: AssetStatus = Number(assetSecondary[2]) === 0 ? "ACTIVE" : "REDEEMED";

  const includedPrimary = txBlockNumber > 0 && txBlockNumber <= finalizedPrimary.number;
  const includedSecondary = txBlockNumber > 0 && txBlockNumber <= finalizedSecondary.number;

  return {
    uuid: uuid.trim(),
    txBlockNumber,
    primary: {
      rpcLabel: "RPC #1 (Primary - Alchemy)",
      owner: ownerPrimary,
      status: statusPrimary,
      finalizedBlockNumber: finalizedPrimary.number,
      finalizedBlockHash: finalizedPrimary.hash || "brak",
      isTxIncludedInFinalized: includedPrimary,
    },
    secondary: {
      rpcLabel: "RPC #2 (Secondary - QuickNode)",
      owner: ownerSecondary,
      status: statusSecondary,
      finalizedBlockNumber: finalizedSecondary.number,
      finalizedBlockHash: finalizedSecondary.hash || "brak",
      isTxIncludedInFinalized: includedSecondary,
    },
    bothFinalized: includedPrimary && includedSecondary,
    ownersMatch: ownerPrimary.toLowerCase() === ownerSecondary.toLowerCase(),
  };
}