# Cross-implementation conformance (audit META-1)

CairnX/CSD's trust model is **"two honest resolvers, different code, converge byte-for-byte."** That
only holds if a *second, independent* implementation actually reproduces the byte-contract, until
this directory, only the JS implementation existed, so the contract was asserted, never co-signed.

- **`cairnx_ref.py`:** an INDEPENDENT Python reference for the determinism-critical primitives,
  written from the spec (not transliterated from the JS): canonical JSON (UTF-16-code-unit key sort,
  `MAX_DEPTH`, scalar emit), payload hash, the record-validation gate (`onlyKeys` per record type incl.
  the `name` record + well-formed/lone-surrogate rejection).
- **`crosscheck.mjs`:** feeds the shipping JS (`csd-codec` / `cairnx-core`) and
  the Python reference the SAME corpus of fork-prone shapes (astral keys, the U+FFFF↔U+10000 sort
  boundary, lone surrogates, decoy keys) and asserts byte-identity on every
  primitive. A JS-only fork, a UTF-16-vs-codepoint key sort or a dropped `onlyKeys` decoy guard,
  diverges HERE. In the full parse-gate job (`parseFull`) a record Python cannot
  canonicalize (a float, a lone surrogate) is one rejected record, logged to stderr, as an unparseable
  record is in `resolve()`; the rest of the batch still runs.

- **`cairnx_ref.py`** (resolve half), now ALSO a full INDEPENDENT `resolve()` ledger port:
  `parse_record` (every `onlyKeys` allow-set + shape rule) and `resolve()` (tokens / names with
  commit-reveal + lease / offers / bids / fills / fees) producing a byte-identical `canonical_state`.
- **`crosscheck-resolve.mjs`:** feeds the shipping JS resolver and the Python port the SAME
  language-neutral vectors (`packages/cairnx/test/vectors/cases.json`, `cases-rules.json` and
  `cases-convention.json`) and asserts
  `canonicalState(JS.resolve) === Python.resolve === JSON.stringify(expectedState)` for every case.
  `cases-rules.json` (`gen-rule-vectors.mjs`, its own file so the frozen `cases.json` keeps its bytes) pins, in
  twelve vectors, five rules nothing else decided: a fill or a seller cancel in the block of the record it attests applies after it
  (proposals before attests), a uri that is not its canonical JSON is invalid even with the canonical hash, a
  token offer cannot give and want one ticker, a partial offer's remainder below its min is bought by paying exactly
  the remainder, and of two reveals of a name with one commit height and one position the lower id holds it (the V25 reservation, the
  registration below V25 and the V26 recapture reservation, each in both mining orders). `cases-convention.json` (`gen-convention-vectors.mjs`, its own file for
  the same reason) pins, in sixteen vectors, the rules CONVENTION.md states since its 2026-11-19 correction (the
  pending reservation and its expiry at `finalizeBy`, the closing sweep, the zero-delivery partial fill, the commit
  height, the salt and hash forms, the bid link and `done`, the contest key, the zero token and CSD prices, the
  recapture premium, the same-block re-post after an `ocancel`, `feesPaid`, a whole fill's `paid` and `feeBps` 0
  below V11); an implementation of the earlier text fails each.
  Real-chain co-sign: `cairnx/scripts/conformance-crosslang.mjs` scans the live indexer and replays
  the ACTUAL on-chain event stream through both impls at every pinned height.
- **`minfee-crosslang.mjs`:** CONVENTION §42, the minimum fee: the 31 cases of `cases-minfee.json`
  (`gen-minfee-vectors.mjs`; each case gives H and expects a state or the reason no state is given) through both
  implementations, and the committed corpus with each event's fee (`replay-corpus-fees.json`) at every pinned height:
  the pinned state hashes, Python == JS, the same result as without fees, and 0 records void.
- **`replay-corpus-crosslang.mjs`:** the same co-sign offline, over the committed on-chain corpus
  (`packages/cairnx/test/vectors/replay-corpus.json`, fclaim and V29 included): JS == Python and
  sha256(JS) == `replay-hashes.json` at every pinned height.
