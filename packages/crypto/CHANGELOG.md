# Changelog

## 0.1.27 (unreleased)

- Pins `@inversealtruism/csd-codec` 0.1.24, which names H 168,000 and K 165,000. No csd-crypto source change.

## 0.1.26 (unreleased)

- Pins `@inversealtruism/csd-codec` 0.1.23. No csd-crypto source change.

## 0.1.25 (unreleased)

- Pins `@inversealtruism/csd-codec` 0.1.22. No csd-crypto source change.

## 0.1.24

- The address parser's `str::trim` twin is csd-codec's `rustTrim`, which csd-slh's `verifyTx` also reads; unchanged.
- `recordAuthor` refuses an H of 0 (null, as for any H that is not a height above 0, csd-codec `isPqHeight`).
- `recordAuthor` checks an old-form input 0 at every height: from the fork height the coin's owner alone is the
  author only when input 0 has the new form's shape (csd-codec `isNewSigArea`); before, any area gave the owner from H.
- `recordAuthor`'s documentation names the check that binds a signature area to its block from H: csd-light's
  `bindBlockTxs`, given H. No behaviour change.
- Pins `@inversealtruism/csd-codec` 0.1.21.

## 0.1.23

- New `recordAuthor(tx, sourceTx, { height, pqHeight })`: a mined record's author, the owner of the coin input 0
  spends. It recomputes the source's txid against input 0's prevTxid (written as the codec writes a txid) and returns
  null, never a throw, for anything it cannot bind. Below `pqHeight`, or while it is null, it applies `authorOf`'s rule
  (the owner's 99-byte signature over the sighash), with two differences on bodies no node serves: a later input whose
  scriptSig is not hex, or an input 0 prevTxid in another spelling, gives no author. From `pqHeight` the coin alone
  decides. `authorOf` is unchanged and deprecated.
- New `keyCommitment(pub32)` and `newAddress(pub32)`: the key record's commitment and the address of an
  SLH-DSA-SHA2-128s public key, given as 0x and 64 lower-case hex digits.
- The test pins the noble 1.x table (`test/vectors/noble1-table.json`: `signDigest` and `pubFromPriv` for 8 keys and
  6 digests, 27 low-S normalisation cases). Pins `@inversealtruism/csd-codec` 0.1.20.

## 0.1.22

- Pins `@inversealtruism/csd-codec` 0.1.19 (`verifyMerkleProof` proves the position). No csd-crypto source change;
  signing and verification are unchanged.

## 0.1.21

- `verifyDigest` reads the 64 signature bytes as compact r || s only, the node's rule (`verify_sig` in the node's
  `src/crypto/mod.rs`, `Signature::from_compact`). It called noble's `verify` without a format, which tries DER first.
  So a node-valid compact low-S signature whose bytes are also DER-shaped was refused, and `recoverSigner` and
  `authorOf` returned null for a mined tx; and a 64-byte valid DER signature, which the node refuses, was accepted.
  Signatures from `signDigest` (RFC 6979, low S) verify as before. The test vectors are csd-vectors 0.1.17's
  `SIG_VECTORS`.
- The package description no longer carries an em dash.
