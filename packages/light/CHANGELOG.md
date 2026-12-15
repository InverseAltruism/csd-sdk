# Changelog

Releases before 0.1.27 are recorded in the repo's `CONSENSUS_CHANGES.md`.

## 0.1.35 (unreleased)

- Pins `@inversealtruism/csd-codec` 0.1.24, which names H 168,000 and K 165,000, and `@inversealtruism/csd-client`
  0.1.28. `LightClient`, `bindBlockTxs` and `bindBlockBody` given no `pqHeight` apply the rules from H at 168,000. No
  csd-light code change; the README and the doc comment of `pqHeight` state H as named.

## 0.1.34 (unreleased)

- Pins `@inversealtruism/csd-client` 0.1.27. No other change.

## 0.1.33 (unreleased)

- `applyKeyRecords` counts a key record only when its transaction's locktime is `rules.keyRecordsFrom` (K), through
  csd-codec's `keyRecordCommitment(tx, K)`; a record in the key topic with any other locktime binds nobody at any
  height. `seen` takes every transaction whose payload has a key record's shape, whatever its locktime. A state is
  carried on under the rules it was folded under; one folded while K or H was null carries on under a named height
  only if its last position is below that height, else fold again from `emptyKeyRecordState()`. Rules with a K past 2^32 - 1 are refused.
- Re-exports `keyRecordCommitment`, now with K as its second argument, and `keyRecordShapeCommitment`.
- Pins `@inversealtruism/csd-codec` 0.1.23 and `@inversealtruism/csd-client` 0.1.26.

## 0.1.32 (unreleased)

- Pins `@inversealtruism/csd-client` 0.1.25. No csd-light source change.

## 0.1.31 (unreleased)

- Pins `@inversealtruism/csd-codec` 0.1.22 and `@inversealtruism/csd-client` 0.1.24. No csd-light source change.

## 0.1.30

- `keyRecordCommitment` lives in csd-codec, which csd-slh's `verifyTx` also reads; csd-light re-exports it, unchanged.
- The rules of the fork height H, given as `LightClient`'s option `pqHeight` (csd-codec `PQ_HEIGHT` when omitted,
  null until a release names it; explicit null keeps today's rules; a value that is not a height above 0 throws). From H a header's version must be 2 (live sync,
  `tryReorg`, seeds and restores); a fresh header may be at most 600 s ahead of the clock or exactly its parent's time
  plus 60 s; stored headers (`fromSnapshot`, and `fromRecords` with the new `at.stored: true`) keep the 7,200-s bound
  with that exception.
- `bindBlockTxs` and `bindBlockBody` take H as a third argument (`PQ_HEIGHT` by default; `bindBlockBody` checks it
  before reading the body); from H a header of another version than 2 is malformed, as is a verified height that is
  not a height; from H a block binds only if its
  coinbase carries the height, the version byte and the signature root of the block's other transactions, so the
  verified header fixes every signature area. `verifyTxInclusion` passes the client's H.
- A key record counts at its first appearance in the chain, as the node counts it: `applyKeyRecords` skips an entry
  whose txid it has met before, at any height, so a record first seen below K binds nothing when its transaction
  appears again from K, and from H an older record appearing again after a newer one moves nothing. `KeyRecordState`
  gains `seen`, the txid of every key record folded (below K, while K is null and those that bound nothing included);
  `emptyKeyRecordState()` starts it empty. The fold refuses a state without the set (0.1.29's shape, or one made by
  hand), a seen entry that is not a txid as the node writes it, and a binding whose record is not in the set. A
  `KeyRecordEntry` may carry `txid`, used in place of one computed from `tx`: a reader that keeps a record's payload
  and not its bytes must give it, and a key record with no inputs (a payload alone) and no txid is refused. When a
  block is undone, a caller goes on from the state saved before it, `seen` included. `applyKeyRecords` takes an
  optional `onBind(entry, binding)`, called for each entry that sets its author's binding, so a reader that shows which
  records bound folds a run in one call: each call copies the state, so one entry per call costs the square of the
  run's length.
- Pins `@inversealtruism/csd-codec` 0.1.21 and `@inversealtruism/csd-client` 0.1.23.

## 0.1.29

