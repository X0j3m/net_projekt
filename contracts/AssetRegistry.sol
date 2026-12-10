// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title AssetRegistry
 * @notice Decentralized registry for unique digital assets (e.g., event tickets)
 *         satisfying requirements R1-R14 on Ethereum Sepolia.
 * @dev    The full chronological history of every asset (R9) is kept on-chain and can be
 *         read with a single call to getHistory(uuid), independently of how many blocks
 *         have passed since deployment. Events carry an indexed uuid topic so that logs
 *         of a single asset can be filtered by RPC nodes.
 */
contract AssetRegistry {
    enum Status {
        ACTIVE,
        REDEEMED
    }

    enum OpType {
        ISSUE,
        TRANSFER,
        REDEEM
    }

    struct Asset {
        string uuid;
        address owner;
        Status status;
    }

    /// @notice Single entry of the asset history (R9).
    /// @dev Packed into two storage slots to keep gas costs low.
    struct Operation {
        uint64 opId; // unique operation identifier (global, strictly increasing)
        OpType opType;
        address from; // previous owner (address(0) for ISSUE)
        address to; // new owner (address(0) for REDEEM)
        uint48 blockNumber;
        uint40 timestamp;
    }

    address public immutable admin;
    uint256 public immutable deployBlock;

    mapping(string => Asset) private assets;
    mapping(string => Operation[]) private histories;
    string[] private assetIds;
    uint64 public operationCount;

    event AssetIssued(
        string indexed uuidKey,
        string uuid,
        address indexed to,
        uint256 opId,
        uint256 timestamp
    );
    event AssetTransferred(
        string indexed uuidKey,
        string uuid,
        address indexed from,
        address indexed to,
        uint256 opId,
        uint256 timestamp
    );
    event AssetRedeemed(
        string indexed uuidKey,
        string uuid,
        address indexed owner,
        uint256 opId,
        uint256 timestamp
    );

    constructor() {
        admin = msg.sender;
        deployBlock = block.number;
    }

    function _record(string calldata uuid, OpType opType, address from, address to)
        private
        returns (uint64 opId)
    {
        opId = ++operationCount;
        histories[uuid].push(
            Operation({
                opId: opId,
                opType: opType,
                from: from,
                to: to,
                blockNumber: uint48(block.number),
                timestamp: uint40(block.timestamp)
            })
        );
    }

    /**
     * @notice Issue a new unique asset to a recipient with ACTIVE status (admin only).
     */
    function issue(string calldata uuid, address to) external {
        require(msg.sender == admin, "Only admin can issue assets");
        require(bytes(uuid).length > 0, "UUID cannot be empty");
        require(to != address(0), "Recipient cannot be zero address");
        require(assets[uuid].owner == address(0), "Asset with this UUID already exists");

        assets[uuid] = Asset({uuid: uuid, owner: to, status: Status.ACTIVE});
        assetIds.push(uuid);

        uint64 opId = _record(uuid, OpType.ISSUE, address(0), to);
        emit AssetIssued(uuid, uuid, to, opId, block.timestamp);
    }

    /**
     * @notice Transfer an ACTIVE asset to another address (current owner only).
     */
    function transfer(string calldata uuid, address to) external {
        Asset storage asset = assets[uuid];
        require(asset.owner != address(0), "Asset does not exist");
        require(msg.sender == asset.owner, "Only current owner can transfer");
        require(asset.status == Status.ACTIVE, "Cannot transfer redeemed asset");
        require(to != address(0), "Recipient cannot be zero address");

        address previousOwner = asset.owner;
        asset.owner = to;

        uint64 opId = _record(uuid, OpType.TRANSFER, previousOwner, to);
        emit AssetTransferred(uuid, uuid, previousOwner, to, opId, block.timestamp);
    }

    /**
     * @notice Redeem an ACTIVE asset, setting its status to REDEEMED while preserving owner.
     */
    function redeem(string calldata uuid) external {
        Asset storage asset = assets[uuid];
        require(asset.owner != address(0), "Asset does not exist");
        require(msg.sender == asset.owner, "Only current owner can redeem");
        require(asset.status == Status.ACTIVE, "Asset is already redeemed");

        asset.status = Status.REDEEMED;

        uint64 opId = _record(uuid, OpType.REDEEM, msg.sender, address(0));
        emit AssetRedeemed(uuid, uuid, msg.sender, opId, block.timestamp);
    }

    /**
     * @notice Read full asset details by UUID.
     */
    function getAsset(string calldata uuid)
        external
        view
        returns (string memory assetUuid, address owner, Status status)
    {
        Asset storage asset = assets[uuid];
        require(asset.owner != address(0), "Asset does not exist");
        return (asset.uuid, asset.owner, asset.status);
    }

    /**
     * @notice Read the full chronological history of an asset (R9).
     */
    function getHistory(string calldata uuid) external view returns (Operation[] memory) {
        return histories[uuid];
    }

    /**
     * @notice Read current owner of an asset by UUID.
     */
    function getOwner(string calldata uuid) external view returns (address) {
        require(assets[uuid].owner != address(0), "Asset does not exist");
        return assets[uuid].owner;
    }

    /**
     * @notice Check whether an asset exists.
     */
    function assetExists(string calldata uuid) external view returns (bool) {
        return assets[uuid].owner != address(0);
    }

    /**
     * @notice List all issued asset UUIDs.
     */
    function getAllAssetUuids() external view returns (string[] memory) {
        return assetIds;
    }
}

