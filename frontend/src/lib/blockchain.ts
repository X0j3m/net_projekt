import { ethers } from "ethers";
import AssetRegistryArtifact from "../abi/AssetRegistry.json";
import type {
  AssetHistoryEvent,
  AssetState,
  AssetStatus,
  ConflictExecutionResult,
  ConflictPreparedPair,
  MultiRpcSnapshot,
  NetworkConfig,
  RegistryAssetItem,
  RegistryAssetsSnapshot,
} from "../types";

export const ASSET_REGISTRY_ABI = AssetRegistryArtifact.abi;
const STATUS_MAP: AssetStatus[] = ["ACTIVE", "REDEEMED"];
/**
 * Gas limit used only for the deliberately invalid (unsigned) T7 transaction.
 * Real transfers never use a hardcoded limit: gas costs differ between networks
 * (e.g. Sepolia after the Glamsterdam fork / EIP-8037 charges much more for new
 * storage slots than a local Hardhat node), so the limit is estimated by the RPC node.
 */
const UNSIGNED_TX_GAS_LIMIT = 500000n;

/**
 * Estimates gas for transfer(uuid, to) sent by `from`, using the network's own gas rules,
 * plus a 30% safety margin. If the transfer would be rejected by the contract
 * (e.g. sender is not the owner), the contract's revert reason is thrown BEFORE signing,
 * so no nonce is wasted on a transaction that is bound to fail.
 */
async function estimateTransferGas(
  provider: ethers.JsonRpcProvider,
  from: string,
  contractAddress: string,
  data: string
): Promise<bigint> {
  const estimate = await provider.estimateGas({ from, to: contractAddress, data });
  return (estimate * 13n) / 10n;
}

export function createProvider(rpcUrl: string, chainId = 11155111): ethers.JsonRpcProvider {
  if (!rpcUrl) {
    throw new Error("Brak skonfigurowanego adresu RPC.");
  }
  // cacheTimeout: -1 disables ethers' 250 ms response cache, so a read issued right after
  // a transaction (e.g. receipt or state check) never returns a stale value.
  return new ethers.JsonRpcProvider(rpcUrl, chainId, { staticNetwork: true, cacheTimeout: -1 });
}

export interface ActiveRpcInfo {
  label: string;
  url: string;
  /** true when the app is NOT using RPC #1 (simulated outage or automatic failover) */
  failover: boolean;
}

const RPC_HEALTH_TIMEOUT_MS = 4000;
const RPC_HEALTHY_TTL_MS = 10_000;
const RPC_UNHEALTHY_TTL_MS = 30_000;
const rpcHealthCache = new Map<string, { healthy: boolean; until: number }>();

/** Marks an RPC endpoint as unavailable so the next operation fails over automatically. */
export function markRpcUnhealthy(url: string): void {
  if (url) rpcHealthCache.set(url, { healthy: false, until: Date.now() + RPC_UNHEALTHY_TTL_MS });
}

/** Returns true for errors caused by the RPC endpoint itself (not by contract logic). */
export function isRpcConnectivityError(err: unknown): boolean {
  const code = (err as { code?: unknown })?.code;
  if (code === "NETWORK_ERROR" || code === "TIMEOUT" || code === "SERVER_ERROR") return true;
  const msg = formatRpcError(err).toLowerCase();
  return (
    msg.includes("failed to fetch") ||
    msg.includes("fetch failed") ||
    msg.includes("network error") ||
    msg.includes("econnrefused") ||
    msg.includes("enotfound")
  );
}

async function isRpcHealthy(url: string, chainId: number): Promise<boolean> {
  if (!url) return false;
  const cached = rpcHealthCache.get(url);
  if (cached && cached.until > Date.now()) return cached.healthy;

  const provider = createProvider(url, chainId);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      provider.getBlockNumber(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), RPC_HEALTH_TIMEOUT_MS);
      }),
    ]);
    rpcHealthCache.set(url, { healthy: true, until: Date.now() + RPC_HEALTHY_TTL_MS });
    return true;
  } catch {
    markRpcUnhealthy(url);
    return false;
  } finally {
    if (timer) clearTimeout(timer);
    provider.destroy();
  }
}