- **`events-crosslang.mjs`:** the rule from a block to events (CONVENTION section 33): every case of
  `packages/cairnx/test/vectors/events.json` through the JS rule and `cairnx_ref.py`'s `event_of_tx`,
  `block_members`, `block_events`, `fee_of_tx` and `fee_from_sources` (which reads transactions from their bytes with
  `keyrecord_ref.py`'s `parse_tx`), byte-identical to the recorded result. `gen-events-vectors.mjs` writes the
  file after checking each case's hand-written facts; `events-run.mjs` is the case runner both share. It also runs
  the recorded blocks of `packages/cairnx/test/fixtures/events-blocks.json` through both and requires the events to
  be the pinned replay corpus sorted into the order of section 33.3 (height, then Proposes by position, then Attests
  by position), as canonicalJson bytes of the whole list. Cases sent as literal JSON text check that an integer in
  another spelling (`100000.0`, `1e5`) reads as the integer and a fraction or a boolean is refused, since
  `JSON.stringify` erases those spellings from the vector file.
- **`hashes-crosslang.mjs`:** the state hash and the events hash (CONVENTION section 34): every case of
  `packages/cairnx/test/vectors/hashes.json` and both hashes over the replay corpus at every pinned height, through
  the JS functions and `cairnx_ref.py`'s `events_hash_step`, `events_hash` and `state_hash`. `gen-hashes-vectors.mjs`
  writes the file after checking its facts (three values rebuilt byte by byte, the corpus state hashes equal to
  `replay-hashes.json`); `hashes-run.mjs` is the runner both share. It also hashes complete `resolve()` results
  (diagnostic fields included) at three corpus heights and for the empty state, and runs literal JSON cases as the
  events job does.
- **`keyrecord-crosslang.mjs`:** the key record of the node's post-quantum rule: csd-vectors' frozen key-record set
  (the commitment and the new address of keys A and B, their 84-byte records) and every fold case of
  `KEY_RECORD_FOLD_CASES`, through the JS (csd-crypto `keyCommitment` and `newAddress`, csd-light `keyRecordCommitment`,
  `keyRecordShapeCommitment` and `applyKeyRecords`) and `keyrecord_ref.py`, written from the node's rule: it reads each
  transaction from its bytes, derives its txid, its record and its locktime itself, counts a record only with K in its
  locktime, and carries its own RIPEMD-160. Section 3 where K is 700 (`KEY_RECORD_BINDING_TX_700`) is read by both. Keys that are not 0x and 64
  lower-case hex digits, transaction bytes with a byte too many or too few, and every case of
  `KEY_RECORD_REFUSED_FOLDS` (rules no node build can have, entries out of order, authors and state keys not written as
  the node writes an address, a start without the set of records already seen or with a binding outside it) must be
  refused by both. Each fold's state includes that set: a key record counts at its first appearance, so a txid seen
  before binds nothing, at any height. It first requires the vector file to be
  `gen-keyrecord-vectors.mjs --check`'s output: that generator writes the fold cases from expectations written by hand,
  filling in only the txids, bytes and positions the codec and the order give.
- **`derive-crosslang.mjs`:** the derivation of SLH-DSA keys from a BIP-39 seed, frozen on 2026-12-07: every case of
  csd-vectors' `KEY_DERIVATION_PHRASES` and Doorway's stage-2 value, the frozen function's refusals (kinds, the kind
  rule, address lengths and types, seed and secret lengths, both bounds of the index and the generation, a boolean and
  a fraction for the index) and 200 seeded random slots, through csd-slh `deriveSecret` and `signingSeed` and
  `derive_ref.py`, written from the derivation's specification. The reference also carries an SLH-DSA-SHA2-128s key
  generation written out from FIPS 205, independent of every library, and the library's public keys of the first
  phrase, Doorway's key and the key-record keys A and B must equal its. `gen-fips205-vectors.mjs` (with the Rust program
  `fips205-kat/`, offline from its committed `Cargo.lock`) writes csd-vectors `FIPS205_KAT` with the node's fips205
  crate; a maintainer tool, never in CI.
- **`pqblock-crosslang.mjs`:** the block rule of the post-quantum height that a reader checks: RFC 9162's tree over
  csd-vectors' reference entries and 60 seeded random entry lists, a block's signature root over 40 seeded random
  blocks, and the coinbase rule of H (a coinbase of version 1, a signature area of 41 to 256 bytes, the height, the
  version byte, the root) over 65 honest and broken coinbases, through csd-codec `sigTreeRootOfEntries` and
  `sigTreeRoot`, csd-light `bindBlockTxs` and `pqblock_ref.py`, written from the node's rule, which reads each
  transaction from its bytes.
- **`gen-codes-vectors.mjs`** (JavaScript only, not a cross-language job): writes
  `packages/cairnx/test/vectors/codes.json`, the reason codes of CONVENTION section 40, from expectations written by
  hand per event and per record, after checking each against the built dist; it writes nothing when one fails.
  `cairnx_ref.py` writes no codes, so the file is checked by `test/codes.test.ts` and `test/records-explain.test.ts`.
