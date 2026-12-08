# @inversealtruism/csd-tx

Transaction builder: hardened coin selection, buildSendVerified / buildProposeVerified / buildAttestVerified / buildKeyRecordVerified (and keyRecordTiming, its check of the next block against K; keyRecordExpiry, its default expiry, the next block's epoch plus KEY_RECORD_EXPIRY_EPOCHS), signTx, the signer callback (TxSigner, curveSigner), and node-submit JSON. p2pkh, SafeInteger-guarded, change-to-self.

The Verified builders and `signTx` sign through a signer: `priv`, a 32-byte secp256k1 key whose curve signer (`curveSigner(priv)`) is the default and gives the bytes the builders have always made, or `signer`, a `TxSigner` `{ addr, signInputs(digest, inputs) }`, exactly one of the two. With a `signer`, the verifier must name each selected coin's owner (`verifyInputValues` does) and every coin must pay `addr`; a coin of another address is excluded. The pure builders read no owner and take `priv` alone. `addr` is the address whose coins are spent and to which change returns, an input and never derived from a key, since a bound address signs with a key that does not hash to it; `signInputs` gets `sighash(tx)` and the number of inputs and returns each input's signature area. `slhTxSigner` in `@inversealtruism/csd-slh` is the post-quantum signer (the new form on the first input, the byte 2 on the rest). A signer that throws or returns anything but one 0x-hex area per input makes the builder return `ok: false` with nothing signed. `signTx` takes the caller's word that every input is a coin of `addr`. The builders do not know which form the next block takes from an address: the caller picks the signer.

The Verified builders take a `verify` callback (for example `verifyInputValues` from `@inversealtruism/csd-client`) that checks each selected input's real value on chain and compute change from the verified total, so an RPC that under-reports a coin cannot burn the difference as fee. `buildSend` trusts the reported values and is deprecated.

The rules from the fork height H apply by the height of the block a transaction is built for: each builder takes `height` (that block, for a transaction sent now the next one) and `pqHeight` (H, csd-codec `PQ_HEIGHT` when omitted, null while unnamed); `selectInputs(utxos, need, exclude, height, pqHeight)` takes the same. While H is null nothing changes. With H named a height is required. From H the fee of the final transaction must pay csd-codec `rulesFeeFloor` of its bytes, a fee under a node's default price (`nodeFeeFloor`) builds with `warning`, every output holds at least `MIN_OUTPUT_VALUE`, change under `LEAST_CHANGE` (110,000) goes to the fee within `maxFee` unless it is the transaction's one output, which holds at least `MIN_OUTPUT_VALUE` (change under the floor that cannot go to the fee takes one more coin, or the build is refused), a block reward needs `COINBASE_MATURITY` confirmations, and the signed transaction is at most `MAX_TX_BYTES`. The record builders take the caller's fee at every height and compute none: 0.25 and 0.05 CSD are their floors below H only, and a `cairnx:v1` record pays cairnx-core's `CONVENTION_MIN_FEE_*`, which they do not check. `buildSendVerified` and `buildKeyRecordVerified` given no `fee` from H pay a node's default price of the transaction's bytes, found from its shape over the coins (largest first, a mature reward like any other) and fitted again on their verified total before it is signed once; a signer's optional `areaBytes` names its areas' lengths (`curveSigner` and csd-slh's `slhTxSigner` do), and one that names none is asked once for two areas over a digest of zeros.

For a caller that selects and assembles its own transaction (a wallet with its own coin checks), the rules from H are
exported as pure functions over numbers, the ones the builders apply: `shapeFee(shapeOf(outputs, app, areas), { inputs,
total, sumOut, cap })`, the fee a builder computes from H for that shape (null when the coins do not pay it within
`cap`); `settleChange({ change, fee, cap, outputs }, { height, pqHeight })`, the change and fee to sign (from H change
under `LEAST_CHANGE` goes to the fee within `cap`, and null means change under `MIN_OUTPUT_VALUE` that needs another
coin; with no asked output it decides nothing: check the change against `soleOutputFloor`);
`soleOutputFloor({ height, pqHeight })`, what the one output of a transaction with no other output holds. They are the
arithmetic alone: the caller still makes the builders' checks around them (every asked output at least
`MIN_OUTPUT_VALUE` from H, its fee within the cap). `shapeFee` is the fee from H and takes no height.

Part of the [Compute Substrate SDK](https://github.com/InverseAltruism/csd-sdk) (L0). Zero `Buffer`, runs in Node, browsers, and MV3 service workers. Deps: `@noble/*` only.

```
npm i @inversealtruism/csd-tx
```

See the [repo README](https://github.com/InverseAltruism/csd-sdk#readme) and [examples/quickstart.mjs](https://github.com/InverseAltruism/csd-sdk/blob/master/examples/quickstart.mjs) for usage. MIT.
