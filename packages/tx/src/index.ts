// @inversealtruism/csd-tx: Compute Substrate transaction builder. p2pkh-only (no scripts), so far simpler
// than Bitcoin: one sighash signs ALL inputs (CSD blanks every input in the sighash), change
// always returns to the sender. Coin selection is hardened against a hostile/buggy RPC.
export type { BuildAt } from "./at.js";
export { LEAST_CHANGE, type Shape, shapeOf, bytesOf, shapeFee, settleChange, soleOutputFloor } from "./price.js";
export { type Utxo, type Selection, type InputVerifier, selectInputs } from "./select.js";
export { type NodeTxJson, txSize, txToNodeJson } from "./wire.js";
export { type Signed, type TxSigner, type SignWith, curveSigner, signTx } from "./signer.js";
export { type BuildResult, MAX_FEE_BACKSTOP, MAX_FEE_INPUT_FRACTION, feeCap } from "./assemble.js";
export { buildSendVerified, buildSend, buildPropose, buildAttest, buildProposeVerified, buildAttestVerified, type KeyRecordNext, keyRecordTiming, KEY_RECORD_EXPIRY_EPOCHS, keyRecordExpiry, buildKeyRecordVerified } from "./builders.js";

export type { Tx, TxInput, TxOutput, App } from "@inversealtruism/csd-codec";
