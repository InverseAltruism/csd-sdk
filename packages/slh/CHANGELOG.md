# Changelog

## 0.1.3 (unreleased)

- Pins `@inversealtruism/csd-codec` 0.1.24, which names H 168,000 and K 165,000, and `@inversealtruism/csd-crypto`
  0.1.27. `verifyTx` takes H and K from its `ctx` alone, so nothing it decides changes. No csd-slh source change; the
  README states H and K as named.

## 0.1.2 (unreleased)

- `VerifyTxContext` gains `keyRecordsFrom`, K, the height key records count from: null while unnamed, and named, at
  most H and at most 2^32 - 1 whenever `pqHeight` is named (a malformed pair throws). From H a record in `csd.key`
  whose transaction's locktime is not K is refused with `key-topic-not-key-record`. A caller that builds the context
  without it does not compile.
- Pins `@inversealtruism/csd-codec` 0.1.23 and `@inversealtruism/csd-crypto` 0.1.26.

## 0.1.1 (unreleased)

- `slhTxSigner`'s signer names its areas' lengths as `areaBytes`, `[SCRIPTSIG_NEW_BYTES, SCRIPTSIG_SAME_BYTES]` (7,889
  and 1), which csd-tx 0.1.28's `buildSendVerified` reads to compute a fee from the transaction's shape, so that it
  signs once.
- `verifyTx` reads the rules' fee floor from H from csd-codec's `rulesFeeFloor`; no verdict changes.
- Pins `@inversealtruism/csd-codec` 0.1.22 and `@inversealtruism/csd-crypto` 0.1.25.

## 0.1.0

- First version: SLH-DSA-SHA2-128s, the signature of the chain's post-quantum rule. `slhKeygen` (48 bytes to the key
  pair), `signTxDigest` (pure FIPS 205 over the sighash under `csd/tx/v1`, hedged: fresh randomness in every
  signature) and `verifyTxDigest` (the node's verify rule), and the signature areas: `newSigArea`, `sameSigArea` and
  `parseSigArea`. ESM only, over `@noble/post-quantum` and its noble 2.x line.
- The key derivation, frozen on 2026-12-07: `deriveSecret` (stage 1, HKDF-SHA512 under `csd.secret/v1` from the
  64-byte BIP-39 seed, kind 1 for a new address's own key, kind 2 for every key an existing address gets),
  `signingSeed` (stage 2, upstream Doorway's HKDF-SHA256) and `deriveKey`, with `KIND_NEW_ADDRESS` and `KIND_ADDRESS`.
- Tested against fips205 0.5.0's known answers (csd-vectors `FIPS205_KAT`) and, opt-in (`test:upstream`), the node's
  own post-quantum fixture files read from a local checkout.
- `signSignInDigest` and `verifySignInDigest`: sign-in signatures over csd-siwc's digest under their own context,
  `csd/siwc/v1` (csd-codec `SLH_SIGNIN_CONTEXT`), the verifier csd-siwc's `verifySiwcWithKeyRecord` takes.
- `verifyTx(tx, ctx)` and `TX_REFUSALS`: the node's transaction rules as a pure verifier (mempool admission's
  structure, coins, fee floors, signature forms by address and payload rules, before and from H, in the node's order),
  `{ ok: true, fee }` or `{ ok: false, code }` with one code per refusal the node makes. csd-slh now depends on
  csd-crypto for the old form's check and the addresses.
- Every signature `signTxDigest` and `signSignInDigest` make is verified under the same context by the public key
  that ends the secret key before it is returned; one that does not verify throws and is not returned.
  `verifyTxDigest` and `verifySignInDigest` give false for any throw of the library's verifier and for any argument
  that is not a Uint8Array of the right length. Every function that takes bytes takes a Uint8Array made in another
  realm and refuses every other typed array or DataView whatever its own properties say (csd-codec's `isBytes` and
  `isBytesOf`, which `isNewSigArea` uses too). `parseSigArea` gives null, never a throw, for anything that is not an
  area.
- NIST's ACVP known answers for SLH-DSA-SHA2-128s (keyGen, sigGen and sigVer of the pure interface, and signatures of
  the other two modes refused), through the one pure signer and verifier every signing function calls.
- `slhTxSigner(key, addr)`: the transaction signer csd-tx 0.1.27's builders and `signTx` take as `signer`. The new form
  on the first input of the address and the single byte 2 on every later one, hedged under `csd/tx/v1`, each signature
  verified under the key before it is returned; the address is an input, never derived from the key. Pinned by
  section 4 of the key-record set and, opt-in, by the kit's transaction from the node's fixtures, made again byte for
  byte.
