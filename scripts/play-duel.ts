import hre from "hardhat";
import * as fs from "fs";
import * as path from "path";
import { Encryptable } from "@cofhe/sdk";

/**
 * Play one full Duel round end-to-end:
 * create -> both join with encrypted guesses -> close -> decryptForTx
 * (winner + tie flag only) -> settle -> winner withdraws.
 * Tie legs are handled by re-guessing on the same pot.
 *
 * Local dry-run (CoFHE mocks):  npx hardhat run scripts/play-duel.ts
 * Arbitrum Sepolia:             npm run play:arb-sepolia
 *   (needs deployment.json from deploy script, or CONTRACT_ADDRESS env,
 *    and funded PRIVATE_KEY / PLAYER2_PRIVATE_KEY in .env)
 */

const MIN_BID = hre.ethers.parseEther("0.001");

async function makeLiveClient(privateKey: string, rpc: string) {
  const { createCofheConfig, createCofheClient } = await import(
    "@cofhe/sdk/node"
  );
  const { chains } = await import("@cofhe/sdk/chains");
  const { createPublicClient, createWalletClient, http } = await import(
    "viem"
  );
  const { privateKeyToAccount } = await import("viem/accounts");
  const { arbitrumSepolia } = await import("viem/chains");
  const account = privateKeyToAccount(privateKey as `0x${string}`);
  const publicClient = createPublicClient({
    chain: arbitrumSepolia,
    transport: http(rpc),
  });
  const walletClient = createWalletClient({
    account,
    chain: arbitrumSepolia,
    transport: http(rpc),
  });
  const config = createCofheConfig({ supportedChains: [chains.arbSepolia] });
  const client = createCofheClient(config);
  await client.connect(publicClient as any, walletClient as any);
  return client;
}

async function main() {
  const { chainId } = await hre.ethers.provider.getNetwork();
  const isLive = chainId === 421614n;
  if (!isLive && chainId !== 31337n) {
    throw new Error(`Refusing chain ${chainId}. Arbitrum Sepolia only.`);
  }
  const [p1, p2] = await hre.ethers.getSigners();
  console.log(`Chain: ${chainId}  Player1: ${p1.address}  Player2: ${p2.address}`);
  for (const p of [p1, p2]) {
    const bal = await hre.ethers.provider.getBalance(p.address);
    console.log(`  balance ${p.address}: ${hre.ethers.formatEther(bal)} ETH`);
    if (isLive && bal < MIN_BID * 2n) {
      throw new Error(
        `${p.address} needs Arbitrum Sepolia test ETH (faucet step in STATE.md).`
      );
    }
  }

  if (!isLive) {
    // hardhat run does not auto-deploy CoFHE mocks (test/node do).
    await (hre as any).cofhe.mocks.deployMocks();
  }

  let contract: any;
  if (isLive) {
    let address = process.env.CONTRACT_ADDRESS || "";
    const depFile = path.join(__dirname, "..", "deployment.json");
    if (!address && fs.existsSync(depFile)) {
      address = JSON.parse(fs.readFileSync(depFile, "utf8")).contract;
    }
    if (!address) {
      throw new Error("No contract address. Run deploy first.");
    }
    contract = await hre.ethers.getContractAt(
      "SealedClosestSecondWins",
      address
    );
    console.log(`Contract: ${address}`);
  } else {
    const Factory = await hre.ethers.getContractFactory(
      "SealedClosestSecondWins"
    );
    contract = await Factory.deploy();
    await contract.waitForDeployment();
    console.log(`Contract (local mocks): ${await contract.getAddress()}`);
  }
  const contractAddr = await contract.getAddress();

  let client1: any, client2: any;
  if (isLive) {
    const rpc =
      process.env.ARB_SEPOLIA_RPC || "https://sepolia-rollup.arbitrum.io/rpc";
    client1 = await makeLiveClient(process.env.PRIVATE_KEY!, rpc);
    client2 = await makeLiveClient(process.env.PLAYER2_PRIVATE_KEY!, rpc);
  } else {
    client1 = await hre.cofhe.createClientWithBatteries(p1);
    client2 = await hre.cofhe.createClientWithBatteries(p2);
  }

  const enc = (client: any, guess: bigint) =>
    client
      .encryptInputs([Encryptable.uint32(guess)])
      .setConsumingContract(contractAddr)
      .execute();

  const createTx = await contract.connect(p1).createRound(0, 2, 3600, 3600);
  console.log(`createRound tx: ${(await createTx.wait()).hash}`);
  const roundId = (await contract.nextRoundId()) - 1n;
  console.log(`Round: ${roundId}`);

  // 12:00:00 vs 13:00:00 — target is encrypted random, nobody knows it.
  let [h, proof] = await enc(client1, 43200n);
  let tx = await contract
    .connect(p1)
    .join(roundId, h, proof, { value: MIN_BID });
  console.log(`player1 join (encrypted guess) tx: ${(await tx.wait()).hash}`);

  [h, proof] = await enc(client2, 46800n);
  tx = await contract.connect(p2).join(roundId, h, proof, { value: MIN_BID });
  console.log(`player2 join (encrypted guess) tx: ${(await tx.wait()).hash}`);

  for (let leg = 0; leg <= 2; leg++) {
    tx = await contract.connect(p1).closeLeg(roundId);
    console.log(`closeLeg ${leg} tx: ${(await tx.wait()).hash}`);

    const [bestHandle, tieHandle] = await contract.revealHandles(roundId);
    const w = await client1.decryptForTx(bestHandle).withoutACP().execute();
    const t = await client1.decryptForTx(tieHandle).withoutACP().execute();
    console.log(
      `decryptForTx: winner=${hre.ethers.getAddress(
        hre.ethers.zeroPadValue(hre.ethers.toBeHex(w.decryptedValue), 20)
      )} tie=${t.decryptedValue}`
    );

    tx = await contract
      .connect(p1)
      .settle(roundId, w.decryptedValue, w.signature, t.decryptedValue, t.signature);
    console.log(`settle tx: ${(await tx.wait()).hash}`);

    if (t.decryptedValue === 0n) break;
    console.log("Tie — tie-breaker leg, same pot, new encrypted guesses.");
    [h, proof] = await enc(client1, 40000n + BigInt(leg) * 1000n);
    tx = await contract.connect(p1).submitTieGuess(roundId, h, proof);
    console.log(`player1 tie guess tx: ${(await tx.wait()).hash}`);
    [h, proof] = await enc(client2, 50000n - BigInt(leg) * 1000n);
    tx = await contract.connect(p2).submitTieGuess(roundId, h, proof);
    console.log(`player2 tie guess tx: ${(await tx.wait()).hash}`);
  }

  const round = await contract.getRound(roundId);
  console.log(
    `Final: phase=${round.phase} winner=${round.winner} refunded=${round.refunded}`
  );
  for (const p of [p1, p2]) {
    const credit = await contract.credits(p.address);
    if (credit > 0n) {
      tx = await contract.connect(p).withdraw();
      console.log(
        `withdraw ${hre.ethers.formatEther(credit)} ETH to ${p.address} tx: ${
          (await tx.wait()).hash
        }`
      );
    }
  }
  if (isLive) {
    console.log(
      `Explorer: https://sepolia.arbiscan.io/address/${contractAddr}`
    );
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
