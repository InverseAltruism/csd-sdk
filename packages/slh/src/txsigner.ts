// The transaction signer of an SLH-DSA key, in the shape of csd-tx's TxSigner (csd-slh imports no csd-tx: the shape is
// pinned by test/txsigner.test.ts, which signs through csd-tx's builders). One signature per transaction: the new form
// on the first input, which is the address's first, and the same form on every later one, as the node reads an
// address's inputs from H (state/utxo.rs, check_inputs_pq).
import { SCRIPTSIG_NEW_BYTES, SCRIPTSIG_SAME_BYTES, SLH_PUB_BYTES, hb, hx, isBytesOf } from "@inversealtruism/csd-codec";
import { newSigArea, sameSigArea } from "./sigarea.js";
import { SLH_SECRET_BYTES, signTxDigest, verifyTxDigest, type SlhKeyPair } from "./sign.js";

/** csd-tx's TxSigner: the address whose coins are spent and change paid, the signature areas of a transaction, and
 *  their lengths (the new form on the first input, the same form on every later one). */
export interface SlhTxSigner {
  readonly addr: string;
  signInputs(digest: string, inputs: number): string[];
  readonly areaBytes: readonly [number, number];
}

type SignFn = (digest32: Uint8Array, secretKey64: Uint8Array) => Uint8Array;

/** slhTxSigner with the signing function given: signTxDigest for every real signature, the deterministic variant for
 *  known answers. Not exported from the package root. */
export function txSignerWith(key: SlhKeyPair, addr: string, sign: SignFn): SlhTxSigner {
  const pub = key?.publicKey, secret = key?.secretKey;
  if (!isBytesOf(pub, SLH_PUB_BYTES)) throw new Error(`slhTxSigner: the public key must be ${SLH_PUB_BYTES} bytes`);
  if (!isBytesOf(secret, SLH_SECRET_BYTES)) throw new Error(`slhTxSigner: the secret key must be ${SLH_SECRET_BYTES} bytes`);
  // FIPS 205's secret key ends with the public key: a pair that does not match signs for another key.
  if (hx(secret.subarray(SLH_SECRET_BYTES - SLH_PUB_BYTES)) !== hx(pub)) throw new Error("slhTxSigner: the secret key is not the public key's");
  if (typeof addr !== "string") throw new Error("slhTxSigner: the address must be 0x hex text");
  return {
    addr,
    areaBytes: [SCRIPTSIG_NEW_BYTES, SCRIPTSIG_SAME_BYTES],
    signInputs(digest, inputs) {
      if (!Number.isSafeInteger(inputs) || inputs < 1) throw new Error("slhTxSigner: a transaction has at least one input");
      const d = hb(digest);
      const sig = sign(d, secret);
      if (!verifyTxDigest(d, sig, pub)) throw new Error("slhTxSigner: the signature does not verify under the key; nothing is signed");
      const same = hx(sameSigArea());
      return [hx(newSigArea(pub, sig)), ...Array.from({ length: inputs - 1 }, () => same)];
    },
  };
}

/**
 * The signer of `key` for the coins of `addr`, for csd-tx's builders (`signer`) and signTx. `addr` is an input, never
 * derived from the key: an old address bound to this key by a key record, or the key's own new address (csd-crypto
 * newAddress). Each signature is hedged (fresh randomness, signTxDigest) and verified under the key before it is
 * returned. Throws on a key pair whose parts do not match; csd-tx refuses an `addr` that is not a 20-byte address.
 */
export function slhTxSigner(key: SlhKeyPair, addr: string): SlhTxSigner {
  return txSignerWith(key, addr, signTxDigest);
}
