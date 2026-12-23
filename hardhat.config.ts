import { HardhatUserConfig } from "hardhat/config";
import "@nomicfoundation/hardhat-ethers";
import "@cofhe/hardhat-plugin";
import * as dotenv from "dotenv";

dotenv.config();

const PRIVATE_KEY = process.env.PRIVATE_KEY || "";
const PLAYER2_PRIVATE_KEY = process.env.PLAYER2_PRIVATE_KEY || "";
const ARB_SEPOLIA_RPC =
  process.env.ARB_SEPOLIA_RPC || "https://sepolia-rollup.arbitrum.io/rpc";

const accounts = [PRIVATE_KEY, PLAYER2_PRIVATE_KEY].filter(
  (k) => k.length > 0
);

const config: HardhatUserConfig = {
  solidity: {
    version: "0.8.28",
    settings: {
      evmVersion: "cancun", // required by @fhenixprotocol/cofhe-contracts
      optimizer: { enabled: true, runs: 200 },
      viaIR: true,
    },
  },
  networks: {
    hardhat: {},
    "arb-sepolia": {
      url: ARB_SEPOLIA_RPC,
      chainId: 421614,
      accounts,
    },
  },
};

export default config;
