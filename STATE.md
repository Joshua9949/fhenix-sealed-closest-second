# STATE — Sealed Closest Second Wins (Fhenix CoFHE)

Updated 2026-12-23. Approved scope: free local + Arbitrum Sepolia rehearsal, then repo
publish + X template (approved 2026-12-23). $0 real spend. No mainnet,
no whitelist/Fellowship application yet — pending Joshua's approval.
Repo publish: clean secret-scanned bundle prepared (16 files); creation
pending live-browser GitHub session (no gh auth in build environment).
Target: https://github.com/Joshua9949/fhenix-sealed-closest-second

## Done

- Contract `contracts/SealedClosestSecondWins.sol` compiles (Solidity
  0.8.28, cancun, viaIR) against `@fhenixprotocol/cofhe-contracts@1.0.0`.
  - Encrypted guesses (`externalEuint32` + input proof), encrypted random
    target (`randomEuint32 % 86400`, nobody knows it), encrypted distance
    + leader + tie flag via `gte/sub/select/lt/eq`.
  - Duel (2) and Open (≤10, start-anyway ≥2 at deadline) modes, own bid
    amounts, min 0.001 test ETH, tie-breaker legs on same pot (max 2,
    then refund), deadline/single-player/empty-leg/no-reveal refunds,
    pull payments. Funds cannot lock.
  - Reveal: `closeLeg` → `allowPublic(leader, tieFlag)` only → SDK
    `decryptForTx().withoutACP()` → `settle` verifies Teecryptor
    signatures via `publishDecryptResult`. Guesses/target/distances never
    public; each player can decrypt only their own guess.
- Tests: **6 passing** (`npm test`, CoFHE mocks): full Duel win + pot
  withdrawal, loser-guess ACL (other player cannot decrypt; guess never
  public), tie → tie-breaker leg → winner, Open start-anyway, single-player
  refund, force-refund after 7-day reveal window, forged settle proof and
  rule violations revert.
- Local dry-run: `npx hardhat run scripts/play-duel.ts` played a full round
  on mocks (create/join×2 encrypted/close/decryptForTx/settle/withdraw).
- Frontend `web/` (static, esbuild bundle in `web/dist/`, smoke-tested
  HTTP 200): wallet connect, refuses non-421614 chains, create/join with
  client-side encrypted guess, tie guess, close, settle, withdraw,
  decrypt-own-guess, honest privacy notes, "Built by Joshua." only.
- Scripts refuse mainnet; deploy writes `deployment.json`.

## Verified live 2026-12-23

- Packages: `@cofhe/sdk@1.0.1`, `@cofhe/hardhat-plugin@1.0.1`,
  `@fhenixprotocol/cofhe-contracts` docs pair `1.0.0` (npm latest 1.0.5,
  not used). Hardhat 2 (plugin peer), viem 2.38.6 pinned by SDK.
- Arbitrum Sepolia RPC live, chainId 421614 (`0x66eee`); explorer
  sepolia.arbiscan.io up. SDK `chains.arbSepolia` = TESTNET CoFHE config.
- Discrepancies vs docs/plan:
  - Docs mention `FHE.verifyDecryptResult`, but cofhe-contracts 1.0.0 has
    no such FHE-library wrapper (only internal `Impl`). Used documented
    `FHE.publishDecryptResult`, which verifies + reverts on bad signature.
  - Official cofhe-hardhat-starter is stale (0.7.1 packages, Aug 2026);
    built from current docs instead.
  - Bids are public native amounts (cannot shield `msg.value`); encrypted
    bids would need a confidential token — documented, not faked.

## Live on Arbitrum Sepolia — deployed + played 2026-12-23

Joshua claimed the faucet: deployer/player1 received 0.005 Arbitrum Sepolia
ETH. Gas estimated first (deploy ≈2.41M gas ≈0.000049 ETH at ~0.02 gwei;
whole flow ≪0.005), then 0.002 test ETH was transferred to player2, the
contract deployed, and a full Duel round played with real CoFHE
encrypt/decrypt. $0 real spend.

- Contract: `0x10336BFdc39D93723DEDdfc5e76FD8E3cAF5E9BF`
  https://sepolia.arbiscan.io/address/0x10336BFdc39D93723DEDdfc5e76FD8E3cAF5E9BF
- Deployer / player 1 (winner): `0xE5B9dfA1505dbC77f42ee84D6b630546e7DB3fe5`
- Player 2: `0x5De8666eB5315758BC76b6add9e8000295F5E5EC`
  (keys only in `.env`, chmod 600, gitignored)

All transactions status 1, verified via RPC receipts + events
(explorer page fetch returned 403 to the fetcher; links above are for
manual viewing):

| Step | Tx | Gas used |
| --- | --- | --- |
| Fund player2 (0.002) | `0xb31d88fd2df6de1a1adf63742eeeac126bfc094d300478c9963d2bef229b7eaf` | 21,000 |
| Deploy | `0x7fd56385b02b104dae1423f78085ea5616fb61a3c533ec87a2e427f9ef91ca54` | 2,394,245 |
| createRound (round 1) | `0x945da596639185581a26d125257983b181c0a846e44d563701633b55b8f18791` | 496,114 |
| Player1 join, bid 0.001, encrypted guess | `0x5996104323cb84b80b32f3fe5e73d6f21cb20728c970ab05d4143833bc90d787` | 864,054 |
| Player2 join, bid 0.001, encrypted guess | `0x040b8604314e030968fb130c430a0e4999313585f4ae5b376a0d189540a85e10` | 855,303 |
| closeLeg (allowPublic leader+tie only) | `0x8bec5ecbdff969d78a335b716b1a0f97d530f8e792d939eb75ca9efed3f3f6b1` | 130,423 |
| settle (decryptForTx winner p1, tie=0) | `0x1002167e50c1c722e0846d315b4f77bff7de8cff923adf86c63ff5acde2cd105` | 223,251 |
| Winner withdraw 0.002 pot | `0xc59290d1fae55260743cb60b7dce327e6017f5f2edd08cae6ea8186ffba5a20a` | 45,686 |

Explorer tx links: https://sepolia.arbiscan.io/tx/<hash> for each hash above.

Verified after: round 1 phase Finished (3), winner player1, refunded
false, pot 0, credits 0/0, contract balance 0, `guessIsPublic` false for
both players (losing guess never public), `revealIsPublic` true (only
leader + tie flag revealed). Events RoundCreated/PlayerJoined×2/LegClosed/
RoundSettled/Withdrawn all present. Total gas cost ≈0.000101 test ETH.

Balances after: player1 0.003916202742432227, player2
0.000982796434602697, contract 0 (test ETH). Enough left for several more
testnet rounds in the activity rotation.

## Next approvals needed (in order)

1. Publish public repo (approved 2026-12-23, bundle ready, browser
   session needed) + X proof post by Joshua (social presence for whitelist).
2. Mainnet whitelist/Fellowship application with the real app.
3. Mainnet deploy only after whitelist + exact-amount approval ($5–$10
   brief range, Arbitrum One target). App joins the 4x/week activity
   rotation (testnet activity until mainnet approved).
