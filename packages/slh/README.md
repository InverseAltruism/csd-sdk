# @inversealtruism/csd-slh

SLH-DSA-SHA2-128s (FIPS 205) for Compute Substrate, the signature of the chain's post-quantum rule. It makes keys
from 48 bytes or from a wallet's BIP-39 seed (the frozen derivation), signs and checks transaction signatures as the
node makes and checks them, writes and reads the signature areas of an input, gives csd-tx's builders a transaction
signer (`slhTxSigner`), and has `verifyTx`, the node's transaction rules before and from the post-quantum height.

It signs two things, each under its own FIPS 205 context, so that a signature of one kind never passes as the other:

- a transaction, over its 32-byte sighash, under `csd/tx/v1` (csd-codec `SLH_TX_CONTEXT`), the context the node
  checks;
- a sign-in, over csd-siwc's 32-byte digest of the message, under `csd/siwc/v1` (csd-codec `SLH_SIGNIN_CONTEXT`),
  which no node reads.

Every signature is pure FIPS 205 and hedged: fresh randomness goes into each one, so two signatures of the same
message differ and both verify. A signature is checked before it is returned: verified under the same context by the
public key that ends the secret key; one that does not verify is never returned, and the call throws.

The node's release names the heights: the rule switches on at H, 168,000 (csd-codec `PQ_HEIGHT`), and key records
count from K, 165,000 (`KEY_RECORDS_FROM`). Only `verifyTx` reads a height, the one its caller passes; making a key or
a signature here changes nothing on chain.

## Install

```bash
pnpm add @inversealtruism/csd-slh
```

