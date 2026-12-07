// @inversealtruism/csd-slh: SLH-DSA-SHA2-128s for Compute Substrate. ESM only; carries @noble/post-quantum and its
// noble 2.x line, which no other package of the workspace uses.
export { slhKeygen, signTxDigest, verifyTxDigest, signSignInDigest, verifySignInDigest, SLH_SEED_BYTES, SLH_SECRET_BYTES, type SlhKeyPair } from "./sign.js";
export { newSigArea, parseSigArea, sameSigArea, type SigArea } from "./sigarea.js";
export { deriveKey, deriveSecret, signingSeed, KIND_ADDRESS, KIND_NEW_ADDRESS, type KeySlot } from "./derive.js";
export { slhTxSigner, type SlhTxSigner } from "./txsigner.js";
export { verifyTx, TX_REFUSALS, type SpentCoin, type TxRefusal, type TxVerdict, type VerifyTxContext } from "./verifytx.js";
