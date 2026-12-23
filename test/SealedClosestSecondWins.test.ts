import hre from "hardhat";
import { expect } from "chai";
import { Encryptable, FheTypes } from "@cofhe/sdk";

const MIN_BID = hre.ethers.parseEther("0.001");
const DAY = 86400n;

async function increaseTime(seconds: number) {
  await hre.ethers.provider.send("evm_increaseTime", [seconds]);
  await hre.ethers.provider.send("evm_mine", []);
}

describe("SealedClosestSecondWins (CoFHE mocks)", () => {
  let contract: any;
  let creator: any, alice: any, bob: any, carol: any;
  let clientCreator: any, clientAlice: any, clientBob: any, clientCarol: any;
  let contractAddr: string;

  before(async () => {
    [creator, alice, bob, carol] = await hre.ethers.getSigners();
    clientCreator = await hre.cofhe.createClientWithBatteries(creator);
    clientAlice = await hre.cofhe.createClientWithBatteries(alice);
    clientBob = await hre.cofhe.createClientWithBatteries(bob);
    clientCarol = await hre.cofhe.createClientWithBatteries(carol);
  });

  beforeEach(async () => {
    const Factory = await hre.ethers.getContractFactory(
      "SealedClosestSecondWins"
    );
    contract = await Factory.deploy();
    await contract.waitForDeployment();
    contractAddr = await contract.getAddress();
  });

  async function enc(client: any, guess: bigint) {
    return client
      .encryptInputs([Encryptable.uint32(guess)])
      .setConsumingContract(contractAddr)
      .execute();
  }

  async function createDuel(joinWindow = 3600, tieWindow = 3600) {
    const tx = await contract
      .connect(creator)
      .createRound(0, 2, joinWindow, tieWindow);
    await tx.wait();
    return (await contract.nextRoundId()) - 1n;
  }

  async function targetOf(roundId: bigint): Promise<bigint> {
    // Mock-only plaintext read; impossible against real CoFHE (ACL).
    const handle = await contract.targetHandleOf(roundId);
    return hre.cofhe.mocks.getPlaintext(handle);
  }

  async function joinAs(
    signer: any,
    client: any,
    roundId: bigint,
    guess: bigint,
    bid = MIN_BID
  ) {
    const [hash, proof] = await enc(client, guess);
    return contract.connect(signer).join(roundId, hash, proof, { value: bid });
  }

  async function settleRound(roundId: bigint) {
    const [bestHandle, tieHandle] = await contract.revealHandles(roundId);
    const w = await clientCreator
      .decryptForTx(bestHandle)
      .withoutACP()
      .execute();
    const t = await clientCreator
      .decryptForTx(tieHandle)
      .withoutACP()
      .execute();
    const tx = await contract.settle(
      roundId,
      w.decryptedValue,
      w.signature,
      t.decryptedValue,
      t.signature
    );
    await tx.wait();
    return { winner: w.decryptedValue, tie: t.decryptedValue };
  }

  it("plays a full Duel: encrypted guesses, closest wins pot, loser guess stays sealed", async () => {
    const roundId = await createDuel();
    const target = await targetOf(roundId);
    expect(target < DAY).to.equal(true);

    // Alice guesses exactly, Bob an hour off. Bids differ (own amounts).
    await (await joinAs(alice, clientAlice, roundId, target, MIN_BID)).wait();
    const bobGuess = (target + 3600n) % DAY;
    await (
      await joinAs(bob, clientBob, roundId, bobGuess, MIN_BID * 2n)
    ).wait();

    // Nothing publicly decryptable before close.
    expect(await contract.revealIsPublic(roundId)).to.equal(false);
    expect(await contract.guessIsPublic(roundId, bob.address)).to.equal(false);

    // Bob can decrypt his OWN guess; Alice cannot decrypt Bob's.
    const bobHandle = await contract.guessHandleOf(roundId, bob.address);
    const bobOwn = await clientBob
      .decryptForView(bobHandle, FheTypes.Uint32)
      .execute();
    expect(bobOwn).to.equal(bobGuess);
    let aliceSawBob = true;
    try {
      await clientAlice.decryptForView(bobHandle, FheTypes.Uint32).execute();
    } catch {
      aliceSawBob = false;
    }
    expect(aliceSawBob, "loser guess must not be decryptable by others").to.equal(
      false
    );

    await (await contract.closeLeg(roundId)).wait();
    expect(await contract.revealIsPublic(roundId)).to.equal(true);
    // Guesses still never public after close.
    expect(await contract.guessIsPublic(roundId, bob.address)).to.equal(false);
    expect(await contract.guessIsPublic(roundId, alice.address)).to.equal(false);

    const { winner, tie } = await settleRound(roundId);
    expect(tie).to.equal(0n);
    expect(winner).to.equal(BigInt(alice.address));

    const pot = MIN_BID * 3n;
    expect(await contract.credits(alice.address)).to.equal(pot);
    const before = await hre.ethers.provider.getBalance(alice.address);
    const wtx = await contract.connect(alice).withdraw();
    const receipt = await wtx.wait();
    const gas = receipt.gasUsed * receipt.gasPrice;
    const after = await hre.ethers.provider.getBalance(alice.address);
    expect(after - before + gas).to.equal(pot);
    expect(await contract.credits(alice.address)).to.equal(0n);
  });

  it("tie goes to a tie-breaker leg on the same pot, no new bids", async () => {
    const roundId = await createDuel();
    const sameGuess = 43200n; // identical guesses => identical distances
    await (await joinAs(alice, clientAlice, roundId, sameGuess)).wait();
    await (await joinAs(bob, clientBob, roundId, sameGuess)).wait();
    await (await contract.closeLeg(roundId)).wait();

    const first = await settleRound(roundId);
    expect(first.tie).to.equal(1n);

    const round = await contract.getRound(roundId);
    expect(round.phase).to.equal(1n); // TieGuessing
    expect(round.leg).to.equal(1n);
    expect(round.pot).to.equal(MIN_BID * 2n);

    // New leg, new secret target. Bob exact, Alice off.
    const target2 = await targetOf(roundId);
    const [ah, ap] = await enc(clientAlice, (target2 + 7200n) % DAY);
    await (
      await contract.connect(alice).submitTieGuess(roundId, ah, ap)
    ).wait();
    const [bh, bp] = await enc(clientBob, target2);
    await (await contract.connect(bob).submitTieGuess(roundId, bh, bp)).wait();

    await (await contract.closeLeg(roundId)).wait();
    const second = await settleRound(roundId);
    expect(second.tie).to.equal(0n);
    expect(second.winner).to.equal(BigInt(bob.address));
    expect(await contract.credits(bob.address)).to.equal(MIN_BID * 2n);
  });

  it("Open mode starts anyway at deadline with 2 of 5 players", async () => {
    const tx = await contract.connect(creator).createRound(1, 5, 600, 600);
    await tx.wait();
    const roundId = (await contract.nextRoundId()) - 1n;
    const target = await targetOf(roundId);
    await (await joinAs(alice, clientAlice, roundId, target)).wait();
    await (
      await joinAs(bob, clientBob, roundId, (target + 60n) % DAY)
    ).wait();

    // Cannot close early while joining is open and round not full.
    let reverted = false;
    try {
      await contract.closeLeg(roundId);
    } catch {
      reverted = true;
    }
    expect(reverted).to.equal(true);

    await increaseTime(601);
    await (await contract.closeLeg(roundId)).wait();
    const { winner, tie } = await settleRound(roundId);
    expect(tie).to.equal(0n);
    expect(winner).to.equal(BigInt(alice.address));
  });

  it("single player at deadline is refunded in full", async () => {
    const roundId = await createDuel(600, 600);
    await (await joinAs(alice, clientAlice, roundId, 1000n)).wait();
    await increaseTime(601);
    await (await contract.closeLeg(roundId)).wait();
    const round = await contract.getRound(roundId);
    expect(round.phase).to.equal(3n); // Finished
    expect(round.refunded).to.equal(true);
    expect(await contract.credits(alice.address)).to.equal(MIN_BID);
    await (await contract.connect(alice).withdraw()).wait();
    expect(await contract.credits(alice.address)).to.equal(0n);
  });

  it("forceRefund after reveal window if nobody settles", async () => {
    const roundId = await createDuel();
    await (await joinAs(alice, clientAlice, roundId, 1000n)).wait();
    await (await joinAs(bob, clientBob, roundId, 2000n)).wait();
    await (await contract.closeLeg(roundId)).wait();

    let reverted = false;
    try {
      await contract.forceRefund(roundId);
    } catch {
      reverted = true;
    }
    expect(reverted, "too early to force refund").to.equal(true);

    await increaseTime(7 * 24 * 3600 + 1);
    await (await contract.forceRefund(roundId)).wait();
    expect(await contract.credits(alice.address)).to.equal(MIN_BID);
    expect(await contract.credits(bob.address)).to.equal(MIN_BID);
  });

  it("rejects bad settle proofs and rule violations", async () => {
    const roundId = await createDuel();
    // Below minimum bid.
    let reverted = false;
    try {
      await joinAs(alice, clientAlice, roundId, 1n, MIN_BID - 1n);
    } catch {
      reverted = true;
    }
    expect(reverted).to.equal(true);

    await (await joinAs(alice, clientAlice, roundId, 1000n)).wait();
    // Double join.
    reverted = false;
    try {
      await joinAs(alice, clientAlice, roundId, 1001n);
    } catch {
      reverted = true;
    }
    expect(reverted).to.equal(true);

    await (await joinAs(bob, clientBob, roundId, 2000n)).wait();
    // Third join into a full Duel.
    reverted = false;
    try {
      await joinAs(carol, clientCarol, roundId, 3000n);
    } catch {
      reverted = true;
    }
    expect(reverted).to.equal(true);

    await (await contract.closeLeg(roundId)).wait();
    // Forged winner with garbage signature must revert.
    reverted = false;
    try {
      await contract.settle(
        roundId,
        BigInt(carol.address),
        "0x" + "11".repeat(65),
        0n,
        "0x" + "22".repeat(65)
      );
    } catch {
      reverted = true;
    }
    expect(reverted).to.equal(true);

    // Honest settle still works afterwards.
    const { tie } = await settleRound(roundId);
    expect(tie).to.equal(0n);
  });
});