ESM only, Node 20.19 or later, no `Buffer`: it runs in a browser and an MV3 extension. It depends on
`@noble/post-quantum` and the noble 2.x line that library pins exactly (`@noble/hashes` and `@noble/curves`, with
`@noble/ciphers` installed beside them), plus `@inversealtruism/csd-codec` and `@inversealtruism/csd-crypto` (the
old form's signature check and the addresses), which stay on noble 1.x, so this package carries both lines. Exact
versions are in `package.json`.

## API

All bytes are `Uint8Array`. The lengths and the context come from csd-codec (`SLH_PUB_BYTES`, `SLH_SIG_BYTES`,
`SLH_TX_CONTEXT`, `SCRIPTSIG_*`).

| Export | What it does |
|---|---|
| `slhKeygen(seed48)` | The key pair FIPS 205 derives from 48 bytes, read as SK.seed, SK.prf and PK.seed (16 bytes each, in that order), as the node's `slh_keypair_from_seed`. Returns `{ publicKey, secretKey }`: 32 bytes (PK.seed, PK.root) and 64 bytes (the seed, then PK.root). Throws on anything but 48 bytes. |
| `signTxDigest(digest32, secretKey64)` | A 7,856-byte signature over `sighash(tx)`: pure FIPS 205 under the context `csd/tx/v1`, hedged (fresh randomness in every call, so two calls give two different valid signatures), and verified under the key before it is returned. Throws on a digest other than 32 bytes, a secret key other than 64, or a signature that does not verify. |
| `verifyTxDigest(digest32, sig, pub32)` | The node's rule (`verify_slh_digest`): true only for a pure signature under `csd/tx/v1` over these 32 bytes by this key. False, never a throw, for another context, a signature made by the internal interface or the pre-hash variant, a flipped bit, a wrong length or a wrong type, and for any throw of the library's verifier. |
| `newSigArea(pub32, sig)` | The new form, `[1][pub32][sig]`, 7,889 bytes: the area of the first input that spends from an address in a transaction. Throws on a wrong length. |
| `sameSigArea()` | The same form, the single byte `[2]`, a fresh array on each call: the area of every later input of that address in the same transaction. |
| `parseSigArea(bytes)` | `{ form: "new", pub, sig }`, `{ form: "same" }`, `{ form: "old" }` (99 bytes whose first byte is 64 and byte 65 is 33, the node's `parse_scriptsig` layout; its signature check is csd-crypto's `recoverSigner`), the key and signature of the new form as copies, or `null` for anything else. Never throws. |
| `signSignInDigest(digest32, secretKey64)` | A sign-in signature over csd-siwc's 32-byte digest of the message (`siwcDigest`): pure FIPS 205 under the sign-in context `csd/siwc/v1` (csd-codec `SLH_SIGNIN_CONTEXT`), hedged. A transaction signature is under `csd/tx/v1`, so neither passes as the other. Throws as `signTxDigest` does. |
| `verifySignInDigest(digest32, sig, pub32)` | True only for such a sign-in signature by this key; false, never a throw, for a transaction signature, another mode, a flipped bit or a wrong length or type. The verifier csd-siwc's `verifySiwcWithKeyRecord` takes. |
| `deriveSecret(seed64, slot)` | Stage 1 of the key derivation: the 32-byte secret of one key slot of a wallet's 64-byte BIP-39 seed, `HKDF-SHA512(ikm = seed64, salt = "csd.secret/v1", info, 32)`. `info` is the kind (1 byte), the index and the generation (4 bytes each, big-endian) and, for kind 2, the 20-byte address. `slot` is `{ kind: 1, index }`, the key that makes the new-form address of `index` (generation 0 only), or `{ kind: 2, address, generation }`, every key an existing address gets (the binding of an old-form address, however the wallet holds it, and every later change of key of any address). Throws on a seed other than 64 bytes, a kind other than 1 or 2, kind 1 with an address or a generation other than 0, kind 2 without a 20-byte address or with an index other than 0, and an index or a generation that is not an integer from 0 to 2^32 - 1. |
| `signingSeed(secret32)` | Stage 2, upstream Doorway's, unchanged: the 48 bytes key generation takes, `HKDF-SHA256(ikm = secret32, salt = "csd.sign", info = "csd.sign/v1 slh-dsa-sha2-128s", 48)`. A 32-byte secret moved between the two wallets is the same key in both. Throws on a secret other than 32 bytes. |
| `deriveKey(seed64, slot)` | `slhKeygen(signingSeed(deriveSecret(seed64, slot)))`, the intermediate bytes overwritten before return. |
| `slhTxSigner(key, addr)` | The signer csd-tx's builders and `signTx` take as `signer`: `{ addr, signInputs(digest, inputs), areaBytes }`, the 0x-hex areas of a transaction whose inputs are all coins of `addr`, the new form on the first and the single byte 2 on every later one; `areaBytes` names their lengths (7,889 and 1), which a builder computing a fee reads instead of asking for a signature to measure. `addr` is an input, never derived from the key: an old address a key record binds to `key`, or the key's own new address (csd-crypto `newAddress`). Each signature is hedged and verified under the key before it is returned; one that does not verify throws, and the builder signs nothing. csd-tx's Verified builders spend only coins that pay `addr`, by the owners csd-client's `verifyInputValues` names. Throws at once on a key pair whose secret key does not end with its public key. |
| `verifyTx(tx, ctx)` | The node's verdict on a transaction other than a coinbase: `{ ok: true, fee }` (a bigint) when its transaction rules admit it, else `{ ok: false, code }` with the first refusal in the node's order (below). `ctx` is `{ height, pqHeight, keyRecordsFrom, coins, keys }`: the block it is judged for (a waiting transaction: the next block), H (null while unnamed), K (the height key records count from, null while unnamed, named and at most H whenever H is), `coins[i]` the coin input `i` spends (`{ address, value, coinbase, height }`, the value a bigint, or `null` when there is none) and `keys` the key record commitment of each address that has one. Pure: no network. Throws on a transaction the codec cannot encode and on a malformed `ctx`. |
| `TX_REFUSALS` | The closed list of `verifyTx`'s reason codes, one per refusal the node makes; `TxRefusal` is its type. |
| `KIND_NEW_ADDRESS`, `KIND_ADDRESS` | 1 and 2. |
| `SLH_SEED_BYTES`, `SLH_SECRET_BYTES` | 48 and 64. |

A payment from an address bound to a key of the phrase, in the shape a wallet sends it:

```ts
import { hb } from "@inversealtruism/csd-codec";
import { buildSendVerified } from "@inversealtruism/csd-tx";
import { verifyInputValues } from "@inversealtruism/csd-client";
import { deriveKey, KIND_ADDRESS, slhTxSigner } from "@inversealtruism/csd-slh";

const key = deriveKey(seed64, { kind: KIND_ADDRESS, address: hb(addr), generation: 0 });
const built = await buildSendVerified({ outputs, fee, utxos, height: nextHeight, verify: (ins) => verifyInputValues(client, ins), signer: slhTxSigner(key, addr) });
```

Which form an input may carry (the new form on an address's first input, the same form on its later ones, the old
form only for an address without a key record) is the node's rule over the whole transaction, by the height of the
block, which `verifyTx` applies with the signatures. `slhTxSigner` writes the new and same forms for one address's
inputs; whether an address signs in the new form at a height is the caller's choice, and a wrong one is refused by the
node with nothing moved.

## verifyTx

`verifyTx` decides what the node's mempool admission decides with its transaction rules (node `src/state/utxo.rs`:
`validate_tx_structure_noncoinbase`, `validate_tx_inputs_outputs` before H, `check_inputs_pq` from H,
`enforce_app_fee_floor`, `validate_app_sanity`), in the same order: the structure, then before H each input with its
signature in turn and the amounts, or from H every coin, the amounts and the fee floor before any signature, then
before H the record floors, then the payload. In a block from H the node checks every signature after the block's
other rules, so a transaction refused for a bad signature and a later rule is refused there for the later one; the
verdict is the same. Outpoints are compared as bytes. Left to the caller, since the node checks them outside those
functions: a record's `expires_epoch` against the epoch of the block it is judged for (a check that needs only the
height, made in the node's `validate_tx_for_mempool` and in a block), an attestation's record (whether it exists and
has not expired), and the node's relay policy (its fee rate minimum, its pool's limits, and the rule that a node which
names a height keeps and relays no record in the key topic that is not a key record, at any height; `verifyTx` is the
block rule, which refuses one only from H). A comparison with
`validate_tx_for_mempool` filters the first two. The signature areas are classified by `parseSigArea`, the old form
checked by csd-crypto's `verifyDigest` and the new by `verifyTxDigest`; the constants are csd-codec's.

