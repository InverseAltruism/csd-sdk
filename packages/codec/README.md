# @inversealtruism/csd-codec

bincode codec (serialize/deserialize), txid, sighash (CSD_SIG_V1), header serialize/hash, compact-bits↔target, merkle proofs, content-addressing. Byte-identical to the Rust node (golden-vector + live-chain gated).

Part of the [Compute Substrate SDK](https://github.com/InverseAltruism/csd-sdk) (L0). Zero `Buffer`, runs in Node, browsers, and MV3 service workers. Deps: `@noble/*` only.

```
npm i @inversealtruism/csd-codec
```

`params` holds the node's consensus constants, the fork height H
(`PQ_HEIGHT`, 168,000, and K, the height key records count from, `KEY_RECORDS_FROM`, 165,000, as the node's release
names them) and the rules from it (`MIN_OUTPUT_VALUE`, `MIN_FEE_TX`,
`MIN_FEE_PER_BYTE`, `rulesFeeFloor`, `COINBASE_MATURITY`). `DEFAULT_MIN_FEE_TX`, `DEFAULT_MIN_FEE_PER_BYTE` and
`nodeFeeFloor` are a node's default price from H, not consensus: an operator sets its own. `MIN_FEE_PROPOSE` and
`MIN_FEE_ATTEST` are the rules' record floors before H only.

See the [repo README](https://github.com/InverseAltruism/csd-sdk#readme) and [examples/quickstart.mjs](https://github.com/InverseAltruism/csd-sdk/blob/master/examples/quickstart.mjs) for usage. MIT.
