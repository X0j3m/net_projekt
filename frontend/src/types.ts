export type RoleName = "Admin" | "Alice" | "Bob" | "Charlie";

export type AssetStatus = "ACTIVE" | "REDEEMED";

export interface StoredUserWallet {
  name: Exclude<RoleName, "Admin">;
  address: string;
  privateKey: string;
}

export interface HistoryEventItem {
  action: "ISSUE" | "TRANSFER" | "REDEEM";
  from: string;
  to: string;
  timestamp: number;
  blockNumber: number;
}

export interface AssetDetails {
  uuid: string;
  owner: string;
  status: AssetStatus;
  history: HistoryEventItem[];
  sourceRpcLabel: string;
  blockNumber: number;
}

export interface FinalizedRpcSnapshot {
  rpcLabel: string;
  owner: string;
  status: AssetStatus;
  finalizedBlockNumber: number;
  finalizedBlockHash: string;
  isTxIncludedInFinalized: boolean;
}

export interface FinalizedComparisonResult {
  uuid: string;
  txBlockNumber: number;
  primary: FinalizedRpcSnapshot;
  secondary: FinalizedRpcSnapshot;
  bothFinalized: boolean;
  ownersMatch: boolean;
}

export interface OperationBanner {
  status: "SUCCESS" | "REJECTED / FAILED" | "PENDING";
  title: string;
  message: string;
  txHash?: string;
  rpcUsed?: string;
  timestamp: string;
}