| Code | Refused when |
|---|---|
| `coinbase` | the transaction has one input and it spends the coinbase sentinel |
| `version` | from H, its version is not `TX_VERSION` (1) |
| `no-inputs`, `no-outputs` | it has no inputs, or no outputs |
| `too-large` | its whole encoding is over `MAX_TX_BYTES` (100,000) |
| `too-many-inputs`, `too-many-outputs` | over `MAX_TX_INPUTS` or `MAX_TX_OUTPUTS` (512 each) |
| `area-length` | a signature area is not 99 bytes, or from H not 99, 7,889 or 1 |
| `output-below-floor` | from H, an output under `MIN_OUTPUT_VALUE` (10,000) |
| `duplicate-input` | two inputs spend one outpoint |
| `missing-coin` | an input's coin is `null` |
| `immature-reward` | from H, a block reward spent before `COINBASE_MATURITY` (100) blocks after its block |
| `value-overflow` | the inputs or the outputs sum past 2^64 - 1 |
| `outputs-exceed-inputs` | the outputs sum above the inputs |
| `fee-below-floor` | from H, the fee is under `MIN_FEE_TX` (10,000) or `MIN_FEE_PER_BYTE` (1) for each byte of the whole encoding |
| `old-sig-tag`, `old-pub-tag` | a 99-byte area whose first byte is not 64, or whose byte 65 is not 33 |
| `old-key-prefix` | from H, an old-form key whose first byte is not 2 or 3 |
| `pubkey-hash-mismatch` | the key does not hash to the coin's address (the old form, or from H the new form on an address without a key record) |
| `bad-ecdsa-signature` | the old form's signature does not verify over `sighash(tx)`, by any of the node's checks (a key that is not a curve point, high S, a wrong signature) |
| `bad-slh-signature` | the new form's signature does not verify over `sighash(tx)` (the node's library takes any 32 bytes as a key, so the node has no separate refusal for the key) |
| `key-not-committed` | from H, the new form's key is not the one the address's key record commits to |
| `old-form-on-bound-address` | from H, an address's first input carries 99 bytes and the address has a key record |
| `first-input-form` | from H, an address's first input is in neither full form |
| `later-input-not-old` | from H, a later input of an address whose first was in the old form is not 99 bytes |
| `later-input-not-same` | from H, a later input of an address whose first was in the new form is not the single byte 2 |
| `fee-below-propose-floor`, `fee-below-attest-floor` | before H, a record under `MIN_FEE_PROPOSE` (25,000,000) or an attestation under `MIN_FEE_ATTEST` (5,000,000) |
| `domain-empty`, `uri-empty` | the topic or the text is blank after the node's `str::trim` (before H), or has no bytes (from H) |
| `domain-too-long`, `uri-too-long` | the topic is over 128 bytes, or the text over 512 |
| `domain-chars` | from H, a topic byte outside `A-Z a-z 0-9 . _ : / -` |
| `uri-chars` | from H, a text byte below 32 other than tab and line feed, or 127 |
| `expiry-too-large` | from H, an expiry past 2^32 - 1 |
| `payload-hash-zero`, `proposal-id-zero` | a record's payload hash, or an attestation's proposal, is all zero |
| `key-topic-not-key-record` | from H, a record in the topic `csd.key` that is not a key record exactly: its transaction's locktime is not `ctx.keyRecordsFrom` (K), or its payload is not a key record's (csd-codec `keyRecordCommitment`) |

