import { createCofheConfig, createCofheClient } from "@cofhe/sdk/web";
import { chains } from "@cofhe/sdk/chains";
import { Encryptable, FheTypes } from "@cofhe/sdk";
import {
  createPublicClient,
  createWalletClient,
  custom,
  http,
  parseEther,
  formatEther,
} from "viem";
import { arbitrumSepolia } from "viem/chains";

// Sealed Closest Second Wins — Arbitrum Sepolia rehearsal frontend.
// Built by Joshua.

const CHAIN_ID = 421614;
const RPC = "https://sepolia-rollup.arbitrum.io/rpc";

const ABI = [
  {
    type: "function", name: "createRound", stateMutability: "nonpayable",
    inputs: [
      { name: "mode", type: "uint8" },
      { name: "maxPlayers", type: "uint8" },
      { name: "joinWindow", type: "uint64" },
      { name: "tieWindow", type: "uint64" },
    ],
    outputs: [{ name: "roundId", type: "uint256" }],
  },
  {
    type: "function", name: "join", stateMutability: "payable",
    inputs: [
      { name: "roundId", type: "uint256" },
      { name: "encGuess", type: "bytes32" },
      { name: "inputProof", type: "bytes" },
    ],
    outputs: [],
  },
  {
    type: "function", name: "submitTieGuess", stateMutability: "nonpayable",
    inputs: [
      { name: "roundId", type: "uint256" },
      { name: "encGuess", type: "bytes32" },
      { name: "inputProof", type: "bytes" },
    ],
    outputs: [],
  },
  {
    type: "function", name: "closeLeg", stateMutability: "nonpayable",
    inputs: [{ name: "roundId", type: "uint256" }], outputs: [],
  },
  {
    type: "function", name: "settle", stateMutability: "nonpayable",
    inputs: [
      { name: "roundId", type: "uint256" },
      { name: "winnerPlain", type: "uint256" },
      { name: "winnerSig", type: "bytes" },
      { name: "tiePlain", type: "uint256" },
      { name: "tieSig", type: "bytes" },
    ],
    outputs: [],
  },
  {
    type: "function", name: "withdraw", stateMutability: "nonpayable",
    inputs: [], outputs: [],
  },
  {
    type: "function", name: "nextRoundId", stateMutability: "view",
    inputs: [], outputs: [{ type: "uint256" }],
  },
  {
    type: "function", name: "credits", stateMutability: "view",
    inputs: [{ type: "address" }], outputs: [{ type: "uint256" }],
  },
  {
    type: "function", name: "revealHandles", stateMutability: "view",
    inputs: [{ name: "roundId", type: "uint256" }],
    outputs: [
      { name: "bestPlayerHandle", type: "bytes32" },
      { name: "tieFlagHandle", type: "bytes32" },
    ],
  },
  {
    type: "function", name: "guessHandleOf", stateMutability: "view",
    inputs: [
      { name: "roundId", type: "uint256" },
      { name: "player", type: "address" },
    ],
    outputs: [{ type: "bytes32" }],
  },
  {
    type: "function", name: "getRound", stateMutability: "view",
    inputs: [{ name: "roundId", type: "uint256" }],
    outputs: [
      { name: "creator", type: "address" },
      { name: "mode", type: "uint8" },
      { name: "phase", type: "uint8" },
      { name: "maxPlayers", type: "uint8" },
      { name: "playerCount", type: "uint8" },
      { name: "submittedThisLeg", type: "uint8" },
      { name: "leg", type: "uint8" },
      { name: "joinDeadline", type: "uint64" },
      { name: "legDeadline", type: "uint64" },
      { name: "revealDeadline", type: "uint64" },
      { name: "pot", type: "uint256" },
      { name: "winner", type: "address" },
      { name: "refunded", type: "bool" },
    ],
  },
] as const;

const PHASES = ["Joining", "Tie-breaker guessing", "Reveal", "Finished"];
const $ = (id: string) => document.getElementById(id) as HTMLInputElement;
const log = (msg: string) => {
  const el = document.getElementById("log")!;
  el.textContent += msg + "\n";
};

let account: `0x${string}` | null = null;
let walletClient: any = null;
let cofhe: any = null;
const publicClient = createPublicClient({
  chain: arbitrumSepolia,
  transport: http(RPC),
});

function contractAddress(): `0x${string}` {
  const v = $("contract").value.trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(v)) throw new Error("Set the contract address first.");
  return v as `0x${string}`;
}

