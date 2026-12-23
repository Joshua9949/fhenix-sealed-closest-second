// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import "@fhenixprotocol/cofhe-contracts/FHE.sol";

/// @title Sealed Closest Second Wins
/// @notice A confidential time-guessing pot game on Fhenix CoFHE.
///         Players bid native token (public amount) and submit an ENCRYPTED
///         guess (second of day, 0-86399). The secret target time is drawn
///         as an encrypted random value nobody knows, not even the creator.
///         The contract computes each encrypted distance and tracks the
///         encrypted leader entirely on ciphertext. At close, only two
///         values are made publicly decryptable: the winning address and a
///         tie flag. Losing guesses, the target, and all distances are
///         never revealed.
/// @dev Privacy limits, honestly: sender/receiver/timing and bid amounts
///      (native token) are public. Only encrypted values are hidden.
///      Decryption today runs through Fhenix's Teecryptor TEE; the
///      contract verifies its signature before acting on a reveal.
///      Built by Joshua.
contract SealedClosestSecondWins {
    uint256 public constant MIN_BID = 0.001 ether;
    uint8 public constant MAX_PLAYERS_CAP = 10;
    uint8 public constant MAX_TIE_LEGS = 2; // leg 0 + up to 2 tie-breaker legs
    uint32 public constant SECONDS_PER_DAY = 86400;
    uint32 public constant DIST_SENTINEL = 100000; // > max possible distance
    uint256 public constant REVEAL_WINDOW = 7 days;

    enum Mode {
        Duel, // exactly 2 players
        Open // 2..maxPlayers, starts anyway at deadline with >= 2
    }

    enum Phase {
        Joining, // accepting bids + encrypted guesses (leg 0)
        TieGuessing, // tie-breaker leg: new encrypted guesses, no new bids
        Reveal, // closed; winner + tie flag publicly decryptable
        Finished // settled to winner or refunded
    }

    struct Round {
        address creator;
        Mode mode;
        Phase phase;
        uint8 maxPlayers;
        uint8 playerCount;
        uint8 submittedThisLeg;
        uint8 leg;
        uint64 joinDeadline;
        uint64 legDeadline;
        uint64 revealDeadline;
        uint64 tieWindow;
        uint256 pot;
        address winner;
        bool refunded;
        euint32 target; // encrypted secret second-of-day, never revealed
        euint32 bestDist; // encrypted smallest distance so far this leg
        eaddress bestPlayer; // encrypted current leader
        ebool tieFlag; // encrypted: >= 2 players share the best distance
    }

    uint256 public nextRoundId = 1;
    mapping(uint256 => Round) private _rounds;
    mapping(uint256 => address[]) private _players;
    mapping(uint256 => mapping(address => uint256)) public bidOf;
    mapping(uint256 => mapping(address => bool)) public hasJoined;
    mapping(uint256 => mapping(uint8 => mapping(address => bool)))
        public submittedInLeg;
    mapping(uint256 => mapping(address => euint32)) private _lastGuess;
    mapping(address => uint256) public credits; // pull payments

    bool private _locked;

    event RoundCreated(
        uint256 indexed roundId,
        address indexed creator,
        Mode mode,
        uint8 maxPlayers,
        uint64 joinDeadline
    );
    event PlayerJoined(
        uint256 indexed roundId,
        address indexed player,
        uint256 bid,
        uint8 playerCount
    );
    event TieGuessSubmitted(
        uint256 indexed roundId,
        address indexed player,
        uint8 leg
    );
    event LegClosed(
        uint256 indexed roundId,
        uint8 leg,
        bytes32 bestPlayerHandle,
        bytes32 tieFlagHandle
    );
    event TieBreakerStarted(uint256 indexed roundId, uint8 leg, uint64 legDeadline);
    event RoundSettled(uint256 indexed roundId, address indexed winner, uint256 pot);
    event RoundRefunded(uint256 indexed roundId, uint256 pot);
    event Withdrawn(address indexed account, uint256 amount);

    modifier nonReentrant() {
        require(!_locked, "reentrant");
        _locked = true;
        _;
        _locked = false;
    }

    // ------------------------------------------------------------------
    // Round lifecycle
    // ------------------------------------------------------------------

    /// @param mode Duel (2 players) or Open (up to maxPlayers)
    /// @param maxPlayers ignored for Duel (forced to 2); 3..10 for Open
    /// @param joinWindow seconds the joining phase stays open
    /// @param tieWindow seconds each tie-breaker leg stays open
    function createRound(
        Mode mode,
        uint8 maxPlayers,
        uint64 joinWindow,
        uint64 tieWindow
    ) external returns (uint256 roundId) {
        require(joinWindow >= 60, "join window too short");
        require(tieWindow >= 60, "tie window too short");
        uint8 cap = mode == Mode.Duel ? 2 : maxPlayers;
        require(cap >= 2 && cap <= MAX_PLAYERS_CAP, "bad maxPlayers");

        roundId = nextRoundId++;
        Round storage r = _rounds[roundId];
        r.creator = msg.sender;
        r.mode = mode;
        r.phase = Phase.Joining;
        r.maxPlayers = cap;
        r.joinDeadline = uint64(block.timestamp) + joinWindow;
        r.tieWindow = tieWindow;
        _initLeg(r);
        emit RoundCreated(roundId, msg.sender, mode, cap, r.joinDeadline);
    }

    /// @notice Join with a bid (public native amount) and an encrypted guess.
    /// @param encGuess SDK-encrypted euint32 second-of-day (0-86399)
    /// @param inputProof SDK input proof bound to this contract + sender
    function join(
        uint256 roundId,
        externalEuint32 encGuess,
        bytes calldata inputProof
    ) external payable {
        Round storage r = _rounds[roundId];
        require(r.phase == Phase.Joining, "not joining");
        require(block.timestamp < r.joinDeadline, "joining closed");
        require(r.playerCount < r.maxPlayers, "round full");
        require(!hasJoined[roundId][msg.sender], "already joined");
        require(msg.value >= MIN_BID, "bid below minimum");

        hasJoined[roundId][msg.sender] = true;
        bidOf[roundId][msg.sender] = msg.value;
        _players[roundId].push(msg.sender);
        r.playerCount += 1;
        r.pot += msg.value;

        _submitGuess(roundId, r, encGuess, inputProof);
        emit PlayerJoined(roundId, msg.sender, msg.value, r.playerCount);
    }

    /// @notice Tie-breaker leg guess. Same pot, no new bid.
    function submitTieGuess(
        uint256 roundId,
        externalEuint32 encGuess,
        bytes calldata inputProof
    ) external {
        Round storage r = _rounds[roundId];
        require(r.phase == Phase.TieGuessing, "not a tie leg");
        require(block.timestamp < r.legDeadline, "tie leg closed");
        require(hasJoined[roundId][msg.sender], "not a player");
        require(
            !submittedInLeg[roundId][r.leg][msg.sender],
            "already guessed this leg"
        );
        _submitGuess(roundId, r, encGuess, inputProof);
        emit TieGuessSubmitted(roundId, msg.sender, r.leg);
    }

    /// @notice Close the current leg and make ONLY the leader + tie flag
    ///         publicly decryptable. Permissionless.
    function closeLeg(uint256 roundId) external {
        Round storage r = _rounds[roundId];
        if (r.phase == Phase.Joining) {
            require(
                r.playerCount == r.maxPlayers ||
                    block.timestamp >= r.joinDeadline,
                "joining still open"
            );
            if (r.playerCount < 2) {
                _refund(roundId, r);
                return;
            }
        } else if (r.phase == Phase.TieGuessing) {
            require(
                r.submittedThisLeg == r.playerCount ||
                    block.timestamp >= r.legDeadline,
                "tie leg still open"
            );
            if (r.submittedThisLeg == 0) {
                _refund(roundId, r);
                return;
            }
        } else {
            revert("nothing to close");
        }

        r.phase = Phase.Reveal;
        r.revealDeadline = uint64(block.timestamp) + uint64(REVEAL_WINDOW);
        FHE.allowPublic(r.bestPlayer);
        FHE.allowPublic(r.tieFlag);
        emit LegClosed(
            roundId,
            r.leg,
            eaddress.unwrap(r.bestPlayer),
            ebool.unwrap(r.tieFlag)
        );
    }

    /// @notice Settle with Teecryptor-signed decrypt results obtained
    ///         offchain via the SDK's decryptForTx. Permissionless.
    /// @param winnerPlain decrypted leader address as uint256
    /// @param tiePlain decrypted tie flag (0 or 1)
    function settle(
        uint256 roundId,
        uint256 winnerPlain,
        bytes calldata winnerSig,
        uint256 tiePlain,
        bytes calldata tieSig
    ) external {
        Round storage r = _rounds[roundId];
        require(r.phase == Phase.Reveal, "not in reveal");
        // publishDecryptResult verifies the Teecryptor signature onchain
        // and reverts if invalid. Winner + tie flag are meant to be public.
        // (cofhe-contracts 1.0.0 exposes no FHE.verifyDecryptResult wrapper
        // despite the docs; publish is the documented equivalent here.)
        FHE.publishDecryptResult(
            uint256(eaddress.unwrap(r.bestPlayer)),
            winnerPlain,
            winnerSig
        );
        FHE.publishDecryptResult(
            uint256(ebool.unwrap(r.tieFlag)),
            tiePlain,
            tieSig
        );

        if (tiePlain == 1) {
            if (r.leg < MAX_TIE_LEGS) {
                r.leg += 1;
                r.phase = Phase.TieGuessing;
                r.legDeadline = uint64(block.timestamp) + r.tieWindow;
                _initLeg(r);
                emit TieBreakerStarted(roundId, r.leg, r.legDeadline);
            } else {
                _refund(roundId, r);
            }
            return;
        }

        address winner = address(uint160(winnerPlain));
        require(hasJoined[roundId][winner], "winner not a player");
        r.winner = winner;
        r.phase = Phase.Finished;
        uint256 pot = r.pot;
        r.pot = 0;
        credits[winner] += pot;
        emit RoundSettled(roundId, winner, pot);
    }

    /// @notice If nobody reveals within the window, refund everyone.
    ///         Funds can never be locked by an absent revealer.
    function forceRefund(uint256 roundId) external {
        Round storage r = _rounds[roundId];
        require(r.phase == Phase.Reveal, "not in reveal");
        require(block.timestamp > r.revealDeadline, "reveal window open");
        _refund(roundId, r);
    }

    /// @notice Pull payment for winnings and refunds.
    function withdraw() external nonReentrant {
        uint256 amount = credits[msg.sender];
        require(amount > 0, "nothing to withdraw");
        credits[msg.sender] = 0;
        (bool ok, ) = msg.sender.call{value: amount}("");
        require(ok, "transfer failed");
        emit Withdrawn(msg.sender, amount);
    }

    // ------------------------------------------------------------------
    // Views
    // ------------------------------------------------------------------

    function getRound(
        uint256 roundId
    )
        external
        view
        returns (
            address creator,
            Mode mode,
            Phase phase,
            uint8 maxPlayers,
            uint8 playerCount,
            uint8 submittedThisLeg,
            uint8 leg,
            uint64 joinDeadline,
            uint64 legDeadline,
            uint64 revealDeadline,
            uint256 pot,
            address winner,
            bool refunded
        )
    {
        Round storage r = _rounds[roundId];
        return (
            r.creator,
            r.mode,
            r.phase,
            r.maxPlayers,
            r.playerCount,
            r.submittedThisLeg,
            r.leg,
            r.joinDeadline,
            r.legDeadline,
            r.revealDeadline,
            r.pot,
            r.winner,
            r.refunded
        );
    }

    function playersOf(uint256 roundId) external view returns (address[] memory) {
        return _players[roundId];
    }

    /// @notice Handles a client feeds to SDK decryptForTx after closeLeg.
    function revealHandles(
        uint256 roundId
    ) external view returns (bytes32 bestPlayerHandle, bytes32 tieFlagHandle) {
        Round storage r = _rounds[roundId];
        return (eaddress.unwrap(r.bestPlayer), ebool.unwrap(r.tieFlag));
    }

    /// @notice A player's own latest guess handle. ACL grants decryption
    ///         to that player only (plus this contract); never public.
    function guessHandleOf(
        uint256 roundId,
        address player
    ) external view returns (bytes32) {
        return euint32.unwrap(_lastGuess[roundId][player]);
    }

    /// @notice Encrypted target handle. ACL grants decryption to this
    ///         contract only; exposing the handle reveals nothing.
    function targetHandleOf(uint256 roundId) external view returns (bytes32) {
        return euint32.unwrap(_rounds[roundId].target);
    }

    function guessIsPublic(
        uint256 roundId,
        address player
    ) external view returns (bool) {
        return FHE.isPubliclyAllowed(_lastGuess[roundId][player]);
    }

    function revealIsPublic(uint256 roundId) external view returns (bool) {
        Round storage r = _rounds[roundId];
        return
            FHE.isPubliclyAllowed(r.bestPlayer) &&
            FHE.isPubliclyAllowed(r.tieFlag);
    }

    // ------------------------------------------------------------------
    // Internals
    // ------------------------------------------------------------------

    function _initLeg(Round storage r) internal {
        // Encrypted random target in [0, 86399]. Nobody knows it.
        r.target = FHE.rem(
            FHE.randomEuint32(),
            FHE.asEuint32(SECONDS_PER_DAY)
        );
        FHE.allowThis(r.target);
        r.bestDist = FHE.asEuint32(DIST_SENTINEL);
        FHE.allowThis(r.bestDist);
        r.bestPlayer = FHE.asEaddress(address(0));
        FHE.allowThis(r.bestPlayer);
        r.tieFlag = FHE.asEbool(false);
        FHE.allowThis(r.tieFlag);
        r.submittedThisLeg = 0;
    }

    function _submitGuess(
        uint256 roundId,
        Round storage r,
        externalEuint32 encGuess,
        bytes calldata inputProof
    ) internal {
        euint32 guess = FHE.asEuint32(encGuess, inputProof);
        FHE.allowThis(guess);
        FHE.allow(guess, msg.sender); // player can decrypt own guess only
        _lastGuess[roundId][msg.sender] = guess;
        submittedInLeg[roundId][r.leg][msg.sender] = true;
        r.submittedThisLeg += 1;

        // Encrypted absolute distance |guess - target|.
        ebool guessGte = FHE.gte(guess, r.target);
        euint32 dist = FHE.select(
            guessGte,
            FHE.sub(guess, r.target),
            FHE.sub(r.target, guess)
        );

        // First guess of a leg always leads (submitted count is public),
        // so an out-of-range guess can never strand the leader at zero.
        bool hadLeader = r.submittedThisLeg > 1;
        ebool isBetter = hadLeader
            ? FHE.lt(dist, r.bestDist)
            : FHE.asEbool(true);
        ebool isEqual = hadLeader
            ? FHE.eq(dist, r.bestDist)
            : FHE.asEbool(false);

        // Tie if equal-best and not beaten; a strictly better guess clears it.
        ebool newTie = FHE.select(
            isBetter,
            FHE.asEbool(false),
            FHE.select(isEqual, FHE.asEbool(true), r.tieFlag)
        );
        r.tieFlag = newTie;
        FHE.allowThis(r.tieFlag);

        r.bestDist = FHE.select(isBetter, dist, r.bestDist);
        FHE.allowThis(r.bestDist);

        r.bestPlayer = FHE.select(
            isBetter,
            FHE.asEaddress(msg.sender),
            r.bestPlayer
        );
        FHE.allowThis(r.bestPlayer);
    }

    function _refund(uint256 roundId, Round storage r) internal {
        r.phase = Phase.Finished;
        r.refunded = true;
        uint256 pot = r.pot;
        r.pot = 0;
        address[] storage ps = _players[roundId];
        for (uint256 i = 0; i < ps.length; i++) {
            credits[ps[i]] += bidOf[roundId][ps[i]];
        }
        emit RoundRefunded(roundId, pot);
    }
}
