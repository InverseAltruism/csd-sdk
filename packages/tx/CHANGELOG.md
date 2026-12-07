# Changelog

## 0.1.28 (unreleased)

- `selectInputs(utxos, need, exclude, height, pqHeight)`: from the fork height H a block reward needs
  `COINBASE_MATURITY` (100) confirmations, judged by `height`, the block the transaction is built for, and `pqHeight`,
  H (csd-codec `PQ_HEIGHT` when omitted). While H is null nothing changes and `height` is not read; with H named and no
  height it throws a `RangeError`, since the rules differ on the two sides of H.
- Pins `@inversealtruism/csd-codec` 0.1.22 and `@inversealtruism/csd-crypto` 0.1.24.

## 0.1.27

- New `keyRecordTiming(next)`: the check `buildKeyRecordVerified` makes before it selects a coin, exported for a
  wallet that assembles and signs a key record itself. `{ ok: true }` only when `next.keyRecordsFrom` is named (above
  0) and the next block is at or above it; otherwise `{ ok: false, error }` with the builder's own words.
- `buildKeyRecordVerified`'s `expiresEpoch` is optional and defaults to the new `keyRecordExpiry(next.height)`, the next
  block's epoch plus `KEY_RECORD_EXPIRY_EPOCHS` (24, about a day), so a record does not stay valid long after it was
  signed; a bound key never expires. A given expiry below the next block's epoch is now
  refused, as the node refuses it; up to `KEY_RECORD_EXPIRY_MAX` stays allowed.
- The Verified builders and `signTx` sign through a signer: `priv` as before, or `signer`, a new `TxSigner`
  `{ addr, signInputs(digest, inputs) }` (exactly one of the two; `SignWith` is the type). `addr` takes the change and
  is an input, never derived from a key. `curveSigner(priv)` is the default signer and gives the same bytes as the
  builders made before it, for every builder (pinned by fingerprints in the test). With a `signer`, every selected coin
  must pay `addr` by the verifier's new `owners` (csd-client `verifyInputValues` names them): a coin of another address
  is excluded like an unverifiable one, and a verifier that names no owners signs nothing. The pure builders
  (`buildSend`, `buildPropose`, `buildAttest`) read no owner and keep `priv` alone; a `signer` there is refused.
  `signTx` takes the caller's word for the inputs. A signer that throws, or that returns anything but one 0x-hex area
  per input, makes the builder return `ok: false` with "nothing was signed"; so does a transaction the codec cannot
  encode, such as a coin id that is not hex, which threw before; `signTx` throws. A builder given neither `priv` nor
  `signer` returns `ok: false` where it threw before; a bad `priv` still throws.
  The options' `signer`, its `signInputs` and its `addr` are each read once, when the builder takes the signer: the
  coins' owners are checked against that `addr` and the change is paid to it, whatever any of them reads later, and
  `signInputs` is called with the signer as `this`.
- `buildKeyRecordVerified` takes the signer as well, so a change of key from the post-quantum height is signed by the
  current key through csd-slh's `slhTxSigner`.
- Pins `@inversealtruism/csd-codec` 0.1.21 and `@inversealtruism/csd-crypto` 0.1.24.

## 0.1.26

- New `buildKeyRecordVerified({ pub32, expiresEpoch, next, ... })`: the key-record transaction. It signs nothing while
  `next.keyRecordsFrom` is null or 0, or the next block is below it, where the record would bind nobody, as the node's
  wallet refuses.
- Every builder keeps at least one base unit of change when no output is asked for, and refuses a transaction with no
  outputs, which the node refuses at every height. Before, a Propose or Attest with no outputs whose coins equalled the
  fee was signed and then refused by the node.
- Pins `@inversealtruism/csd-codec` 0.1.20 and `@inversealtruism/csd-crypto` 0.1.23.

## 0.1.25

- `txToNodeJson` decodes its hex fields with csd-codec's `hb`, the decode `serialize`, `txid` and `sighash` use. Its
  own decoder read a pair that is not hex as a zero byte and dropped an odd last digit, so a direct call with such a
  field returned node JSON carrying bytes the field does not name; it now throws, as the signing path does. Every
  builder signs before it calls `txToNodeJson`, and signing already threw on such a field, so no built transaction
  changes: over 20,000 seeded serializable transactions (upper- and lower-case hex, empty and long scriptSigs, the
  three app types) the node JSON is byte-equal to 0.1.24's, and a send, a propose and an attest built with one key
  give equal signed bytes, txids and sighashes.
- Pins `@inversealtruism/csd-codec` 0.1.19 and `@inversealtruism/csd-crypto` 0.1.22, so an install does not nest the
  older copies.

## 0.1.24

- Pins `@inversealtruism/csd-crypto` 0.1.21 (`verifyDigest` reads a signature as compact r || s only, the node's
  rule), so an install does not nest the older csd-crypto beside the current one. No csd-tx source change; signing
  and the built bytes are unchanged.