/**
 * R12: picks the RPC endpoint used for reads and writes.
 * RPC #1 is used when it responds; if it is unreachable (or its outage is simulated),
 * the application automatically continues through the independent RPC #2.
 */
export async function resolveActiveRpc(
  config: NetworkConfig,
  simulatePrimaryOutage: boolean
): Promise<ActiveRpcInfo> {
  if (!simulatePrimaryOutage && (await isRpcHealthy(config.rpcPrimary, config.chainId))) {
    return { label: "RPC #1 (Primary)", url: config.rpcPrimary, failover: false };
  }
  if (await isRpcHealthy(config.rpcSecondary, config.chainId)) {
    return {
      label: simulatePrimaryOutage
        ? "RPC #2 (Secondary — symulowana awaria RPC #1)"
        : "RPC #2 (Secondary — automatyczny failover, RPC #1 nie odpowiada)",
      url: config.rpcSecondary,
      failover: true,
    };
  }
  throw new Error(
    simulatePrimaryOutage
      ? "Symulacja awarii RPC #1 jest aktywna, a RPC #2 nie odpowiada lub nie jest skonfigurowane."
      : "Żaden z punktów RPC (RPC #1, RPC #2) nie odpowiada. Sprawdź konfigurację i połączenie."
  );
}

type RpcErrorLike = {
  reason?: unknown;
  shortMessage?: unknown;
  message?: unknown;
  error?: {
    code?: unknown;
    message?: unknown;
  };
  info?: {
    error?: {
      code?: unknown;
      message?: unknown;
    };
    responseStatus?: unknown;
    responseBody?: unknown;
  };
};

/**
 * Extracts a detailed RPC error message instead of ethers' generic "could not coalesce error".
 */
export function formatRpcError(err: unknown): string {
  if (!err) return "Nieznany błąd";
  if (typeof err === "string") return err;
  const error = err as RpcErrorLike;

  const infoErrorMsg =
    typeof error?.info?.error?.message === "string" ? error.info.error.message.trim() : "";
  const nestedErrorMsg =
    typeof error?.error?.message === "string" ? error.error.message.trim() : "";
  const message = typeof error?.message === "string" ? error.message.trim() : "";
  const responseStatus =
    typeof error?.info?.responseStatus === "string" ? error.info.responseStatus.trim() : "";
  const responseBody =
    typeof error?.info?.responseBody === "string" ? error.info.responseBody.trim() : "";

  if (infoErrorMsg) {
    const code = error?.info?.error?.code;
    return code !== undefined ? `[RPC ${String(code)}] ${infoErrorMsg}` : infoErrorMsg;
  }
  if (nestedErrorMsg) {
    return nestedErrorMsg;
  }
  if (message && message !== "could not coalesce error") {
    return message;
  }
  if (responseStatus || responseBody) {
    return [responseStatus, responseBody].filter(Boolean).join(": ");
  }
  if (message) {
    return message;
  }

  const shortMsg = typeof error?.shortMessage === "string" ? error.shortMessage.trim() : "";
  return shortMsg || String(err);
}

export function parseEthersError(err: unknown): string {
  if (!err) return "Nieznany błąd";
  const e = err as RpcErrorLike;
  if (typeof e.reason === "string" && e.reason.trim()) {
    return e.reason.trim();
  }
  return formatRpcError(err);
}

const ZERO_ADDRESS = ethers.ZeroAddress;
const OP_TYPES: AssetHistoryEvent["type"][] = ["ISSUE", "TRANSFER", "REDEEM"];

type OnChainOperation = {
  opId: bigint;
  opType: bigint;
  from: string;
  to: string;
  blockNumber: bigint;
  timestamp: bigint;
};