- New `keyRecordCommitment(tx)` and `applyKeyRecords(state, entries, rules)` with `emptyKeyRecordState()`: the reader's
  fold of the node's key records (`src/state/keys.rs`). With K null no record counts; with K named and H null the
  first record of an address from K binds it for good; with both named below K nothing, before H the first record
  wins, from H a record replaces. It refuses K at 0, K above H, a named H without K, entries that do not come strictly
  after the one before or after the state's last position, and authors or state keys that are not canonical
  addresses. Dormant: no height is named.
- Pins `@inversealtruism/csd-codec` 0.1.20 and `@inversealtruism/csd-client` 0.1.22.

## 0.1.28

- Docs: the README says what the client checks for every header and what it does not establish alone, that the
  chain it holds is the heaviest one that exists: the LWMA rule lowers the difficulty of a branch timed at its longest
  counted solvetime, so a sole header source can serve a valid branch with less work. The source comments that said a
  server "cannot feed a low-difficulty fork" say this instead. The README and the package description no longer name a
  "verified-RPC facade", which the package does not export. No code changes.
- `engines.node` is `>=22`, as csd-client's. A block body is read with csd-client's `parseJsonExact`, which keeps an
  integer above 2^53 - 1 exact only where `JSON.parse` hands its reviver the source text (Node 22 and later here; 18
  and 20 lack it). On an older Node a block holding such a value (a Propose's `expires_epoch`, which the node does
  not bound, or an output value) fails closed: `bindBlockBody` refuses it as `malformed`, and `verifyTxInclusion`
  refuses every transaction in it. npm and pnpm warn and install unless the consumer sets a strict engines option;
  a manager that enforces `engines` refuses the install on an older Node.
- Docs: the README and the JSDoc of `checkpoints`, `seedTrusted` and `tryReorg` say what a checkpoint holds against a
  reorg. A seed's top (`syncFromCheckpoint`, `seedTrusted`) is checked once when it is seeded and is pinned only when
  `checkpoints` also lists it; without that entry `tryReorg` replaces it with a heavier branch forking below it. A
  branch through a checkpoint is refused; a branch ending below one never meets it and is adopted on work alone, so a
  reorg below a checkpoint needs more work than the whole chain it replaces. `test/light-offline.test.ts`
  ("checkpoints and tryReorg") pins the three cases. No code changes.
- Pins `@inversealtruism/csd-codec` 0.1.19 and `@inversealtruism/csd-client` 0.1.21 (a non-2xx error carries its
  status and, when it arrives within 1 second, its body).

## 0.1.27

- `bindBlockTxs`, and with it `bindBlockBody` and `LightClient.verifyTxInclusion`, refuses as `body-mismatch` a
  served transaction that is not as the node writes it: a `txid` field that is absent or is not exactly the id its
  body hashes to (`0x` and lower-case hex), an input's `prev_txid` or `script_sig`, an output's `script_pubkey`, a
  Propose's `payload_hash` or an Attest's `proposal_id` that is not `0x` and lower-case hex, or an app type other than
  exactly `None`, `Propose` or `Attest`. The reason names the transaction's position and the field. No hash commits
  the `txid` field, the codec reads a hex field without `0x` or in upper case to the same bytes, and `rpcTxToTx`
  rebuilds any other app type as an Attest, so such a body still matched the verified merkle root, and
  `verifyTxInclusion` returned the served JSON, so a body that kept a transaction's bytes and replaced its `txid`
  field was proven with the replaced id in `result.tx.txid`. A bound transaction's `json.txid` now equals its
  `txid`. Keys outside `RpcTxJson` are still passed through as served and are committed by nothing.
- The node's own bodies are unaffected: it writes every transaction's `txid` and every one of these fields as `0x`
  and lower-case hex, and all 486 recorded node blocks in this repo (576 transactions, each with its `txid`) bind
  byte-identically before and after. Txids, sighashes, `rpcTxToTx`, the codec
  and the transaction builders are unchanged.
- For consumers that read `payloadHash` or `proposalId` (or `appPayloadHash`, an address, or the returned `txid`) of a
  bound transaction as text and compare it with a `0x` lower-case value: under 0.1.26 a block source could serve that field in another
  spelling, the bind passed, and the comparison silently dropped the record (a name transfer, an offer cancel, a
  competing claim). From 0.1.27 such a read fails the bind instead, on the path a consumer already takes for a body
  that does not match its header. A bundled copy (the site's and the wallet's vendored builds) gets this only when it
  is rebuilt from 0.1.27.
