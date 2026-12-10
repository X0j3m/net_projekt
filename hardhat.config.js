require("@nomicfoundation/hardhat-toolbox");
require("dotenv").config();


const RPC_PRIMARY = process.env.RPC_PRIMARY || "https://ethereum-sepolia-rpc.publicnode.com";
const RPC_SECONDARY = process.env.RPC_SECONDARY || "https://sepolia.drpc.org";
const DEPLOYER_PRIVATE_KEY = process.env.DEPLOYER_PRIVATE_KEY;

const isValidPrivateKey = (key) =>
  typeof key === "string" && /^0x[0-9a-fA-F]{64}$/.test(key) && !/^0x0+$/.test(key);

/** @type import('hardhat/config').HardhatUserConfig */
module.exports = {
  solidity: {
    version: "0.8.24",
    settings: {
      optimizer: {
        enabled: true,
        runs: 200,
      },
    },
  },
  networks: {
    hardhat: {
      chainId: 31337,
    },
    sepolia: {
      url: RPC_PRIMARY,
      chainId: 11155111,
      accounts: isValidPrivateKey(DEPLOYER_PRIVATE_KEY) ? [DEPLOYER_PRIVATE_KEY] : [],
    },
    sepoliaSecondary: {
      url: RPC_SECONDARY,
      chainId: 11155111,
      accounts: isValidPrivateKey(DEPLOYER_PRIVATE_KEY) ? [DEPLOYER_PRIVATE_KEY] : [],
    },
  },
  paths: {
    sources: "./contracts",
    tests: "./test",
    cache: "./cache",
    artifacts: "./artifacts",
  },
};

