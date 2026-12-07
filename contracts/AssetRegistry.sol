// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title AssetRegistry
 * @notice Decentralized registry for unique digital assets (e.g., event tickets)
 *         satisfying requirements R1-R14 on Ethereum Sepolia.
 */
contract AssetRegistry {
    enum Status {
        ACTIVE,
        REDEEMED
    }

    struct Asset {
        string uuid;
        address owner;
        Status status;
    }

    address public immutable admin;
    uint256 public immutable deployBlock;

    mapping(string => Asset) private assets;
    string[] private assetIds;

    event AssetIssued(string uuid, address indexed to, uint256 timestamp);
    event AssetTransferred(string uuid, address indexed from, address indexed to, uint256 timestamp);
    event AssetRedeemed(string uuid, address indexed owner, uint256 timestamp);

    constructor() {
        admin = msg.sender;
        deployBlock = block.number;
    }

    /**
     * @notice Issue a new unique asset to a recipient with ACTIVE status (admin only).
     */
    function issue(string calldata uuid, address to) external {
        require(msg.sender == admin, "Only admin can issue assets");
        require(bytes(uuid).length > 0, "UUID cannot be empty");
        require(to != address(0), "Recipient cannot be zero address");
        require(assets[uuid].owner == address(0), "Asset with this UUID already exists");

        assets[uuid] = Asset({
            uuid: uuid,
            owner: to,
            status: Status.ACTIVE
        });
        assetIds.push(uuid);

        emit AssetIssued(uuid, to, block.timestamp);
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

        emit AssetTransferred(uuid, previousOwner, to, block.timestamp);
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

        emit AssetRedeemed(uuid, msg.sender, block.timestamp);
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
