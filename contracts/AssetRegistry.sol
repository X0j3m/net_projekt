// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

contract AssetRegistry {
    enum Status {
        ACTIVE,
        REDEEMED
    }

    enum ActionType {
        ISSUE,
        TRANSFER,
        REDEEM
    }

    struct Asset {
        string uuid;
        address owner;
        Status status;
        bool exists;
    }

    struct HistoryEntry {
        ActionType action;
        address from;
        address to;
        uint256 timestamp;
        uint256 blockNumber;
    }

    address public admin;
    uint256 public deployBlock;

    mapping(string => Asset) private assets;
    mapping(string => HistoryEntry[]) private assetHistory;
    string[] private allUuids;

    event AssetIssued(string indexed uuidIndexed, string uuid, address indexed to, uint256 timestamp);
    event AssetTransferred(string indexed uuidIndexed, string uuid, address indexed from, address indexed to, uint256 timestamp);
    event AssetRedeemed(string indexed uuidIndexed, string uuid, address indexed owner, uint256 timestamp);

    modifier onlyAdmin() {
        require(msg.sender == admin, "Only admin can perform this action");
        _;
    }

    constructor() {
        admin = msg.sender;
        deployBlock = block.number;
    }

    function issue(string calldata uuid, address to) external onlyAdmin {
        require(bytes(uuid).length > 0, "UUID cannot be empty");
        require(to != address(0), "Invalid recipient address");
        require(!assets[uuid].exists, "Asset with this UUID already exists");

        assets[uuid] = Asset({
            uuid: uuid,
            owner: to,
            status: Status.ACTIVE,
            exists: true
        });
        allUuids.push(uuid);

        assetHistory[uuid].push(HistoryEntry({
            action: ActionType.ISSUE,
            from: address(0),
            to: to,
            timestamp: block.timestamp,
            blockNumber: block.number
        }));

        emit AssetIssued(uuid, uuid, to, block.timestamp);
    }

    function transfer(string calldata uuid, address to) external {
        require(assets[uuid].exists, "Asset does not exist");
        require(to != address(0), "Invalid recipient address");
        require(assets[uuid].status == Status.ACTIVE, "Asset is already REDEEMED");
        require(assets[uuid].owner == msg.sender, "Only current owner can transfer");

        address previousOwner = assets[uuid].owner;
        assets[uuid].owner = to;

        assetHistory[uuid].push(HistoryEntry({
            action: ActionType.TRANSFER,
            from: previousOwner,
            to: to,
            timestamp: block.timestamp,
            blockNumber: block.number
        }));

        emit AssetTransferred(uuid, uuid, previousOwner, to, block.timestamp);
    }

    function redeem(string calldata uuid) external {
        require(assets[uuid].exists, "Asset does not exist");
        require(assets[uuid].status == Status.ACTIVE, "Asset is already REDEEMED");
        require(assets[uuid].owner == msg.sender, "Only current owner can redeem");

        assets[uuid].status = Status.REDEEMED;

        assetHistory[uuid].push(HistoryEntry({
            action: ActionType.REDEEM,
            from: msg.sender,
            to: msg.sender,
            timestamp: block.timestamp,
            blockNumber: block.number
        }));

        emit AssetRedeemed(uuid, uuid, msg.sender, block.timestamp);
    }

    function getAsset(string calldata uuid) external view returns (string memory, address, Status) {
        require(assets[uuid].exists, "Asset does not exist");
        Asset memory a = assets[uuid];
        return (a.uuid, a.owner, a.status);
    }

    function getAssetHistory(string calldata uuid) external view returns (HistoryEntry[] memory) {
        require(assets[uuid].exists, "Asset does not exist");
        return assetHistory[uuid];
    }

    function getOwner(string calldata uuid) external view returns (address) {
        require(assets[uuid].exists, "Asset does not exist");
        return assets[uuid].owner;
    }

    function assetExists(string calldata uuid) external view returns (bool) {
        return assets[uuid].exists;
    }

    function getAllAssetUuids() external view returns (string[] memory) {
        return allUuids;
    }
}