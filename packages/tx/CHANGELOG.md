# Changelog

## 0.1.32 (unreleased)

- Pins `@inversealtruism/csd-codec` 0.1.24, which names H 168,000 and K 165,000, and `@inversealtruism/csd-crypto`
  0.1.27. A build or `selectInputs` given no `pqHeight` takes H 168,000, so it requires `height` (the block it is built
  for) and applies the rules from H at and above it; `keyRecordTiming` and `buildKeyRecordVerified` given no K take
  165,000. No csd-tx source change.

## 0.1.31 (unreleased)

- `keyRecordTiming(next, keyRecordsFrom?)` and `buildKeyRecordVerified`'s new `keyRecordsFrom` option take K as the
  build names it, csd-codec `KEY_RECORDS_FROM` when omitted. Named, a `next.keyRecordsFrom` that differs from it is
  refused and nothing is signed; a build's K that is neither null nor a height from 1 to 2^32 - 1 is refused. While
  `KEY_RECORDS_FROM` is null and no K is given, nothing changes.

## 0.1.30 (unreleased)

- `buildKeyRecordVerified` writes K (`next.keyRecordsFrom`) into the transaction's locktime, which makes it a key
  record; it wrote 0. Every other builder writes 0 there, and no builder takes a locktime from its arguments.
- `keyRecordTiming`, and with it `buildKeyRecordVerified`, signs only once the tip has reached K: the next block must
  be above K (it was at or above K). It also refuses a K past 2^32 - 1, and on success returns `{ ok: true,
  keyRecordsFrom }`, the K the record carries.
- `keyRecordTiming` reads `next.height` and `next.keyRecordsFrom` once each and returns both, `{ ok: true,
  keyRecordsFrom, height }`; `buildKeyRecordVerified` signs the K and takes the rules and the default expiry of the
  height it checked.
- `buildPropose` and `buildProposeVerified` refuse a Propose in the key topic (`KEY_RECORD_DOMAIN`, `csd.key`) at
  every height, nothing signed: a record in the key topic is built only by `buildKeyRecordVerified`. Every other topic
  signs the same bytes as before.
- Every `build*` function reads its options once, on entry, into a plain snapshot: each field, each output's `to`
  and `value`, each coin's fields, `height`, `pqHeight` and the key record's `next`. Its checks, caps and assembly read
  only the snapshot, so options whose getters answer otherwise after the first read are signed as the first answers
  (a `domain` read as `csd.keys` and then `csd.key` signs `csd.keys`). A `signer` object and the `verify` callback are
  read once from the options and stay the caller's. An `outputs` or `utxos` that is not an array is answered as before.
- `signTx`'s contract says that it signs the caller's whole transaction as given, its locktime included.
- Pins `@inversealtruism/csd-codec` 0.1.23 and `@inversealtruism/csd-crypto` 0.1.26.

## 0.1.29 (unreleased)

- The fee and change rules from the fork height H are exported for a caller that selects and assembles its own
  transaction, as pure functions over numbers; the builders apply the same functions, so each rule has one home
  (`src/price.ts`):
  - `shapeFee(shape, { inputs, total, sumOut, cap })`: from H the fee `buildSendVerified` and
    `buildKeyRecordVerified` compute when given none, for a transaction of `shape` spending `inputs` coins worth
    `total`: a node's default price of its bytes with a change output of at least `LEAST_CHANGE`, or without one, the
    remainder to the fee; null when the coins do not pay it within `cap`. Below H the builders compute no fee. The
    shape comes from the newly exported `shapeOf(outputs, app, areas)` (`Shape`) and its bytes from `bytesOf(shape,
    inputs, change)`.
  - `settleChange({ change, fee, cap, outputs }, at)`: the change and fee signed at `at` (`BuildAt`): from H change
    under `LEAST_CHANGE` beside an asked output is added to the fee within `cap`; past `cap` change of at least
    `MIN_OUTPUT_VALUE` stays an output, and smaller change gives null (it needs another coin). With no asked output it
    returns the change and fee as given: the caller checks that one output against `soleOutputFloor`.
  - `soleOutputFloor(at)`: the least the one output of a transaction with no other output holds, 1 below H and
    `MIN_OUTPUT_VALUE` from it.
  Each throws a `RangeError` on an amount that is not a non-negative safe integer, and the last two when `at` names H
  and no height, as `selectInputs` does. They are the arithmetic alone: a caller assembling its own transaction
  still makes the builders' checks around them (each asked output at least `MIN_OUTPUT_VALUE` from H, the fee within
  the cap, the signed bytes at the price). With H null every builder makes the bytes it made before (a comparison of
  25,000 seeded calls of every builder, H null and H named, before and after this release: identical).
