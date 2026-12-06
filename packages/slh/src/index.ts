// @inversealtruism/csd-slh: SLH-DSA-SHA2-128s for Compute Substrate. ESM only; carries @noble/post-quantum and its
// noble 2.x line, which no other package of the workspace uses.
export { slhKeygen, signTxDigest, verifyTxDigest, SLH_SEED_BYTES, SLH_SECRET_BYTES, type SlhKeyPair } from "./sign.js";
export { newSigArea, parseSigArea, SAME_SIG_AREA, type SigArea } from "./sigarea.js";
