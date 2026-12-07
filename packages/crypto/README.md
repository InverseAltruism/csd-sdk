# @inversealtruism/csd-crypto

secp256k1 keygen / sign (LOW-S, RFC6979) / verify, and hash160 address derivation for Compute Substrate.

`verifyDigest` reads the 64 signature bytes as compact r || s only, the node's rule (`verify_sig`), never as DER.

`recordAuthor(tx, sourceTx, { height, pqHeight })` is a mined record's author: the owner of the coin input 0 spends,
the source transaction's txid recomputed. At every height it also requires input 0 to carry that owner's 99-byte
signature over the sighash (the rule of the deprecated `authorOf`, with two
differences, both on bodies no node serves: the whole transaction must encode, so a later input whose scriptSig is not
hex gives no author; and input 0's prevTxid must be written as the codec writes a txid, 0x and lowercase, so another
spelling gives no author), except from the fork height `pqHeight`, where an input 0 in the new form's shape (7,889
bytes, the first 1) gives the owner without its key or signature being read, which the node checked against the
address's key record. It returns null,
never throws, for anything it cannot bind. `keyCommitment` and `newAddress` give the key record's commitment and the
address of an SLH-DSA-SHA2-128s public key, given as 0x and 64 lower-case hex digits.

The signatures `signDigest` gives today on the noble 1.x line are pinned for fixed keys and digests in
`test/vectors/noble1-table.json`, low-S normalisation cases included, so a later noble line can be shown to give the same.

Part of the [Compute Substrate SDK](https://github.com/InverseAltruism/csd-sdk) (L0). Zero `Buffer`, runs in Node, browsers, and MV3 service workers. Deps: `@noble/*` only.

```
npm i @inversealtruism/csd-crypto
```

See the [repo README](https://github.com/InverseAltruism/csd-sdk#readme) and [examples/quickstart.mjs](https://github.com/InverseAltruism/csd-sdk/blob/master/examples/quickstart.mjs) for usage. MIT.