- **`growth-streams.mjs`** (JavaScript only, not a cross-language job): synthetic streams that load the replay's
  expiry and per-address work (16,000 registrations; 20,000 open bids, offers with holds, live reservations and live
  recaptures; bulk cancels and displacements over 20,000 offers; the V21 crossing; edge cases), each with the
  expectations it was built to meet, read from the reason codes. `scripts/seal-differential.mjs` step 4(f) runs them
  at full size against the baseline; `packages/cairnx/test/growth.test.ts` at 500 and 1,000 against pinned states.
- **`fuzz-resolve.mjs`:** generated sequences through the JS resolver and `cairnx_ref.py`, canonical states compared;
  `--emit` writes them for the seal. With `--expiry` the sequences are built so that offers, bids, reservations and
  recapture reservations end between events and later events read what they released, with a floor per kind of expiry
  (an offer, a bid, a reservation, a recapture reservation, an expiry under the V21 cap). With `--malformed` those
  kinds and the tip carry values no chain produces: numbers that are not safe integers (NaN, the infinities, negative,
  fractional, 2^53 and above), numeric and other strings, null, undefined, booleans, arrays, objects and BigInts, on
  both sides of V21 and of an epoch edge, with reservations from commits at string heights; a floor per kind, per
  type, for the tip, for an offer with a NaN height open past V21 though its raw expiry fell due below it and for a
  string deadline. The reference gets the sequences whose numbers are all integers: its arithmetic on NaN and the
  infinities is Python's (a NaN in its sort key, `min(E, NaN) = E`, `inf // 30 = NaN`) and it writes no state that
  holds a float, so the comparison with cairnx-core 0.2.8 over all of them is the seal's step (d3). Every run also
  resolves each sequence with an event that writes nothing at many heights and requires the same result, from JS
  (whole result) and from the reference (canonical state): CONVENTION section 5's property, checked by the reference
  on its own output (in `--malformed`, only where every height and the tip are safe integers).
- **`sweep-streams.mjs`** (JavaScript only, not a cross-language job): twelve streams that put expiries at a height
  with no event or at one height together and read them with a later event, each with the codes it was built to show
  (X and X2 hold an offer with a NaN height across V21, Y and Y2 reservations from commits at string heights); also
  the dense walk's tips and prefixes, the events that write nothing, the JSON form for NaN, the infinities and
  BigInts, and what a malformed sequence carried and reached, shared by the seal, the fuzz and
  `packages/cairnx/test/sweep.test.ts`.
- **`moves-check.mjs`** (JavaScript only, not a cross-language job): the token moves of a `resolve()` result
  (CONVENTION section 41) against its input events and the state it returned: the identity (for every ticker and
  address, received less sent equals available plus locked), the mint totals, each transfer's move equal to its own
  record (ticker, proposer, `to`, amount), each mint's move with its record's ticker and the proposer as `to`, each
  fill's moves from its fill record, no moves on a refused entry. A mint's amount is bound only by the mint total and
  the identity, since the cap has one home, the resolver; a mint credits its own author, so amounts moved between two
  mints of one author and ticker change no balance and no third party's credit. `packages/cairnx/test/moves.test.ts`
  runs it over the replay corpus and the case files, and `scripts/seal-differential.mjs` step 4(h) over every input
  of its differential. `gen-moves-vectors.mjs` writes
  `packages/cairnx/test/vectors/moves.json` from expectations written by hand, after checking each against the built
  dist and `moves-check.mjs`. `cairnx_ref.py` writes no moves.

Block scripts (read a node, never in CI; `test/ci-workflow.test.ts` pins that no CI step or package script runs
them, `test/live-opt-in.test.ts` that each refuses by name with no node named and fails by name when the node does
not answer). Each reads complete blocks through `chain-read.mjs`: headers checked by csd-light from a seed (the LWMA
window below the first height, read from the same node), each body bound to its header's merkle root, authors bound by
csd-crypto `authorOf`, at most 8 requests in flight. Compare the end hash each prints with a node you trust.

- **`capture-events-fixture.mjs`:** `--rpc <node> --to <height> [--from 29860] [--out FILE]` writes the block
  fixture: every transaction with an app payload (any domain) of every block in the range, in the `events.json` tx
  form with its author, one block per line in canonicalJson form, blocks without one left out. The bytes depend on
  the chain alone, so two captures of one range are identical. Prints blocks read and kept, transactions kept, bytes
  and sha256. Recapture with `--to 117000` (the corpus height) and re-pin the sha256 in `packages/cairnx/test/events.test.ts`
  in the same commit; a corpus extension moves both, and the pin package too: `packages/pin/test/pin.test.ts` pins
  the same sha256 and the fixture's end, and the first delta in `packages/pin/fixtures/` starts at the height above it.
