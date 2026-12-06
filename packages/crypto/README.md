# @inversealtruism/csd-crypto

secp256k1 keygen / sign (LOW-S, RFC6979) / verify, and hash160 address derivation for Compute Substrate.

`verifyDigest` reads the 64 signature bytes as compact r || s only, the node's rule (`verify_sig`), never as DER.

`recordAuthor(tx, sourceTx, { height, pqHeight })` is a mined record's author: the owner of the coin input 0 spends,
the source transaction's txid recomputed. Below the fork height `pqHeight`, or while it is null, it also requires input
0 to carry that owner's 99-byte signature over the sighash (the rule of the deprecated `authorOf`); from `pqHeight` the
coin alone decides. It returns null, never throws, for anything it cannot bind. `keyCommitment` and `newAddress` give
the key record's commitment and the address of an SLH-DSA-SHA2-128s public key.

Part of the [Compute Substrate SDK](https://github.com/InverseAltruism/csd-sdk) (L0). Zero `Buffer`, runs in Node, browsers, and MV3 service workers. Deps: `@noble/*` only.

```
npm i @inversealtruism/csd-crypto
```

See the [repo README](https://github.com/InverseAltruism/csd-sdk#readme) and [examples/quickstart.mjs](https://github.com/InverseAltruism/csd-sdk/blob/master/examples/quickstart.mjs) for usage. MIT.
