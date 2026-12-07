# Changelog

## 0.1.1 (unreleased)

- `slhTxSigner(key, addr)`: the transaction signer csd-tx 0.1.28's builders and `signTx` take as `signer`. The new form
  on the first input of the address and the single byte 2 on every later one, hedged under `csd/tx/v1`, each signature
  verified under the key before it is returned; the address is an input, never derived from the key. Pinned by
  section 4 of the key-record set and, opt-in, by the kit's transaction from the node's fixtures, made again byte for
  byte.

## 0.1.0

- First version, unreleased; no longer marked private, published once the reads and checks its README names pass. `slhKeygen` (48 bytes to the SLH-DSA-SHA2-128s key pair), `signTxDigest` (pure FIPS 205
  under `csd/tx/v1`, hedged) and `verifyTxDigest` (the node's verify rule), and the signature areas: `newSigArea`,
  `sameSigArea` and `parseSigArea`. ESM only, over `@noble/post-quantum` and its noble 2.x line.
- The key derivation, frozen on 2026-12-07: `deriveSecret` (stage 1, HKDF-SHA512 under `csd.secret/v1` from the
  64-byte BIP-39 seed, kind 1 for a new address's own key, kind 2 for every key an existing address gets),
  `signingSeed` (stage 2, upstream Doorway's HKDF-SHA256) and `deriveKey`, with `KIND_NEW_ADDRESS` and `KIND_ADDRESS`.
- Tested against fips205 0.5.0's known answers (csd-vectors `FIPS205_KAT`) and, opt-in (`test:upstream`), the node's
  own post-quantum fixture files read from a local checkout.
- `signSignInDigest` and `verifySignInDigest`: sign-in signatures over csd-siwc's digest under their own context,
  `csd/siwc/v1` (csd-codec `SLH_SIGNIN_CONTEXT`), the verifier csd-siwc's `verifySiwcWithKeyRecord` takes.
- NIST's ACVP known answers for SLH-DSA-SHA2-128s (keyGen, sigGen and sigVer of the pure interface, and signatures of
  the other two modes refused), through the one pure signer and verifier every signing function calls.
