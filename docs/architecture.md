# Architecture

Maintainer reference for the workspace: what each package holds, where the CairnX rules live, the gate heights, the
`claimWindowOf` hint and who consumes the packages. `AGENTS.md` keeps the rules; this file keeps the detail behind its
code map. Versions are not listed here: read `packages/*/package.json` (workspace) or
`npm view @inversealtruism/<pkg> version` (published).

## Packages

The workspace is `packages/*` (`pnpm-workspace.yaml`); the root `package.json` is private and names the pnpm version in
`packageManager`. Every package builds with tsup to esm, cjs and dts, except cairnx-replica, which builds to esm and dts
(with `dist/cli.js`, its `cairnx-replica` command), cairnx-pin,
whose build derives its log from recorded blocks and writes one esm module with its types, csd-anchors, whose build
checks its table and writes one esm module with its types, and csd-slh, which builds to esm and dts because its
library, @noble/post-quantum, is ESM only.

| Package | Purpose |
|---|---|
| csd-codec | Consensus codec: bincode fixint-LE, txid, sighash CSD_SIG_V1 (sha256d over taggedHash + CHAIN_ID_HASH), 84-byte header, bits<->target, merkle root/branch/proof, canonicalJson/payloadHash, and for the post-quantum height wtxid, the signature tree (sigTreeRootOfEntries, sigTreeRoot) the constants of H's header and coinbase, and PQ_HEIGHT and KEY_RECORDS_FROM (H and K, as the node's release names them); the constants of the node's transaction rules (TX_VERSION, MIN_OUTPUT_VALUE, MIN_FEE_TX, MIN_FEE_PER_BYTE, COINBASE_MATURITY, SCRIPTSIG_SAME_BYTES, MAX_BLOCK_BYTES, MAX_BLOCK_BYTES_WITHOUT_SIGNATURES_PQ), `keyRecordCommitment(tx, K)` (a key record exactly: the payload's shape, `keyRecordShapeCommitment`, in a transaction whose locktime is K; `isKeyRecordsFrom` is the K a node can name), `rustTrim` (the node's str::trim), and `deserializeBlock` with `blockBytesWithoutSignatures` (the node's measure of a block from H, the coinbase kept whole). Only dep: @noble/hashes. |
| csd-crypto | secp256k1 keygen/signDigest (low-S, RFC-6979)/verifyDigest (the node's rule: the 64 bytes read as compact only, never DER; low S; fail-closed), hash160 addresses, addrFromScriptPubkey (the node's address parser), buildScriptSig, recordAuthor (a mined record's author: the owner of the coin input 0 spends, the source transaction's txid recomputed; only when input 0 carries that owner's 99-byte signature, the whole transaction encodes and input 0's prevTxid is written as the codec writes a txid, at every height, except from the fork height H for an input 0 in the new form's shape, which gives the owner on its own), the deprecated authorOf (the rule below H alone, the caller binding the coin), and the key record's keyCommitment and newAddress. Thin noble wrappers, no hand-rolled crypto. |
| csd-tx | Tx builder: selectInputs (dedupe, unconfirmed-drop, 512 cap), buildSendVerified (takes a verifier such as csd-client verifyInputValues and computes change from the verified input total), buildProposeVerified/buildAttestVerified (DvP value outputs), buildKeyRecordVerified (the key record of the node's post-quantum rule, signed only once the tip has reached the height key records count from, K, which it writes into the locktime; every other builder writes 0 there; `keyRecordTiming` is that check alone, for a wallet that assembles its own record, and where the build names K (csd-codec KEY_RECORDS_FROM, or its `keyRecordsFrom` argument) it refuses a `next.keyRecordsFrom` that differs; its expiry defaults to `keyRecordExpiry`, the next block's epoch plus `KEY_RECORD_EXPIRY_EPOCHS` (24), so a record does not stay valid long after it was signed, and one below the next block's epoch is refused as the node refuses it), the deprecated buildSend and unverified buildPropose/buildAttest, signTx, txToNodeJson, feeCap helpers. The Verified builders and signTx sign through a `TxSigner` (`priv`, whose `curveSigner` is the default and makes the bytes of before, or `signer`; the signer's address takes the change and is an input, and with a `signer` every coin must pay it by the verifier's `owners`); the pure builders keep `priv`. Every builder and selectInputs take `height` (the block a transaction is built for) and `pqHeight` (H, csd-codec PQ_HEIGHT when omitted); while H is null nothing changes, and with H named a height is required. From H: the fee pays csd-codec rulesFeeFloor of the final bytes (record builders included, whose fee is always the caller's), every output holds MIN_OUTPUT_VALUE, change under LEAST_CHANGE goes to the fee, a reward needs COINBASE_MATURITY confirmations, the signed transaction is at most MAX_TX_BYTES, and a fee under nodeFeeFloor builds with `warning`; buildSendVerified and buildKeyRecordVerified given no fee pay nodeFeeFloor of the transaction's shape (src/price.ts), fitted again on the verified total, the signer's areas' lengths from its optional `areaBytes` (else measured once). The rules from H that the builders apply are exported for a caller that assembles its own transaction: `shapeFee` with `shapeOf` and `bytesOf`, `settleChange` and `soleOutputFloor` (src/price.ts). Modules: `at.ts` (BuildAt), `select.ts` (selection, verify and retry), `wire.ts` (node JSON), `signer.ts` (signers), `assemble.ts` (outputs, change, assembly, the computed fee), `builders.ts` (the public builders), `price.ts` (the fee and change arithmetic). |
| csd-client | Typed HTTP RPC client; 4xx doesn't spend retry budget; hostile-boundary tested. Transport, plus verifyInputValues (recomputes each input's source txid; names each coin's owner from it, which csd-tx checks for a signer). Bodies parse with parseJsonExact by default (an integer above 2^53 stays an exact bigint). A body is capped at DEFAULT_MAX_RESPONSE_BYTES unless the caller sets maxResponseBytes: 4 x csd-codec MAX_BLOCK_BYTES_PQ (32 MiB), which holds the node's JSON of the largest block from the post-quantum height (signature areas in hex, 2 bytes each; the rest, at most 2 MiB of a block, at most about 6 bytes each). readCappedText is the one capped body read, with the caller's error: cairnx-replica reads through it, its open server's relay and hostedBlocks' block reads under DEFAULT_MAX_RESPONSE_BYTES, its other reads of our API under their own 16 MiB. |
| csd-light | Light client: headers-first sync, client-side PoW + LWMA-45 bits re-derivation + chainwork + MTP/timestamp rules, verifyTxInclusion, bindBlockBody (the one block bind: exact parse, repeated-txid refusal, merkle compare to a verified header, and every tx served as the node writes it: its txid field the id its body hashes to, each hash, address and script as 0x and lower-case hex and the app type None, Propose or Attest, else body-mismatch, because no hash commits the txid field and the codec reads other spellings to the same bytes; bindBlockTxs is the same bind over txs the caller already parsed exactly; given the fork height H, from H it also requires the coinbase's signature root), syncFromCheckpoint, the rules of H when given it (`pqHeight`: header version 2, a fresh header at most 600 s ahead of the clock or exactly its parent's time plus 60 s, stored headers keeping 7,200 s with that exception), honest trustLevel on every read (balance is rpc-trusted); tipHeaderPowOk and contenderPlausible, the checks before a non-primary RPC backend may win routing; keyRecordCommitment (csd-codec's, re-exported) and applyKeyRecords, the reader's fold of key records (which commitment each address is bound to, from the height K and the fork height H, both null while unnamed; entries at strictly increasing positions, carried on from a state that holds the last one; a key record counts at its first appearance, so the state carries the txid of every record folded and a state without that set is refused). |
| csd-vectors | Golden conformance vectors from the node's frozen golden_vectors.rs, real on-chain data, signature encodings with the node secp256k1 crate's verify_sig verdicts (`SIG_VECTORS`), the key-record set checked against the node by its maintainer (`KEY_RECORD_*`) and the reader's fold cases over it (`KEY_RECORD_FOLD_CASES`, generated by `conformance/gen-keyrecord-vectors.mjs`). Zero deps. |
| cairnx-core (packages/cairnx) | `resolve(events, tipHeight) -> canonical state`, pure deterministic replay (tokens, names+lease+commit-reveal, offers, bids, fills, fees). Ships the normative CONVENTION.md (section 32 is the v2.9 M4/M5 write-up) + portable vectors + replay-hashes. Modules below. |
| cairnx-core/mm (packages/cairnx/src/mm, export `./mm`) | The market maker's sizing and Sunrise pricing math, shared by the maker service and the site. Not consensus: resolve() reads none of it and the root export does not include it. |
| csd-siwc | Sign in with CSD: audience-bound, replay-resistant wallet auth; own Python ref (siwc_ref.py). verifySiwcWithKeyRecord takes the account's key record and a caller's SLH-DSA verifier (csd-slh verifySignInDigest): the new key's signature, or the curve key except from H for an address with a record. |
| csd-slh (packages/slh) | SLH-DSA-SHA2-128s (FIPS 205) as the node uses it: `slhKeygen` (48 bytes read as SK.seed, SK.prf, PK.seed, the node's `slh_keypair_from_seed`), `signTxDigest` (pure FIPS 205 under csd-codec's `SLH_TX_CONTEXT`, hedged, each signature verified under the key before it is returned) and `verifyTxDigest` (the node's `verify_slh_digest`: false, never a throw, for another context, the internal or pre-hash mode, a flipped bit or a wrong length), the signature areas (`newSigArea`, `sameSigArea`, `parseSigArea`: new, same, old or null), sign-in signatures under their own context (`signSignInDigest`, `verifySignInDigest`, csd-codec `SLH_SIGNIN_CONTEXT`), the key derivation frozen on 2026-12-07 (`deriveSecret`, `signingSeed`, `deriveKey`: a 64-byte BIP-39 seed to the 48 bytes of a key slot, its vectors in csd-vectors `KEY_DERIVATION_*` and its Python reference in `conformance/derive_ref.py`), and `verifyTx` with `TX_REFUSALS` (the node's transaction rules of mempool admission before and from H, in the node's order, one reason code per refusal; given the coins spent, the addresses' key records and K, the locktime a key record carries; the old form through csd-crypto, which csd-slh depends on). Its known answers are in `test/vectors.json` and NIST's ACVP set in `test/acvp.json`; the deterministic signer is test-only and not exported. The only package on @noble/post-quantum and the noble 2.x line; `slhTxSigner(key, addr)`, the signer csd-tx's builders take (the new form on an address's first input, the byte 2 on the rest, hedged and verified before it is returned, the address an input, its areas' lengths named in `areaBytes`); a leaf: no workspace package depends on it, csd-tx included (the signer has csd-tx's `TxSigner` shape, pinned by csd-slh's test through csd-tx). The node's release names H 168,000 and K 165,000 (csd-codec `PQ_HEIGHT`, `KEY_RECORDS_FROM`). Its window adds the steps of `docs/release.md`, csd-slh's release gate (fips205 0.5.0's known answers regenerated and compared, its suite, the opt-in test against the node's fixture files). |
| cairnx-replica (packages/replica) | A CairnX replica over cairnx-core (a peer dependency): the basis each store is filled from and the level and proof it gives every answer (`checkBasis`, `levelOf`, `proofOf`, `basisKey`), the source and store types, `memoryStore`, and the internal loop (`replicaLoop`: a source's steps checked against the contract and committed to a store, reorgs rolled back, failures backed off; rows read back are checked against the events hash and a rows hash over their full content) with `heldReplay` (the default, over cairnx-core's held replay contexts) and `fullReplay`, the only ways to a resolved state, since no state is persisted; `./testing` holds `fixtureSource` and the event factories; `./browser` and `./server` add `nodeBlocks`, complete blocks from one's own node (a loopback address in a page; also private ranges and `CAIRNX_OWN_NODE_HOSTS` on a server) bound to its headers with authors bound by `recordAuthor`, `hostedBlocks`, complete blocks from the front door's `/api/blocks` bound to headers from an anchor (verified with csd-light in a window, with its reorg and reseed rules) or the caller's `VerifiedHeaders`, and `readBlocks`; the reader, `open` and `openLog`: `name` (cairnx-core's `nameView`), `balance`, `primary`, `state`, `events` and `transfers` (the applied log's token moves), paged by one cursor bound to the events hash below it, and `dryRun` answered `verified` only when the basis is level 3, the gate tables agree, the loop is synced at a fresh tip that no witness's plausible higher tip beats and, for an anchor or caller root, a witness on another origin confirmed the branch within 30 minutes, else `shown` with the codes that failed; `nodeWitness`, `hostedWitness` and `local`; `pinned`, a release's log below a pin checked by its sha256, events hash, gate table and state hash and by the pin's block hash against the root above it, `checkPin`, `derivePin` (`./server`) and the `hosted` preset; `./display`, our API's name and token reads at level 1, never verified, without `resolve()`; `nameHistory` and `appliedIds` (`.`), the resolver's five state reads (`readState`, `readName`, `readResolve`, `readNameHistory`, `readProfile`, with `leaseInfo` and `nameDetailsOf`, `.`) and, in `./server` only, `replicaReads` (those reads from `reader.snapshot()`, withheld with 503 while the replica's state is not one to serve), `openServer` with `listen` (the open server, also `cairnx-replica serve`: the paths cairn-wallet sends to a server its user adds, relayed to one's own node as the front door relays them, header ranges from the node's `/block/height/:h`, and the name routes from `replicaReads`) and the CairnX resolver's indexer `Scanner` with `indexerFeed`, a feed source over it (level 1, or 2 with `verifyInclusion`, whose tip is then the final height; `scripts/move-residual.mjs` prints the residual against the resolver it came from); from H each event of a block read and of the Scanner (with `rawTxAt`) carries its fee, bound from the source transaction of every input (CONVENTION section 42); the tuple of each boundary the loop holds (`status().tuple`) and the comparison with a reference's tuples (`reference`, `status().compare`, `PIN_DISPUTED`, a recount from blocks in `./server`). |
| cairnx-pin (packages/pin) | The pin for cairnx-replica's `pinned()`: `pin.json` and its log, derived at build from cairnx-core's recorded block fixture and the package's deltas (the blocks above the fixture that hold a record) and refused unless the three hashes match; `scripts/generate-pin.mjs`, run by hand on a host with its own node, makes the next delta and pin from a released header anchor. No runtime dependency. |
| csd-anchors (packages/anchors) | The shared block-hash anchors as data: `anchors.json` (one table on the 4,096-block grid with explicit heights, its floor and the CairnX activation root at 29,859) and `ANCHORS`, the same as a deep-frozen module. The build refuses a table that fails its shape rules or is not its own canonical text. `scripts/generate-anchors.mjs`, run by hand on the deploy host, makes the next table from cairn's three-source input by walking headers through csd-light from the committed floor, and `--check` re-walks the committed table and requires each entry canonical at a second RPC (`.github/workflows/anchors-check.yml`, started by hand). `scripts/render-wallet.mjs` renders the wallet's two generated files from the table byte for byte. No runtime dependency and no dependent in this workspace. |
| cairnx-api (packages/cairnx-api) | The types and pure handlers of the CairnX read API, version 1, over cairnx-core (an exact peer dependency): the envelope (`At`, `Page`, `Refusal`), the six lists' rows over the core's state types (counts in place of the unbounded `fills` and `offers` arrays), the error codes with their HTTP statuses (`ERRORS`), the closed parameter table of each route (`ROUTE_TABLE`) and `parseQuery`, which refuses any parameter outside it, and the cursor codec of each list order (`CURSORS`); `./handlers` holds `prepareView`, the frozen view of one published state with `rev`, and `answer`, a v1 read of any of the six lists from the views held. No I/O, browser-safe. From 1.0.0 the package is the API's contract (its README): additions in any release, a removal only after six months' notice. |

## cairnx-core modules (`packages/cairnx/src/`)

- `resolve.ts`: the replay as a fold over events in apply order (one step per event; the closing sweep and the
  materialized state at the tip are its only tip-dependent end) and its apply order (`applyOrder`, `eventId`:
  CONVENTION section 33.3) and the minimum fee by kind and height (`feeVerdict`, CONVENTION section 42); its
  per-record handlers and shared state context live in `resolve/`, whose handlers write each token move (CONVENTION
  section 41) on the applied entry at the line that moves the balance, and `resolve/store.ts` holds the offers, bids, names and recapture reservations with the replay's private indexes (expiry
  queues in `resolve/minqueue.ts`; candidates per owner for the reservation caps, per holder for the live-hold cap, per
  seller and give asset for the bulk cancel, per name for the voids) and the only writes to the fields they key on; its
  sweep applies each expiry at the first height it is due, one batch per such height in ascending order, while every
  height and tip the fold has read is a safe integer, and one batch per sweep from the first that is not (the fold's
  `inDomain` in `resolve.ts`, CONVENTION section 5).
- `replay-context.ts`: the held replay context (`newReplayContext`): `resolve.ts`'s fold kept between tips, fed whole
  blocks in order, answering in place at the last height it was given, refusing (`ReplayContextRefusal`) a height or
  tip outside `isChainHeight` (in `types.ts`, the rule the fold's `inDomain` reads too) and an event whose position
  (`events.ts` `isIndex`) or id is outside `applyOrder`'s domain, keeping a one-level copy of each event it is given,
  and copying in each answer what a later advance writes (open offers, every bid, the log) while freezing what it
  shares.
- `types.ts`: all gate heights, fee constants, regexes, RESERVED_NAMES, and the pure client selectors including
  claimWindowOf.
- `records.ts`: parseRecord, explainRecord (the record code of a refusal) and its per-record key allow-sets; the
  builders, which throw RecordError.
- `codes.ts`: CONVENTION section 40, the reason-code table the applied log and the record checks use (REASON_CODES,
  REASON_CODE_OUTCOME, CAP_CODES); not consensus, since canonicalState leaves the log out. `decidesState` (an entry
  applied, or refused by one of REFUSALS_THAT_WRITE) is what resolve()'s unreadFee "by-rule" reads from the log.
- `unreadfee.ts`: CONVENTION section 42, a reader that has not read a fee: feesThatDecide (the events without a fee
  whose record the rules would apply) and readDecidingFees (reads those fees until none is named).
- `preflight.ts`: previewFill, requiredFillOutputs, buildFeeHeight, fillIsSafe, finalizeWinnerCheck, fillEndorsement,
  fillOutputPlan.
- `verifyfill.ts`: verifyFillSpv + bindOfferTerms, the shared fail-closed fill fund boundary.
- `primary.ts`: pickPrimaryName.
- `forward.ts`: CONVENTION section 35.4, forward resolution: resolveNameIn (the address a name receives at) and nameView
  (the class, owner, address and profile a reader shows); both read `names` only.
- `version.ts`: CAIRNX_CORE_VERSION, the package's version (equal to package.json's).
- `gates.ts`: GATE_HEIGHTS, the gate table (ACTIVATION_HEIGHT and every V<n>_HEIGHT by name), built from the constants of
  `types.ts`.
- `client.ts`: claim-burial depth helpers.
- `paidto.ts`: outputs to paidTo aggregation for ChainEvent builders.
- `events.ts`: CONVENTION section 33, the rule from a block to events (eventOfTx, blockMembers, blockEvents); the
  author is an input the caller binds with csd-crypto recordAuthor, and so is the fee, which feeFromSources binds to
  the source transactions of the inputs and feeOfTx sums (section 42).
- `hashes.ts`: CONVENTION section 34, the state hash and the events hash replicas compare (stateHash,
  eventsHashStep, eventsHash).
- `fillclosed.ts`: whether a buyer's proven fill closed the offer behind its fclaim hold.
- `holdcount.ts`: countOtherHoldsAtGrant, the buyer's other live holds at an fclaim's grant (verifyFillSpv's cap
  input).
- `admission.ts`: provenOfferRefusal, the admission check for a merkle-proven offer Propose (domain, the activation
  height, the convention's minimum fee on the offer's proven fee, and the resolver's stateless offer rules, each read
  from its resolver home).

## conformance/

`cairnx_ref.py` and `siwc_ref.py` (independent Python oracles, written from spec, kept independent), `crosscheck*.mjs`,
`fuzz-resolve.mjs`, the per-gate `v2x-*-crosslang.mjs` files, and the report-only audit tooling: `invariants.mjs` (7
ledger-soundness invariants), `money-safety.mjs` (anchored-then-rejected burn detector), `race-harness.mjs`
(adversarial multi-actor races; P4 JS==Python byte-identity alone exits 1) and `AUDIT.md` (the method).
`moves-check.mjs` checks a result's token moves against its input events and its state (CONVENTION section 41), for the
cairnx-core tests and the seal.
`conformance/README.md` describes the differential.

## Consensus gates

All gate heights live in `packages/cairnx/src/types.ts`, the one home (it also holds V11 to V15); gates are height-pure
and non-retroactive. The list below is a reading aid, in height order.

- V16 = 33,600: fee 1% -> 1.5% + maker rebate.
- V17 = 34,000: claim-to-fill.
- V19 = 36,700: nprofile.
- V20 = 38,400: late-fill fund-loss fix, claim window 15 -> 40 + 5 grace.
- V18 = 40,000: 2-tier name fee.
- V21 = 40,100: offer duration cap 168 epochs.
- V22 = 41,300: cap removed for offers >= V22.
- V24 = 46,400: 4-tier name fee 15/10/5/3 CSD.
- V25 = 46,440: sealed reservation (payment-free reveal, winner-only nfinalize).
- V26 = 46,480: sealed recapture.
- V27 = 46,520: young-name sale embargo 240 -> 8 blocks.
- V23 = 52,000: nset-clear to zero addr.
- V28 = 60,000: fclaim open-lane settlement atomicity (CONVENTION section 31).
- V29 = 88,000: M4 event de-dup + M5 concurrent-hold status filter (v2.9).
- v2.10, no height: the convention's minimum fee at every height (CONVENTION section 42, `docs/gates/v2.10.md`); the
  node's floors held below its fork height, so it voids no record there.

Whether a gate is crossed is a live fact: compare its height with the tip from https://cairn-substrate.com/api/rpc/tip
(the `gates` field of /trade/api/cairnx/health lists V24 to V29). History and rollout notes: `CONSENSUS_CHANGES.md`.

RESERVED_NAMES (csd, treasury, admin, official, root, www, support) is defined in `packages/cairnx/src/types.ts`,
enforced by `records.ts` `isName` and mirrored in `conformance/cairnx_ref.py`; `conformance/nprofile-crosslang.mjs`
compares the two lists.

## claimWindowOf

The rule (`AGENTS.md`): claimWindowOf is a depth hint, never a sole fund gate. Why, in detail:

- For an fclaim hold (claimTxid passed) it returns FCLAIM_WINDOW_MIN = 46, the minimum span an fclaimEpochFor-requested
  hold can carry, so the derived grant is normally no earlier than the true grant and depth is under-stated
  (fail-safe).
- An expiry-capped hold (E clamped to the offer's expiry) can carry a true span < 46. There the derived grant is
  earlier than the true grant and claimWindowOf-derived depth over-states burial by (46 - true span) blocks, early in
  the hold. Against the older 40-block inverse this adds at most 6 blocks of over-statement; spans < 40 were
  over-stated under that constant too.
- Consumers gate funds on verifyFillSpv's independently computed merkle burial (`verifyfill.ts` derives depth from the
  proven events and never imports claimWindowOf), as the site swapguard and wallet do.

## Consumers

The chain is the only source of truth; every layer above is a deterministic replay, and this repo is the consensus
mirror the app layer runs on. The Rust node is the upstream oracle and never depends on the SDK.

- npm consumers, exact pins in their `package.json`: cairnx (the trading service), the cairn web server, cairn-sdk,
  csd-indexer and clarvis (the second-source resolver, which runs cairnx-core and must ride every gate bump).
  `node scripts/check-consumer-pins.mjs` reports the cairnx-core pins of cairnx, cairn-sdk and clarvis when their
  checkouts sit beside this one. For those consumers it also fails a cairnx-api pin, in any dependency section, whose
  release tag names another cairnx-core than the one pinned under `dependencies`, or which has no release tag naming
  that version (see `docs/release.md`).
- Bundled consumers: the cairn website ships browser bundles built from a csd-sdk checkout at the commit its
  `PROVENANCE.json` names; cairn-wallet ships an SPV bundle built from the published packages its `package.json` pins,
  with each package's version and registry integrity in its `PROVENANCE.json`. Each repo's `check-vendor-fresh.mjs`
  rebuilds the bundle and compares bytes, and `check-vendor-fresh.mjs --write` in that repo refreshes the bundle's
  provenance after a deliberate rebuild. The shared golden vectors keep both aligned with this core.
- A re-pinned `package.json` is inert until that service restarts, so a coherent pin table is not a coherent fleet:
  confirm each replayer by live query before a gate height, never by reading a manifest.