/**
 * R9: reads the full chronological history of an asset with a single contract call
 * (getHistory), independently of how many blocks have passed since deployment.
 * Transaction hashes are attached afterwards by querying logs of only the blocks
 * that contain operations of this asset (indexed uuid topic).
 */
export async function readAssetHistory(
  provider: ethers.JsonRpcProvider,
  contract: ethers.Contract,
  uuid: string
): Promise<AssetHistoryEvent[]> {
  const ops = (await contract.getHistory(uuid)) as OnChainOperation[];
  const history: AssetHistoryEvent[] = ops.map((op) => {
    const type = OP_TYPES[Number(op.opType)] ?? "TRANSFER";
    const from = op.from === ZERO_ADDRESS ? null : op.from;
    const to = op.to === ZERO_ADDRESS ? null : op.to;
    return {
      opId: op.opId.toString(),
      type,
      uuid,
      from,
      to,
      owner: type === "REDEEM" ? from : to,
      timestamp: Number(op.timestamp),
      blockNumber: Number(op.blockNumber),
    };
  });

  const uuidTopic = ethers.id(uuid);
  const contractAddress = await contract.getAddress();
  const blocks = [...new Set(history.map((h) => h.blockNumber))];
  await Promise.all(
    blocks.map(async (blockNumber) => {
      try {
        const logs = await provider.getLogs({
          address: contractAddress,
          topics: [null, uuidTopic],
          fromBlock: blockNumber,
          toBlock: blockNumber,
        });
        for (const log of logs) {
          const parsed = contract.interface.parseLog(log);
          if (!parsed) continue;
          const opId = String(parsed.args.opId);
          const entry = history.find((h) => h.opId === opId);
          if (entry) entry.txHash = log.transactionHash;
        }
      } catch {
        // txHash is supplementary; opId remains the unique operation identifier
      }
    })
  );

  return history;
}

export async function readAssetAndHistory(
  config: NetworkConfig,
  uuid: string,
  simulatePrimaryOutage: boolean
): Promise<{
  state: AssetState;
  history: AssetHistoryEvent[];
  allUuids: string[];
  adminAddress: string;
}> {
  const rpcInfo = await resolveActiveRpc(config, simulatePrimaryOutage);
  const provider = createProvider(rpcInfo.url, config.chainId);
  const contract = new ethers.Contract(config.contractAddress, ASSET_REGISTRY_ABI, provider);

  const [blockNumber, exists, allUuids, adminAddress] = await Promise.all([
    provider.getBlockNumber(),
    contract.assetExists(uuid) as Promise<boolean>,
    contract.getAllAssetUuids() as Promise<string[]>,
    contract.admin() as Promise<string>,
  ]);

  let owner = "";
  let status: AssetStatus | null = null;
  if (exists) {
    const [, rawOwner, rawStatus] = (await contract.getAsset(uuid)) as [string, string, bigint];
    owner = rawOwner;
    status = STATUS_MAP[Number(rawStatus)] ?? null;
  }

  const history = exists ? await readAssetHistory(provider, contract, uuid) : [];

  return {
    state: {
      exists,
      uuid,
      owner,
      status,
      blockNumber,
      rpcSource: `${rpcInfo.label} (${rpcInfo.url})`,
    },
    history,
    allUuids,
    adminAddress,
  };
}

/**
 * Fetch all issued asset UUIDs via getAllAssetUuids() and read each asset's current state via getAsset(uuid).
 */
export async function readAllContractAssets(
  config: NetworkConfig,
  simulatePrimaryOutage: boolean
): Promise<RegistryAssetsSnapshot> {
  const rpcInfo = await resolveActiveRpc(config, simulatePrimaryOutage);
  const provider = createProvider(rpcInfo.url, config.chainId);
  const contract = new ethers.Contract(config.contractAddress, ASSET_REGISTRY_ABI, provider);

  const [blockNumber, allUuids] = await Promise.all([
    provider.getBlockNumber(),
    contract.getAllAssetUuids() as Promise<string[]>,
  ]);

  const assets: RegistryAssetItem[] = await Promise.all(
    allUuids.map(async (uuid) => {
      const [assetUuid, owner, rawStatus] = (await contract.getAsset(uuid)) as [
        string,
        string,
        bigint,
      ];
      return {
        uuid: assetUuid || uuid,
        owner,
        status: STATUS_MAP[Number(rawStatus)] ?? "ACTIVE",
      };
    })
  );

  return {
    assets,
    blockNumber,
    rpcSource: `${rpcInfo.label} (${rpcInfo.url})`,
  };
}