- **`events-live-differential.mjs`:** `CSD_RPC=<node> CSD_INDEXER=<indexer> ... [--to <height>]` (default the tip
  less 48): the cairnx:v1 events from 29,860 derived from blocks through the rule and from csd-indexer's chain-order
  feeds (`/proposals` and `/attestations`, `domain=cairnx:v1`, walked at the snapshot block `--to`, which must be the
  node's block), required equal event by event and as one list. The feed rows carry no outputs, so the feed side's
  `paidTo` is read from the node's `/tx/<txid>` with the txid recomputed. Prints both sides' counts and the first
  difference; exits 1 on any.
- **`scan-repeated-txids.mjs`:** `--rpc <node> [--from 29860] [--to <height>]`: every transaction id (recomputed
  from its body) that occurs at more than one height or position, split by coinbase and app payload, with the end
  block's hash; exits 1 when any repeats. The fact cited for cairnx-core 0.2.5 in `CONSENSUS_CHANGES.md`.
- **`record-author-chain.mjs`:** `--rpc <node> [--from 1] [--to <height>]`: every transaction past the coinbase,
  csd-crypto `recordAuthor` with the fork height unnamed and at 0 against `authorOf`, from the source transaction
  with its txid recomputed; prints the counts, split by app payload, and exits 1 on any difference. The whole-chain
  form of `packages/replica/test/record-author.test.ts`, which compares the recorded captures offline.

- **`pq-testnet-run.mjs`:** `--rpc <node> --phrase-file <file> --priv-file <file> [--coin <txid:vout>]`: the signer on
  a test network of upstream's post-quantum candidate (its `scripts/height.sh` with `KEEP=1` and a K below H). It sends
  transactions: before H the test address's key record in the old form, counted from K; from H a payment from it in
  the new form; an old-form spend of it, which the node must refuse for its key record; the first new-form spend of the
  phrase's new address; a spend of two of the address's coins (one new-form signature and the byte 2); and a change of
  key signed by the current key. Each step is read back from `/key`, `/tx` and the block, whose body is bound to its
  header (from H through the coinbase's signature root). Without `--coin` it waits for the address's one available
  coin. It refuses an `--rpc` off loopback or on the live units' or the mining node's port, a tip or H at or above
  10,000, a K not below H, and, right before each send, H or K moved or the step's height condition gone, by `/rules`
  or by the tip read after it. Its own reads and csd-client's requests refuse a redirect, so no answer moves a request
  past that loopback and port check. A failure after the first record says the address is bound. `test/pq-testnet-run.test.ts` runs it against a stand-in node,
  offline, with a node that answers wrongly for each read-back.

Run: `pnpm test:crosslang` (primitives + resolve); in `cairnx`, `npm run test:integration` (real chain).

**Status:** META-1 is co-signed across the determinism-critical primitives AND the complete `resolve()`
ledger, byte-identical `canonicalState` across two independent languages on the pinned vectors AND the
real on-chain event stream (sha256 == the pinned `replay-hashes` at every activation height). Coverage now
includes **v1.9/nprofile** (`nprofile-crosslang.mjs`, parse + resolve + dormancy + cross-impl constant
PARITY) and the **raw regex-vs-regex differential** (`crosscheck-regex.mjs`, 2301 control-char cases over
7 fields) + the full parse gate (the trailing-control-char fork class, audit C1). A drift on any of these
fails CI.

**Money-safety audit tooling (report-only, on-demand):** beyond fork detection, `money-safety.mjs`
and `race-harness.mjs` hunt the honest-user-burn class (a fee anchored then rejected). CI's conformance
job runs them through `audit:all` with report-only findings (they print and exit 0); run them on demand with `pnpm run audit:money-safety` / `audit:race` /
`audit:all`. See `AUDIT.md` for the tools, the fan-out method, and the observability-gap review.

**Fork the port caught (2026-06-15):** `canonicalState` = JS `JSON.stringify(sortKeys(...))`, and
ECMAScript object enumeration emits **integer-index keys (`"0".."4294967294"`) ascending-numeric
FIRST, then string keys in code-unit order:** overriding the code-unit sort. So a NUMERIC name
(`"1"`,`"2"`,`"10"`) sorts ahead of a string name (`"0xinverse"`) in the canonical bytes. A naive
third-party resolver that sorts every key purely by code-unit FORKS here. The pinned hashes encode the
JS ordering; the Python port replicates it (`_js_stringify` / `_is_array_index`), and vector
`determinism-numeric-name-integer-key-order` locks it into the portable fixtures. (Records are
unaffected, record keys are never integer-like.) This is precisely the latent fork a second
implementation exists to surface.
