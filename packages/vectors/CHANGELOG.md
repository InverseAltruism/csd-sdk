# Changelog

## 0.1.19 (unreleased)

- New `KEY_DERIVATION_*`: the SLH-DSA key derivation's vectors, frozen on 2026-12-07 (`KEY_DERIVATION_PHRASES`, 30
  cases over three phrases; `KEY_DERIVATION_DOORWAY`; `KEY_DERIVATION_PASSPHRASES`; `KEY_DERIVATION_BINDING`, one whole
  binding with a derived key). New `SIG_TREE_RFC9162` and `PQ_BLOCK_PARAMS`: the signature tree's reference values and
  the coinbase constants of the post-quantum height. New `FIPS205_KAT`: the public key and deterministic `csd/tx/v1`
  signature (sha256 and first 16 bytes) of each of the 30 derived seeds, made by fips205 0.5.0, the node's crate, by
  `conformance/gen-fips205-vectors.mjs`.
- `KEY_RECORD_FOLD_CASES` (27) and `KEY_RECORD_REFUSED_FOLDS` (20): a key record counts at its first appearance. Each
  state has `seen`, the sorted txids of the key records folded. New cases: a record first seen below K appearing again
  at K, and again from H; from H an old record appearing again after a newer one, and a record appearing again with no
  newer one; between K and H a record appearing again; a repeat beside a fresh record in one block; H unnamed; a fold
  carried on from a state that has seen the record. New refusals: a start without the seen set (two), a binding whose
  record the set lacks, and seen entries that are not txids (two). Refused starts are typed `KeyRecordFoldStart`.

## 0.1.18 (unreleased)

- New `KEY_RECORD_*`: the key-record set frozen with the node's maintainer on 2026-12-04, sections 1 to 5, value for
  value. New `KEY_RECORD_FOLD_CASES` (19) and `KEY_RECORD_REFUSED_FOLDS` (15), written by hand in
  `conformance/gen-keyrecord-vectors.mjs`. New `GOLDEN_PROPOSE_SOURCE_TX` and `GOLDEN_ATTEST_SOURCE_TX` (type
  `SourceVector`), the transactions the two mined records spend.

## 0.1.17

- New `SIG_VECTORS` (`SIG_COMPACT_DER_SHAPED_A1`, `SIG_COMPACT_DER_SHAPED_A2`, `SIG_DER64_B`, type `SigVector`): the
  signature encodings the node's `verify_sig` accepts. Each is a cairnx:v1 Propose whose input 0 is signed by
  `sig64` and `pub33`, with its `expectedSighash`, the spent coin's `owner` (hash160 of `pub33`) and `nodeAccepts`,
  the verdict of the node's crate (secp256k1 0.29.1) on it. A1 and A2 are compact low-S signatures whose bytes are
  also DER-shaped (accepted); B is a valid 64-byte DER signature (refused). csd-crypto's test checks `verifyDigest`,
  `recoverSigner` and `authorOf` against them.
- The package description names the signature vectors as a third source and no longer carries an em dash.