export async function readAssetSnapshotFromRpc(
  rpcUrl: string,
  sourceLabel: string,
  contractAddress: string,
  uuid: string,
  chainId: number
): Promise<MultiRpcSnapshot> {
  if (!rpcUrl) {
    return { sourceLabel, rpcUrl, ok: false, error: "Brak URL RPC" };
  }
  try {
    const provider = createProvider(rpcUrl, chainId);
    const contract = new ethers.Contract(contractAddress, ASSET_REGISTRY_ABI, provider);
    const [blockNumber, finalizedBlock, exists] = await Promise.all([
      provider.getBlockNumber(),
      provider.getBlock("finalized").catch(() => null),
      contract.assetExists(uuid) as Promise<boolean>,
    ]);

    let owner = "";
    let status: AssetStatus | null = null;
    if (exists) {
      const [, rawOwner, rawStatus] = (await contract.getAsset(uuid)) as [string, string, bigint];
      owner = rawOwner;
      status = STATUS_MAP[Number(rawStatus)] ?? null;
    }

    // T14: canonical state read at the FINALIZED block (cannot be reverted by a reorg)
    let finalizedExists: boolean | undefined;
    let finalizedOwner: string | undefined;
    let finalizedStatus: AssetStatus | null | undefined;
    if (finalizedBlock) {
      const overrides = { blockTag: finalizedBlock.number };
      try {
        finalizedExists = (await contract.assetExists(uuid, overrides)) as boolean;
        if (finalizedExists) {
          const [, fOwner, fStatus] = (await contract.getAsset(uuid, overrides)) as [
            string,
            string,
            bigint,
          ];
          finalizedOwner = fOwner;
          finalizedStatus = STATUS_MAP[Number(fStatus)] ?? null;
        }
      } catch {
        // e.g. contract not yet deployed at the finalized block
        finalizedExists = false;
      }
    }

    return {
      sourceLabel,
      rpcUrl,
      ok: true,
      exists,
      owner,
      status,
      blockNumber,
      finalizedBlockNumber: finalizedBlock ? finalizedBlock.number : null,
      finalizedBlockHash: finalizedBlock?.hash ?? null,
      finalizedExists,
      finalizedOwner,
      finalizedStatus,
    };
  } catch (err) {
    return {
      sourceLabel,
      rpcUrl,
      ok: false,
      error: parseEthersError(err),
    };
  }
}

/**
 * T8: detects re-submission of an already used signed operation BEFORE sending it,
 * so the UI always reports REJECTED (some RPC providers return the existing tx hash
 * without an error when the same raw transaction is sent again).
 * Returns a human readable reason, or null when the transaction has not been used yet.
 */
export async function detectReplay(
  provider: ethers.JsonRpcProvider,
  rawHex: string
): Promise<string | null> {
  let tx: ethers.Transaction;
  try {
    tx = ethers.Transaction.from(rawHex);
  } catch {
    return null; // malformed tx - let the node reject it
  }
  let from: string | null = null;
  try {
    from = tx.from;
  } catch {
    from = null;
  }
  if (!from || !tx.hash) return null;

  const [receipt, known, confirmedNonce] = await Promise.all([
    provider.getTransactionReceipt(tx.hash),
    provider.getTransaction(tx.hash),
    provider.getTransactionCount(from, "latest"),
  ]);
  if (receipt) {
    return `Ta sama podpisana operacja (txHash ${tx.hash}) została już wykonana w bloku #${receipt.blockNumber}. Nonce ${tx.nonce} konta ${from} jest zużyty — ponowne przesłanie odrzucone (ochrona przed replay).`;
  }
  if (known) {
    return `Ta sama podpisana operacja (txHash ${tx.hash}) została już przesłana i oczekuje na zatwierdzenie — duplikat odrzucony (ochrona przed replay).`;
  }
  if (tx.nonce < confirmedNonce) {
    return `Nonce ${tx.nonce} konta ${from} został już zużyty (aktualny nonce: ${confirmedNonce}) — operacja nie może zostać wykonana ponownie (ochrona przed replay).`;
  }
  return null;
}