async function connect() {
  const eth = (window as any).ethereum;
  if (!eth) throw new Error("No injected wallet found.");
  const chainHex = await eth.request({ method: "eth_chainId" });
  if (parseInt(chainHex, 16) !== CHAIN_ID) {
    // Ask to switch to Arbitrum Sepolia; never operate on mainnet here.
    await eth.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: "0x66eee" }],
    });
    const after = await eth.request({ method: "eth_chainId" });
    if (parseInt(after, 16) !== CHAIN_ID) {
      throw new Error("Refusing to continue: switch to Arbitrum Sepolia (421614). Mainnet is not enabled.");
    }
  }
  const accounts = await eth.request({ method: "eth_requestAccounts" });
  account = accounts[0];
  walletClient = createWalletClient({
    account: account!,
    chain: arbitrumSepolia,
    transport: custom(eth),
  });
  const config = createCofheConfig({ supportedChains: [chains.arbSepolia] });
  cofhe = createCofheClient(config);
  await cofhe.connect(publicClient, walletClient);
  log(`Connected ${account} on Arbitrum Sepolia.`);
}

async function write(fn: string, args: any[], value?: bigint) {
  const hash = await walletClient.writeContract({
    address: contractAddress(),
    abi: ABI,
    functionName: fn,
    args,
    value,
  });
  log(`${fn} tx: ${hash}`);
  await publicClient.waitForTransactionReceipt({ hash });
  log(`${fn} confirmed.`);
  return hash;
}

async function read(fn: string, args: any[] = []) {
  return publicClient.readContract({
    address: contractAddress(),
    abi: ABI,
    functionName: fn as any,
    args: args as any,
  });
}

function guessSeconds(): bigint {
  const [h, m, s] = $("guess").value.split(":").map(Number);
  if ([h, m, s].some((n) => Number.isNaN(n))) throw new Error("Pick a time HH:MM:SS.");
  return BigInt(h * 3600 + m * 60 + s);
}

async function encryptGuess() {
  const [hash, proof] = await cofhe
    .encryptInputs([Encryptable.uint32(guessSeconds())])
    .setConsumingContract(contractAddress())
    .execute();
  return [hash, proof];
}

async function refresh() {
  const roundId = BigInt($("round").value || "0");
  if (roundId === 0n) return;
  const r: any = await read("getRound", [roundId]);
  const credit: any = account ? await read("credits", [account]) : 0n;
  document.getElementById("status")!.textContent =
    `Round ${roundId}: ${PHASES[Number(r[2])]} | players ${r[4]}/${r[3]} | leg ${r[6]} | ` +
    `pot ${formatEther(r[10])} test ETH | winner ${r[11]} | refunded ${r[12]} | ` +
    `your credit ${formatEther(credit)} test ETH`;
}

function on(id: string, fn: () => Promise<void>) {
  document.getElementById(id)!.addEventListener("click", async () => {
    try {
      await fn();
      await refresh().catch(() => {});
    } catch (e: any) {
      log("Error: " + (e?.shortMessage || e?.message || String(e)));
    }
  });
}

on("connect", connect);
on("create", async () => {
  const mode = Number(($("mode") as unknown as HTMLSelectElement).value);
  const maxPlayers = mode === 0 ? 2 : Number($("maxPlayers").value);
  await write("createRound", [mode, maxPlayers, 3600n, 3600n]);
  const next: any = await read("nextRoundId");
  $("round").value = String(next - 1n);
  log(`Created round ${next - 1n}. Join it with your encrypted guess.`);
});
on("join", async () => {
  const [hash, proof] = await encryptGuess();
  log("Guess encrypted locally; only ciphertext goes onchain.");
  await write("join", [BigInt($("round").value), hash, proof], parseEther($("bid").value));
});
on("tieGuess", async () => {
  const [hash, proof] = await encryptGuess();
  await write("submitTieGuess", [BigInt($("round").value), hash, proof]);
});
on("close", async () => {
  await write("closeLeg", [BigInt($("round").value)]);
  log("Closed. Only the winner + tie flag are now decryptable.");
});
on("settle", async () => {
  const roundId = BigInt($("round").value);
  const [bestHandle, tieHandle]: any = await read("revealHandles", [roundId]);
  const w = await cofhe.decryptForTx(bestHandle).withoutACP().execute();
  const t = await cofhe.decryptForTx(tieHandle).withoutACP().execute();
  log(`Revealed winner value + tie=${t.decryptedValue}. Submitting proof…`);
  await write("settle", [roundId, w.decryptedValue, w.signature, t.decryptedValue, t.signature]);
});
on("withdraw", async () => write("withdraw", []));
on("myGuess", async () => {
  const roundId = BigInt($("round").value);
  const handle: any = await read("guessHandleOf", [roundId, account]);
  await cofhe.acp.getOrCreateSelfACP();
  const plain = await cofhe.decryptForView(handle, FheTypes.Uint32).execute();
  const s = Number(plain);
  log(
    `Your sealed guess: ${String(Math.floor(s / 3600)).padStart(2, "0")}:` +
      `${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:` +
      `${String(s % 60).padStart(2, "0")} (only you can decrypt this)`
  );
});
on("refresh", refresh);