The derivation was frozen on 2026-12-07. Once a key record commits to a key made by it, these bytes can never change
for that address, since only the derivation finds the key again from the seed: the salts, the info layout, the kinds and
which kind an address takes, the refusals and the byte split are fixed, and a different length or scheme would take a
new salt.

## What it does not do

- No mnemonic: the derivation starts at the 64-byte BIP-39 seed, which the wallet computes from its canonical phrase.
- No deterministic signing in the public API. FIPS 205's deterministic variant is kept for the package's known-answer
  tests and is not exported.
- No constant-time claim: the library makes none.

## Tests

`pnpm test` (offline): keys A (seed bytes 0 to 47), B (`0xff` x 48), the Doorway key and ERC-8499's SLH-DSA-SHA2-128s
key against their public keys; the deterministic signature over `sha256("csd pq test digest")` by key A against its
committed bytes; hedged signatures that verify and differ; signatures under the empty context, by the internal
interface and by the pre-hash variant, each refused; flipped bits and wrong lengths refused without a throw; the
signature areas and every refused shape; a new-form signature carried through csd-codec's serialize and
deserialize and checked over the received transaction's sighash; and the derivation against csd-vectors'
`KEY_DERIVATION_*` vectors value for value (three phrases, both kinds, both bounds of each number), its 21 refusals, and
one whole binding with a derived key whose deterministic signature the node's fips205 made identically; the public key
and deterministic signature of each of the 30 derived seeds against fips205 0.5.0's (csd-vectors `FIPS205_KAT`).
`test/check.test.ts` runs the signer over a copy of the library that changes one bit of each signature or throws in
verify (a module hook, Node 22.15 or later): `signTxDigest`, `signSignInDigest`, the deterministic variant and
`slhTxSigner` throw and give nothing out, a throw in verify is a false verdict, and with no fault the same calls sign.
`test/realm.test.ts` passes bytes made in another realm (a `vm` context) to every function that takes bytes, each with
the same result as this realm's, and refuses what only looks like bytes (another typed array or a DataView of the same
length, one whose `constructor` was changed or removed, a plain object) with a refusal, a null or a false, never a
throw from a verifier or the parser.
`test/txsigner.test.ts` runs `slhTxSigner` through csd-tx: section 3's body (the historical locktime-0 fixture) signed in the new form
by key A against section 4's area and signature, the key record `buildKeyRecordVerified` makes where K is 700 (section
3 with 700 in its locktime) signed by key A, one signature then the byte 2 on three coins, hedged signatures that
differ and verify, a signature that does not verify (a changed bit, another key's) refused with nothing signed, a
change of key signed by the current generation and a new address's spend by its own key.
`verifytx.test.ts` builds, for every reason code, a transaction the node refuses for exactly that reason, and the
honest paths before and from H (the old form; a new address's new form and byte 2; mixed addresses, a bound one in the
new form and byte 2 between another's 99 bytes; key records on both sides of H), each limit at the value the node
still admits (exactly `MAX_TX_BYTES`, 512 inputs, 512 outputs, sums of 2^64 - 1, two outputs of one transaction), the
text's trim and its length in UTF-8 bytes on each side of H, the node's order where two rules fail, and the refusals
of a malformed call. `test:upstream` (opt-in, `CSD_UPSTREAM_PQ_FIXTURES` naming the node's
`tests/fixtures`; skipped when unset, and those files are not committed here) checks noble's values as the node reads
them, NIST's sigVer file, the node's and the kit's new-form transactions, and `verifyTx` on them, on the node's
refused form byte and on its mainnet transactions with the coins they spend; `test/upstream-txsigner.test.ts` makes
the kit's transaction again byte for byte through csd-tx's `signTx` and `slhTxSigner` with the deterministic variant,
and signs the node's transaction again with the same key, form and body.
NIST's ACVP known answers for SLH-DSA-SHA2-128s (`test/acvp.json`, written by `scripts/acvp-extract.mjs` from the
ACVP-Server files whose sha256 it records) run through the same key generation, signer and verifier the transaction
functions use: the 10 keyGen cases, the 14 sigGen cases of the pure interface (deterministic and with NIST's
randomness, byte for byte), the 14 sigVer cases of the pure interface with NIST's verdicts, and four signatures NIST
made by the internal interface and the pre-hash variant, each valid in its mode and refused as pure.
`conformance/derive-crosslang.mjs` runs the same vectors, the refusals and 200 random slots against an independent
Python reference with its own key generation.