/** T13/T14: re-reads receipts of both conflicting transactions (used when refreshing). */
export async function refreshConflictReceipts(
  config: NetworkConfig,
  pair: ConflictPreparedPair
): Promise<{
  tx1ReceiptStatus: ConflictExecutionResult["tx1ReceiptStatus"];
  tx2ReceiptStatus: ConflictExecutionResult["tx2ReceiptStatus"];
  tx1Block?: number;
  tx2Block?: number;
}> {
  const read = async (hash: string) => {
    for (const url of [config.rpcPrimary, config.rpcSecondary]) {
      if (!url) continue;
      try {
        const r = await createProvider(url, config.chainId).getTransactionReceipt(hash);
        if (r) return r;
      } catch {
        // try the other RPC
      }
    }
    return null;
  };
  const [r1, r2] = await Promise.all([read(pair.tx1Hash), read(pair.tx2Hash)]);
  const status = (
    r: ethers.TransactionReceipt | null,
    other: ethers.TransactionReceipt | null
  ): ConflictExecutionResult["tx1ReceiptStatus"] => {
    if (r) return r.status === 1 ? "MINED_SUCCESS" : "MINED_REVERT";
    if (other) return "DROPPED_OR_REPLACED";
    return "PENDING";
  };
  return {
    tx1ReceiptStatus: status(r1, r2),
    tx2ReceiptStatus: status(r2, r1),
    tx1Block: r1?.blockNumber,
    tx2Block: r2?.blockNumber,
  };
}

export async function signRawTransferTx(params: {
  privateKey: string;
  config: NetworkConfig;
  uuid: string;
  to: string;
  simulatePrimaryOutage: boolean;
  explicitNonce?: number;
}): Promise<{ rawHex: string; nonce: number; txHash: string; from: string }> {
  const rpcInfo = await resolveActiveRpc(params.config, params.simulatePrimaryOutage);
  const provider = createProvider(rpcInfo.url, params.config.chainId);
  const wallet = new ethers.Wallet(params.privateKey, provider);
  const iface = new ethers.Interface(ASSET_REGISTRY_ABI);
  const data = iface.encodeFunctionData("transfer", [params.uuid, params.to]);

  const [nonce, feeData, gasLimit] = await Promise.all([
    params.explicitNonce !== undefined
      ? Promise.resolve(params.explicitNonce)
      : provider.getTransactionCount(wallet.address, "pending"),
    provider.getFeeData(),
    estimateTransferGas(provider, wallet.address, params.config.contractAddress, data),
  ]);

  const maxPriorityFeePerGas = feeData.maxPriorityFeePerGas ?? ethers.parseUnits("1.5", "gwei");
  const maxFeePerGas =
    feeData.maxFeePerGas ??
    (feeData.gasPrice ? feeData.gasPrice * 2n : ethers.parseUnits("20", "gwei"));

  const rawHex = await wallet.signTransaction({
    type: 2,
    chainId: params.config.chainId,
    to: params.config.contractAddress,
    nonce,
    gasLimit,
    maxPriorityFeePerGas,
    maxFeePerGas,
    value: 0n,
    data,
  });

  const txHash = ethers.keccak256(rawHex);
  return { rawHex, nonce, txHash, from: wallet.address };
}

