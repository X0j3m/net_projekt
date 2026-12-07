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

export function createProvider(rpcUrl: string, chainId = 11155111): ethers.JsonRpcProvider {
  if (!rpcUrl) {
    throw new Error("Brak skonfigurowanego adresu RPC.");
  }
  return new ethers.JsonRpcProvider(rpcUrl, chainId, { staticNetwork: true });
}

export function getActiveRpcInfo(config: NetworkConfig, simulatePrimaryOutage: boolean) {
  if (simulatePrimaryOutage) {
    if (!config.rpcSecondary) {
      throw new Error(
        "Symulacja awarii RPC #1 aktywna, ale RPC_SECONDARY nie jest skonfigurowane!"
      );
    }
    return {
      label: "RPC #2 (Secondary - Failover)",
      url: config.rpcSecondary,
    };
  }
  if (!config.rpcPrimary) {
    throw new Error("RPC_PRIMARY nie jest skonfigurowane.");
  }
  return {
    label: "RPC #1 (Primary)",
    url: config.rpcPrimary,
  };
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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRateLimitError(err: unknown): boolean {
  const error = err as RpcErrorLike;
  const code = error?.info?.error?.code;
  if (code === 429 || code === -32007) return true;

  const combined = `${formatRpcError(err)} ${String(error?.message ?? "")} ${String(
    error?.info?.responseStatus ?? ""
  )}`.toLowerCase();

  return (
    combined.includes("429") ||
    combined.includes("-32007") ||
    combined.includes("rate limit") ||
    combined.includes("request limit") ||
    combined.includes("too many requests") ||
    combined.includes("limit reached") ||
    combined.includes("could not coalesce")
  );
}

async function queryRangeWithRetry(
  contract: ethers.Contract,
  filter: ethers.ContractEventName,
  fromBlock: number,
  toBlock: number,
  maxRetries = 3,
  retryDelayMs = 400
): Promise<ethers.EventLog[]> {
  for (let attempt = 0; ; attempt++) {
    try {
      const logs = await contract.queryFilter(filter, fromBlock, toBlock);
      return logs.filter((l): l is ethers.EventLog => l instanceof ethers.EventLog);
    } catch (err) {
      if (isRateLimitError(err) && attempt < maxRetries) {
        await sleep(retryDelayMs);
        continue;
      }
      throw err;
    }
  }
}

export async function queryFilterChunked(
  contract: ethers.Contract,
  filter: ethers.ContractEventName,
  fromBlock: number,
  toBlock: number,
  chunkSize = 5,
  delayMs = 120
): Promise<ethers.EventLog[]> {
  const step = Math.max(1, Math.floor(chunkSize));
  const startBlock = Math.max(0, Number(fromBlock));
  const endBlock = Number(toBlock);
  if (startBlock > endBlock) return [];

  const allLogs: ethers.EventLog[] = [];
  for (let currentStart = startBlock; currentStart <= endBlock; currentStart += step) {
    const currentEnd = Math.min(currentStart + step - 1, endBlock);
    const chunkLogs = await queryRangeWithRetry(
      contract,
      filter,
      currentStart,
      currentEnd,
      3,
      400
    );
    allLogs.push(...chunkLogs);
    if (currentEnd < endBlock && delayMs > 0) {
      await sleep(delayMs);
    }
  }

  return allLogs;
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
  const rpcInfo = getActiveRpcInfo(config, simulatePrimaryOutage);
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

  let deployBlock = config.deployBlock;
  if (!deployBlock) {
    try {
      deployBlock = Number(await contract.deployBlock());
    } catch {
      deployBlock = 0;
    }
  }

  const issuedLogs = await queryFilterChunked(
    contract,
    contract.filters.AssetIssued(),
    deployBlock,
    blockNumber
  );
  const transferredLogs = await queryFilterChunked(
    contract,
    contract.filters.AssetTransferred(),
    deployBlock,
    blockNumber
  );
  const redeemedLogs = await queryFilterChunked(
    contract,
    contract.filters.AssetRedeemed(),
    deployBlock,
    blockNumber
  );

  const history: AssetHistoryEvent[] = [];

  for (const log of issuedLogs) {
    if (log.args.uuid !== uuid) continue;
    history.push({
      type: "ISSUE",
      uuid: log.args.uuid,
      from: null,
      to: log.args.to,
      owner: log.args.to,
      timestamp: Number(log.args.timestamp),
      blockNumber: log.blockNumber,
      txHash: log.transactionHash,
      logIndex: log.index,
    });
  }

  for (const log of transferredLogs) {
    if (log.args.uuid !== uuid) continue;
    history.push({
      type: "TRANSFER",
      uuid: log.args.uuid,
      from: log.args.from,
      to: log.args.to,
      owner: log.args.to,
      timestamp: Number(log.args.timestamp),
      blockNumber: log.blockNumber,
      txHash: log.transactionHash,
      logIndex: log.index,
    });
  }

  for (const log of redeemedLogs) {
    if (log.args.uuid !== uuid) continue;
    history.push({
      type: "REDEEM",
      uuid: log.args.uuid,
      from: log.args.owner,
      to: null,
      owner: log.args.owner,
      timestamp: Number(log.args.timestamp),
      blockNumber: log.blockNumber,
      txHash: log.transactionHash,
      logIndex: log.index,
    });
  }

  history.sort((a, b) => {
    if (a.blockNumber !== b.blockNumber) return a.blockNumber - b.blockNumber;
    return a.logIndex - b.logIndex;
  });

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
  const rpcInfo = getActiveRpcInfo(config, simulatePrimaryOutage);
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

    return {
      sourceLabel,
      rpcUrl,
      ok: true,
      exists,
      owner,
      status,
      blockNumber,
      finalizedBlockNumber: finalizedBlock ? finalizedBlock.number : null,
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

export async function signRawTransferTx(params: {
  privateKey: string;
  config: NetworkConfig;
  uuid: string;
  to: string;
  simulatePrimaryOutage: boolean;
  explicitNonce?: number;
}): Promise<{ rawHex: string; nonce: number; txHash: string; from: string }> {
  const rpcInfo = getActiveRpcInfo(params.config, params.simulatePrimaryOutage);
  const provider = createProvider(rpcInfo.url, params.config.chainId);
  const wallet = new ethers.Wallet(params.privateKey, provider);
  const iface = new ethers.Interface(ASSET_REGISTRY_ABI);
  const data = iface.encodeFunctionData("transfer", [params.uuid, params.to]);

  const [nonce, feeData] = await Promise.all([
    params.explicitNonce !== undefined
      ? Promise.resolve(params.explicitNonce)
      : provider.getTransactionCount(wallet.address, "pending"),
    provider.getFeeData(),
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
    gasLimit: 120000n,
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
  const rpcInfo = getActiveRpcInfo(params.config, params.simulatePrimaryOutage);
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
    gasLimit: 120000n,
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

  const raw1 = await wallet.signTransaction({
    type: 2,
    chainId: params.config.chainId,
    to: params.config.contractAddress,
    nonce,
    gasLimit: 120000n,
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
    gasLimit: 120000n,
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
