// The signature areas (an input's script_sig) from the post-quantum height, as the node tells them apart
// (state/utxo.rs, the first input of an address and its later inputs). This module only classifies: the old form's
// inner layout and signature check are csd-crypto's (recoverSigner), and whether a form is allowed on a given input
// is the node's rule over the whole transaction.
import {
  SCRIPTSIG_NEW_BYTES,
  SCRIPTSIG_NEW_TAG,
  SCRIPTSIG_OLD_BYTES,
  isNewSigArea,
  SCRIPTSIG_OLD_PUB_TAG,
  SCRIPTSIG_OLD_TAG,
  SCRIPTSIG_SAME_BYTES,
  SCRIPTSIG_SAME_TAG,
  SLH_PUB_BYTES,
  SLH_SIG_BYTES,
  isBytes,
  isBytesOf,
} from "@inversealtruism/csd-codec";

export type SigArea =
  | { form: "old" }
  | { form: "new"; pub: Uint8Array; sig: Uint8Array }
  | { form: "same" };

/** The new form, [SCRIPTSIG_NEW_TAG][pub32][sig]: SCRIPTSIG_NEW_BYTES. Throws on a wrong length of either part. */
export function newSigArea(pub32: Uint8Array, sig: Uint8Array): Uint8Array {
  if (!isBytesOf(pub32, SLH_PUB_BYTES)) throw new Error(`newSigArea: the public key must be ${SLH_PUB_BYTES} bytes`);
  if (!isBytesOf(sig, SLH_SIG_BYTES)) throw new Error(`newSigArea: the signature must be ${SLH_SIG_BYTES} bytes`);
  const out = new Uint8Array(SCRIPTSIG_NEW_BYTES);
  out[0] = SCRIPTSIG_NEW_TAG;
  out.set(pub32, 1);
  out.set(sig, 1 + SLH_PUB_BYTES);
  return out;
}

/** The same form, the single byte SCRIPTSIG_SAME_TAG, on an address's later inputs after its new-form input. A fresh
 *  array on every call. */
export const sameSigArea = (): Uint8Array => Uint8Array.of(SCRIPTSIG_SAME_TAG);

/** Which form a signature area is in, with the new form's key and signature as copies (a Node Buffer's slice would be
 *  a view of the caller's bytes); null for any other bytes or anything that is not a Uint8Array (one made in another realm is one). The old form is the node's
 *  parse_scriptsig layout: 99 bytes, the first SCRIPTSIG_OLD_TAG and byte 65 SCRIPTSIG_OLD_PUB_TAG. Never throws. */
export function parseSigArea(area: Uint8Array): SigArea | null {
  if (!isBytes(area)) return null;
  try {
    if (isNewSigArea(area)) {
      return { form: "new", pub: new Uint8Array(area.subarray(1, 1 + SLH_PUB_BYTES)), sig: new Uint8Array(area.subarray(1 + SLH_PUB_BYTES)) };
    }
    if (isBytesOf(area, SCRIPTSIG_OLD_BYTES) && area[0] === SCRIPTSIG_OLD_TAG && area[1 + SCRIPTSIG_OLD_TAG] === SCRIPTSIG_OLD_PUB_TAG) return { form: "old" };
    if (isBytesOf(area, SCRIPTSIG_SAME_BYTES) && area[0] === SCRIPTSIG_SAME_TAG) return { form: "same" };
    return null;
  } catch {
    // A Uint8Array whose own properties were redefined to throw, or whose buffer was detached mid-read: not an area.
    return null;
  }
}