export async function buildUnsignedTransferRawTx(params: {
  config: NetworkConfig;
  uuid: string;
  to: string;
  simulatePrimaryOutage: boolean;
}): Promise<string> {
  const rpcInfo = await resolveActiveRpc(params.config, params.simulatePrimaryOutage);
  const provider = createProvider(rpcInfo.url, params.config.chainId);
  const iface = new ethers.Interface(ASSET_REGISTRY_ABI);
  const data = iface.encodeFunctionData("transfer", [params.uuid, params.to]);
  const feeData = await provider.getFeeData();

  // Construct a type-2 transaction with zeroed/invalid ECDSA signature (r=0, s=0, yParity=0)
  // Any Ethereum node MUST reject this in eth_sendRawTransaction because sender cannot be recovered.
  const tx = ethers.Transaction.from({
    type: 2,
    chainId: params.config.chainId,
    nonce: 0,
    maxPriorityFeePerGas: feeData.maxPriorityFeePerGas ?? ethers.parseUnits("1.5", "gwei"),
    maxFeePerGas: feeData.maxFeePerGas ?? ethers.parseUnits("20", "gwei"),
    gasLimit: UNSIGNED_TX_GAS_LIMIT,
    to: params.config.contractAddress,
    value: 0n,
    data,
    signature: {
      r: "0x" + "00".repeat(32),
      s: "0x" + "00".repeat(32),
      yParity: 0,
    },
  });
  return tx.serialized;
}

export async function prepareConflictTransactions(params: {
  alicePrivateKey: string;
  config: NetworkConfig;
  uuid: string;
  bobAddress: string;
  charlieAddress: string;
}): Promise<ConflictPreparedPair> {
  const primaryProvider = createProvider(params.config.rpcPrimary, params.config.chainId);
  const wallet = new ethers.Wallet(params.alicePrivateKey, primaryProvider);
  const iface = new ethers.Interface(ASSET_REGISTRY_ABI);

  const [nonce, feeData] = await Promise.all([
    primaryProvider.getTransactionCount(wallet.address, "pending"),
    primaryProvider.getFeeData(),
  ]);

  const baseMaxPriority = feeData.maxPriorityFeePerGas ?? ethers.parseUnits("1.5", "gwei");
  const baseMaxFee =
    feeData.maxFeePerGas ??
    (feeData.gasPrice ? feeData.gasPrice * 2n : ethers.parseUnits("20", "gwei"));

  const data1 = iface.encodeFunctionData("transfer", [params.uuid, params.bobAddress]);
  const data2 = iface.encodeFunctionData("transfer", [params.uuid, params.charlieAddress]);

  // Both operations start from the same state, so each one alone is valid and can be estimated.
  const [gas1, gas2] = await Promise.all([
    estimateTransferGas(primaryProvider, wallet.address, params.config.contractAddress, data1),
    estimateTransferGas(primaryProvider, wallet.address, params.config.contractAddress, data2),
  ]);
  const gasLimit = gas1 > gas2 ? gas1 : gas2;

  const raw1 = await wallet.signTransaction({
    type: 2,
    chainId: params.config.chainId,
    to: params.config.contractAddress,
    nonce,
    gasLimit,
    maxPriorityFeePerGas: baseMaxPriority,
    maxFeePerGas: baseMaxFee,
    value: 0n,
    data: data1,
  });

  const raw2 = await wallet.signTransaction({
    type: 2,
    chainId: params.config.chainId,
    to: params.config.contractAddress,
    nonce,
    gasLimit,
    maxPriorityFeePerGas: baseMaxPriority,
    maxFeePerGas: baseMaxFee,
    value: 0n,
    data: data2,
  });

  return {
    uuid: params.uuid,
    nonce,
    tx1Label: `T1: ${params.uuid} -> Bob`,
    tx1Recipient: params.bobAddress,
    tx1RawHex: raw1,
    tx1Hash: ethers.keccak256(raw1),
    tx2Label: `T2: ${params.uuid} -> Charlie`,
    tx2Recipient: params.charlieAddress,
    tx2RawHex: raw2,
    tx2Hash: ethers.keccak256(raw2),
  };
}

