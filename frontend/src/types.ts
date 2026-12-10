export type RoleName = "Admin" | "Alice" | "Bob" | "Charlie";

export interface LocalUser {
  name: "Alice" | "Bob" | "Charlie";
  address: string;
  privateKey: string;
}

export interface NetworkConfig {
  rpcPrimary: string;
  rpcSecondary: string;
  contractAddress: string;
  deployBlock: number;
  chainId: number;
}

export type AssetStatus = "ACTIVE" | "REDEEMED";

export interface AssetState {
  exists: boolean;
  uuid: string;
  owner: string;
  status: AssetStatus | null;
  blockNumber: number;
  rpcSource: string;
}

export interface RegistryAssetItem {
  uuid: string;
  owner: string;
  status: AssetStatus;
}

export interface RegistryAssetsSnapshot {
  assets: RegistryAssetItem[];
  blockNumber: number;
  rpcSource: string;
}

export interface AssetHistoryEvent {
  /** Unique operation identifier assigned on-chain by the contract (R9). */
  opId: string;
  type: "ISSUE" | "TRANSFER" | "REDEEM";
  uuid: string;
  from: string | null;
  to: string | null;
  owner: string | null;
  timestamp: number;
  blockNumber: number;
  /** Transaction hash (supplementary, attached from logs). */
  txHash?: string;
}

export interface OperationResult {
  status: "SUCCESS" | "REJECTED / FAILED";
  action: string;
  message: string;
  txHash?: string;
  blockNumber?: number;
  rpcUsed?: string;
  timestamp: string;
}

export interface MultiRpcSnapshot {
  sourceLabel: string;
  rpcUrl: string;
  ok: boolean;
  error?: string;
  exists?: boolean;
  owner?: string;
  status?: AssetStatus | null;
  blockNumber?: number;
  finalizedBlockNumber?: number | null;
  finalizedBlockHash?: string | null;
  /** State read at the finalized block (T14). */
  finalizedExists?: boolean;
  finalizedOwner?: string;
  finalizedStatus?: AssetStatus | null;
}

export interface ConflictPreparedPair {
  uuid: string;
  nonce: number;
  tx1Label: string;
  tx1Recipient: string;
  tx1RawHex: string;
  tx1Hash: string;
  tx2Label: string;
  tx2Recipient: string;
  tx2RawHex: string;
  tx2Hash: string;
}

export interface ConflictExecutionResult {
  tx1Broadcast: { ok: boolean; hash?: string; error?: string; rpc: string };
  tx2Broadcast: { ok: boolean; hash?: string; error?: string; rpc: string };
  tx1ReceiptStatus?: "MINED_SUCCESS" | "MINED_REVERT" | "DROPPED_OR_REPLACED" | "PENDING";
  tx2ReceiptStatus?: "MINED_SUCCESS" | "MINED_REVERT" | "DROPPED_OR_REPLACED" | "PENDING";
  tx1Block?: number;
  tx2Block?: number;
  primarySnapshot: MultiRpcSnapshot;
  secondarySnapshot: MultiRpcSnapshot;
}

