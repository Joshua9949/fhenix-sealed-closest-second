# Sealed Closest Second Wins

A confidential time-guessing pot game built on [Fhenix CoFHE](https://docs.fhenix.io),
rehearsed on **Arbitrum Sepolia** (chain 421614). Built by Joshua.

Guess a time of day. Your guess is encrypted in your browser with `@cofhe/sdk`
before it touches the chain. The secret target is an **encrypted random value
nobody knows** — not even the round creator. The contract computes each
player's encrypted distance to the target and tracks the encrypted leader
entirely on ciphertext (`FHE.gte/sub/select/lt/eq`). At close, only two values
are made publicly decryptable: the winning address and a tie flag. Losing
guesses, the target, and all distances are never revealed.

## Rules

- **Duel**: exactly 2 players. **Open**: up to 10 players, starts anyway at
  the join deadline with ≥ 2 players.
- Players choose their own bid, minimum **0.001 test ETH** (adapted down from
  0.01 in earlier editions because Arbitrum Sepolia faucet drips are small).
- Closest encrypted guess to the secret target second wins the whole pot.
- **Tie**: tie-breaker leg on the same pot, no new bids, new encrypted target
  and guesses. Up to 2 tie legs, then everyone is refunded.
- Fewer than 2 players at the deadline, an empty tie leg, or nobody revealing
  within 7 days of close → full refunds. Funds can never be locked.
- Winnings and refunds are pull payments (`withdraw()`).

## Privacy model — honestly

| Hidden (encrypted) | Public |
| --- | --- |
| Every guess | Wallet addresses (sender/receiver) |
| Secret target time | Bid amounts (native token `msg.value`) |
| Every distance to target | Timing, round sizes, pot total |
| Leader until close | Winner + tie flag after close |

- This is **confidentiality, not anonymity**. Bid amounts are public because
  native ETH cannot be shielded in `msg.value`; encrypting bids would need a
  confidential token (FHERC20 / ERC20Confidential) and is a possible later
  upgrade, not part of this rehearsal.
- Decryption today runs through Fhenix's **Teecryptor TEE**. The contract
  verifies its ECDSA signature onchain (`publishDecryptResult`) before paying.
  A threshold network is Fhenix's planned replacement.
- Each player can decrypt **only their own** guess (ACL `allow` to that
  player). Guess handles are never made public.

## How a round flows

1. `createRound(mode, maxPlayers, joinWindow, tieWindow)` — draws the
   encrypted target via `FHE.randomEuint32() % 86400`.
2. `join(roundId, encGuess, proof)` payable — SDK encrypts the guess
   client-side, bound to this contract; contract updates the encrypted leader.
3. `closeLeg(roundId)` — permissionless once full or past deadline;
   `FHE.allowPublic` on leader + tie flag only.
4. Anyone calls SDK `decryptForTx(handle).withoutACP()` offchain, then
   `settle(roundId, winner, winnerSig, tie, tieSig)` onchain.
5. Winner (or refunded players) call `withdraw()`.

## Run it

```bash
npm install
npm test                    # CoFHE mock tests (6 passing)
npx hardhat run scripts/play-duel.ts   # full local dry-run round on mocks
npm run web:build           # static frontend -> web/dist/
```

### Arbitrum Sepolia deploy + play

Needs two throwaway wallets funded with a little Arbitrum Sepolia test ETH
(see `STATE.md` for addresses and faucet links). Keys live only in `.env`
(chmod 600, gitignored) — see `.env.example`.

```bash
npm run deploy:arb-sepolia  # writes deployment.json, refuses mainnet
npm run play:arb-sepolia    # full Duel: create/join/close/decrypt/settle/withdraw
```

Frontend: serve `web/dist/` statically, connect a wallet on Arbitrum Sepolia,
paste the contract address. The app refuses mainnet.

## Stack (verified 2026-12-23)

- `@cofhe/sdk@1.0.1`, `@cofhe/hardhat-plugin@1.0.1`,
  `@fhenixprotocol/cofhe-contracts@1.0.0` (the pairing Fhenix docs specify;
  npm `latest` for cofhe-contracts is 1.0.5, untested here)
- Hardhat 2, Solidity 0.8.28, `evmVersion: cancun`, viaIR
- Arbitrum Sepolia RPC `https://sepolia-rollup.arbitrum.io/rpc`,
  explorer https://sepolia.arbiscan.io
- CoFHE testnet endpoint for chain 421614 ships in `@cofhe/sdk/chains`
  (`arbSepolia`, environment TESTNET)

## Deployment — Arbitrum Sepolia (live, 2026-12-23)

Contract: [`0x10336BFdc39D93723DEDdfc5e76FD8E3cAF5E9BF`](https://sepolia.arbiscan.io/address/0x10336BFdc39D93723DEDdfc5e76FD8E3cAF5E9BF)
Deploy tx: [`0x7fd56385…91ca54`](https://sepolia.arbiscan.io/tx/0x7fd56385b02b104dae1423f78085ea5616fb61a3c533ec87a2e427f9ef91ca54)

A full Duel round (round 1) was played end-to-end with real CoFHE
encryption/decryption: both players bid 0.001 test ETH with encrypted
guesses, only the winner + tie flag were revealed (`tie = 0`), the winner
withdrew the 0.002 test ETH pot, and the contract balance returned to 0.
The losing guess was never made public (`guessIsPublic = false` for both
players; `revealIsPublic = true` for leader + tie flag only). Full tx list
in `STATE.md`.

## Status

Local build + mock tests (6 passing) + live Arbitrum Sepolia deploy and
played Duel round complete. Mainnet requires Fhenix whitelist review plus
explicit approval — nothing here deploys to mainnet.

Built by Joshua.