export async function executeConflictPair(
  config: NetworkConfig,
  pair: ConflictPreparedPair
): Promise<ConflictExecutionResult> {
  const primaryProvider = createProvider(config.rpcPrimary, config.chainId);
  const secondaryProvider = createProvider(config.rpcSecondary, config.chainId);

  const sendRaw = async (
    provider: ethers.JsonRpcProvider,
    rawHex: string,
    rpcUrl: string
  ): Promise<{ ok: boolean; hash?: string; error?: string; rpc: string }> => {
    try {
      const hash = (await provider.send("eth_sendRawTransaction", [rawHex])) as string;
      return { ok: true, hash, rpc: rpcUrl };
    } catch (err) {
      return { ok: false, error: parseEthersError(err), rpc: rpcUrl };
    }
  };

  // Send both conflicting transactions concurrently through two independent RPCs
  const [tx1Broadcast, tx2Broadcast] = await Promise.all([
    sendRaw(primaryProvider, pair.tx1RawHex, config.rpcPrimary),
    sendRaw(secondaryProvider, pair.tx2RawHex, config.rpcSecondary),
  ]);

  // Wait up to ~45s for one of the transactions to be mined on Sepolia
  let tx1Receipt: ethers.TransactionReceipt | null = null;
  let tx2Receipt: ethers.TransactionReceipt | null = null;

  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    const [r1, r2] = await Promise.all([
      tx1Broadcast.ok ? primaryProvider.getTransactionReceipt(pair.tx1Hash).catch(() => null) : null,
      tx2Broadcast.ok
        ? secondaryProvider.getTransactionReceipt(pair.tx2Hash).catch(() => null)
        : null,
    ]);
    tx1Receipt = r1;
    tx2Receipt = r2;
    if (tx1Receipt || tx2Receipt) {
      // Give secondary RPC a brief moment to catch up to the same mined block
      await new Promise((res) => setTimeout(res, 2000));
      if (!tx1Receipt && tx1Broadcast.ok) {
        tx1Receipt = await primaryProvider.getTransactionReceipt(pair.tx1Hash).catch(() => null);
      }
      if (!tx2Receipt && tx2Broadcast.ok) {
        tx2Receipt = await secondaryProvider.getTransactionReceipt(pair.tx2Hash).catch(() => null);
      }
      break;
    }
    await new Promise((res) => setTimeout(res, 2500));
  }

  const getReceiptStatus = (
    broadcastOk: boolean,
    receipt: ethers.TransactionReceipt | null,
    otherReceipt: ethers.TransactionReceipt | null
  ): ConflictExecutionResult["tx1ReceiptStatus"] => {
    if (!broadcastOk) return "DROPPED_OR_REPLACED";
    if (receipt) return receipt.status === 1 ? "MINED_SUCCESS" : "MINED_REVERT";
    if (otherReceipt) return "DROPPED_OR_REPLACED";
    return "PENDING";
  };

  const [primarySnapshot, secondarySnapshot] = await Promise.all([
    readAssetSnapshotFromRpc(
      config.rpcPrimary,
      "RPC #1 (Primary)",
      config.contractAddress,
      pair.uuid,
      config.chainId
    ),
    readAssetSnapshotFromRpc(
      config.rpcSecondary,
      "RPC #2 (Secondary)",
      config.contractAddress,
      pair.uuid,
      config.chainId
    ),
  ]);

  return {
    tx1Broadcast,
    tx2Broadcast,
    tx1ReceiptStatus: getReceiptStatus(tx1Broadcast.ok, tx1Receipt, tx2Receipt),
    tx2ReceiptStatus: getReceiptStatus(tx2Broadcast.ok, tx2Receipt, tx1Receipt),
    tx1Block: tx1Receipt?.blockNumber,
    tx2Block: tx2Receipt?.blockNumber,
    primarySnapshot,
    secondarySnapshot,
  };
}

