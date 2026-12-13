# @inversealtruism/csd-light

Light client: headers-first sync with client-side PoW, LWMA and chainwork verification, merkle-inclusion proofs, reorg
and checkpoint start; its inclusion and balance reads carry a `trustLevel`.

Part of the [Compute Substrate SDK](https://github.com/InverseAltruism/csd-sdk) (L0). Zero `Buffer`, runs in Node, browsers, and MV3 service workers. Deps: `@noble/*` only.

```
npm i @inversealtruism/csd-light
```

## What the client checks

For every header it is given, `LightClient` checks that it links to its parent; that its time follows the node's rules
(at least 60 seconds after its parent, above the median of the 11 times before it, at most 2 hours ahead of this
clock); that its `bits` are those the LWMA rule demands from the 45 headers before it; and that its hash meets those
bits within the proof-of-work limit. Of the branches it is given it follows the one with the most chainwork
(`tryReorg` replaces the chain it holds with a heavier branch).

From the fork height H, given as the option `pqHeight` (csd-codec's `PQ_HEIGHT` when omitted, 168,000 as the node's
release names it; null keeps those rules at every height), a
header's version must be 2, and a fresh header may be at most 10 minutes ahead of the clock or stamped exactly its
parent's time plus 60 seconds, whichever is later, as the node applies it. Headers restored from storage, which were
checked when they were fresh (`fromSnapshot`, and `fromRecords` with `stored: true`), keep the 2-hour bound at every
height, with the same exception from H, so a device clock set back more than ten minutes does not fail a restore. A
trusted seed is checked for its version as well.

It does not establish alone that the chain it holds is the heaviest one that exists. The LWMA rule lowers the
difficulty of a branch whose headers are timed at the longest solvetime it counts (12 x 120 seconds), so a server that
answers every header request can serve a branch that passes every check above and carries less work. From the
difficulty of block 143,000 such a branch reaches the proof-of-work limit after 80 blocks, 32 hours of header time, so
it forks from a block about 30 hours old (a time may run 2 hours ahead of the clock); getting there costs about 4.6
blocks of the real chain's work, and from there a block costs about one 58-millionth of a real one.
`verifyTxInclusion` then answers `verified-inclusion` for a transaction in that branch when the same server serves its
block. What exists around it:

- `checkpoints` pin block hashes at heights: a header at a pinned height must match, so a branch through one is
  refused; `@inversealtruism/csd-anchors` publishes such a table (an entry is a checkpoint, not a proof of work). The
  top of a seed (`syncFromCheckpoint`, `seedTrusted`) is checked once when it is seeded and is pinned only when its
  height and hash are also in `checkpoints`; without that entry `tryReorg` replaces it with a heavier branch forking
  below it. A branch that forks below a pinned height and ends below it never meets the pin, so `tryReorg` adopts it
  only when it carries more work than the whole chain it replaces, the blocks above the pin included (the node's own
  rule, with no checkpoint);
- a second header source that the first does not control, its headers offered through `tryReorg`, which follows the
  heavier branch;
- cairnx-replica compares the chain it holds with independent witnesses and marks its state `NOT_WITNESSED` until one
  confirms it.

Node 22 or later (`engines`): see csd-client's README for the exact 64-bit parsing a block body needs; on an older
Node a block holding an integer above 2^53 - 1 fails to bind (`malformed`).

## Block bodies

`bindBlockBody` and `bindBlockTxs` bind a served block body to a header you verified: every txid is re-derived from
its body, a repeated txid is refused, the set must hash to the header's merkle root, and every transaction must be
served as the node writes it (its `txid` field the id its body hashes to; each hash, address and script `0x` and
lower-case hex; the app type `None`, `Propose` or `Attest`), else the result is `body-mismatch`. `verifyTxInclusion`
runs through the same bind.

The txids leave every signature area out, so without more a served signature is committed by nothing. Given H (the
third argument, `pqHeight`, csd-codec's `PQ_HEIGHT` when omitted; `verifyTxInclusion` passes the client's), a block at
or above H binds only if its header is version 2 (else `malformed`) and its coinbase
keeps the rule of H: version 1, a signature area of 41 to 256 bytes that starts with the block's height (8 bytes,
little-endian) and the version byte 1 and then carries the signature root (csd-codec `sigTreeRoot`, RFC 9162's tree
over the whole-transaction hash of every transaction after the coinbase). The merkle root commits the coinbase, so
through that root the verified header fixes every signature of the block; any other body is `body-mismatch`.

## Key records

`keyRecordCommitment(tx, keyRecordsFrom)` is the commitment a transaction names when it is exactly a key record of the
node's post-quantum rule where key records count from `keyRecordsFrom` (K): its locktime is K, and its payload is a
Propose in `csd.key` whose text is exactly `slh-dsa-sha2-128s` and whose expiry fits 32 bits; else null, and null for
every transaction while K is null. It throws on a K no node names (0, or past 2^32 - 1, which no locktime holds).
`keyRecordShapeCommitment(app)` reads the payload alone; it says nothing about whether its transaction binds anybody.
Both are csd-codec's, re-exported. `applyKeyRecords(state, entries, rules)` folds mined transactions, each at its position (height and place in the
block) and with its author (csd-crypto `recordAuthor`), into the commitment each address is bound to, counting only key
records with `keyRecordsFrom` in their locktime: from the height `keyRecordsFrom` the first record of an address binds it, from the fork height `pqHeight` a record replaces the one
before, and while `pqHeight` is null the first record from `keyRecordsFrom` binds for good, as the node gathers them.
While `keyRecordsFrom` is null no record counts. A key record counts at its first appearance in the chain: an entry
whose txid the fold has met before, at any height, binds nothing. The state (`emptyKeyRecordState()` to begin)
carries the bindings, `seen` (the txid of every transaction folded whose payload has a key record's shape, whatever its
locktime, below `keyRecordsFrom` and those that bound nothing included) and the position of the last transaction folded, so a fold can go on block by block; a caller that saves
the state saves `seen` with it. The answer is the node's only when the fold starts from `emptyKeyRecordState()` and
is fed every key record of the addresses it folds from the first block on: a fold started at `keyRecordsFrom` or from
a page in the middle of the chain cannot tell a first appearance from a later one. When a block is undone, the fold
goes on from the state saved before that block, `seen` included. A state is carried on under the rules it was folded
under; one folded while K or H was null carries on under a named height only if its last position is below that
height, else fold again from `emptyKeyRecordState()`. An entry may carry its `txid`; a reader that keeps a record's
payload and not its bytes must give it, since two records with the same payload are two transactions, and must give
the transaction's locktime as mined in `tx.locktime`; a key record with no inputs and no txid is refused. An optional fourth argument, `onBind(entry, binding)`, is called
for each entry that sets its author's binding, so a reader that shows which records bound folds a run in one call;
each call copies the state, so a run folded one entry per call costs the square of its length. It is the reader's account, not the node's, and it refuses rules
a node build cannot have (K at 0 or past 2^32 - 1, K
above H, or H named without K), entries that do not come strictly after the one before (or after the state's last
position), an author or state key that is not an address as the node writes it, a txid that is not one as the node
writes it, and a state without the seen set or with a binding whose record is not in it.

See the [repo README](https://github.com/InverseAltruism/csd-sdk#readme) and [examples/quickstart.mjs](https://github.com/InverseAltruism/csd-sdk/blob/master/examples/quickstart.mjs) for usage. MIT.