- `src/index.ts` is split by responsibility into `at.ts`, `select.ts`, `wire.ts`, `signer.ts`, `assemble.ts` and
  `builders.ts`; the public exports are those of 0.1.28 and the ones above. Inside, a refused selection carries a
  discriminant in place of its sentence, and the builders' internal results are discriminated unions; the public
  `BuildResult` and `InputVerifier` are unchanged.

## 0.1.28

- The rules from the fork height H, judged by the height of the block a transaction is built for. Every builder takes
  `height` (that block, for a transaction sent now the next one) and `pqHeight` (H, csd-codec `PQ_HEIGHT` when
  omitted); `buildKeyRecordVerified` takes `pqHeight` and reads the height from `next`. `selectInputs` takes them as
  its fourth and fifth arguments. While H is null nothing changes and `height` is not read: every builder makes the
  bytes it made before. With H named and no height a builder returns `ok: false` and `selectInputs` throws a
  `RangeError`, since the rules differ on the two sides of H. From H:
  - the fee of the final transaction, signatures and the change decision included, must be at least csd-codec
    `rulesFeeFloor` of its bytes (10,000, or 1 a byte above 10,000 bytes), else `ok: false`; a fee under a node's
    default price (`nodeFeeFloor`) builds with `warning`;
  - `buildPropose`, `buildAttest` and their Verified forms take that floor in place of 0.25 and 0.05 CSD, which stay
    their floors below H. Their fee is the caller's at every height and they compute none; a `cairnx:v1` record pays
    cairnx-core's `CONVENTION_MIN_FEE_*`, which they do not check;
  - every output holds at least `MIN_OUTPUT_VALUE` (10,000), else `ok: false`;
  - change under the new `LEAST_CHANGE` (a node's flat price and the output floor, 110,000) is added to the fee, within
    the max-fee backstop; past the backstop change that is a valid output stays one, and for smaller change the builder
    selects once more for `MIN_OUTPUT_VALUE` more and refuses only if no coin is left. A
    transaction with no other output keeps its change as its one output, which holds at least `MIN_OUTPUT_VALUE`: the
    selection takes another coin for it, and a verified total that leaves less is refused;
  - `selectInputs` and every builder skip a block reward with fewer than `COINBASE_MATURITY` (100) confirmations;
  - the signed transaction is at most `MAX_TX_BYTES`, else `ok: false` (reachable only with a custom signer);
  - `buildSendVerified` takes `fee` as optional: left out, the fee is a node's default price for the transaction's
    bytes, computed from its shape before signing (`src/price.ts`). One pass over every spendable coin, largest first
    (unlike `selectInputs`, a mature block reward is not left for last), tries both shapes at each prefix: a change
    output of at least `LEAST_CHANGE`, or none with the remainder to the fee while it is under `LEAST_CHANGE` plus one
    change output's price over the price; past `maxFee`, change of at least `MIN_OUTPUT_VALUE` stays an output. No
    change output is chosen past `MAX_TX_OUTPUTS` or `MAX_TX_BYTES`. The coins are then verified, the fee fitted again
    on their verified total, and the transaction signed once. The signer's areas' lengths come from the new optional
    `TxSigner.areaBytes` (csd-slh's `slhTxSigner` and `curveSigner` name theirs); a signer that names none is asked
    once for two areas over a digest of zeros. If the signed bytes then cost more than the fee, no transaction is
    returned. A refusal for `maxFee` names `maxFee` only where a larger `maxFee` would build; where every
    transaction the coins pay would pass `MAX_TX_BYTES` with the signer's areas, the refusal names the size.
    `buildKeyRecordVerified`'s default fee is that price from H and `MIN_FEE_PROPOSE` below.
- `BuildResult` gains `warning?: string`, set from H only.
- Pins `@inversealtruism/csd-codec` 0.1.22 and `@inversealtruism/csd-crypto` 0.1.25.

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
