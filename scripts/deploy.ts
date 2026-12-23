import hre from "hardhat";
import * as fs from "fs";
import * as path from "path";

/**
 * Deploy SealedClosestSecondWins.
 * Arbitrum Sepolia only for live networks — refuses mainnet.
 * Usage: npm run deploy:arb-sepolia
 */
async function main() {
  const { chainId } = await hre.ethers.provider.getNetwork();
  if (chainId !== 421614n && chainId !== 31337n) {
    throw new Error(
      `Refusing to deploy on chain ${chainId}. Arbitrum Sepolia (421614) only.`
    );
  }
  const [deployer] = await hre.ethers.getSigners();
  const balance = await hre.ethers.provider.getBalance(deployer.address);
  console.log(`Network chainId: ${chainId}`);
  console.log(`Deployer: ${deployer.address}`);
  console.log(`Balance: ${hre.ethers.formatEther(balance)} ETH`);
  if (chainId === 421614n && balance === 0n) {
    throw new Error(
      "Deployer has 0 Arbitrum Sepolia ETH. Fund it from a faucet first (see STATE.md)."
    );
  }

  const Factory = await hre.ethers.getContractFactory(
    "SealedClosestSecondWins"
  );
  const contract = await Factory.deploy();
  const receipt = await contract.deploymentTransaction()?.wait();
  const address = await contract.getAddress();
  console.log(`SealedClosestSecondWins deployed: ${address}`);
  console.log(`Deploy tx: ${receipt?.hash}`);
  if (chainId === 421614n) {
    console.log(`Explorer: https://sepolia.arbiscan.io/address/${address}`);
    const out = {
      network: "arbitrum-sepolia",
      chainId: 421614,
      contract: address,
      deployTx: receipt?.hash,
      deployer: deployer.address,
      deployedAt: new Date().toISOString(),
    };
    fs.writeFileSync(
      path.join(__dirname, "..", "deployment.json"),
      JSON.stringify(out, null, 2) + "\n"
    );
    console.log("Wrote deployment.json");
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
