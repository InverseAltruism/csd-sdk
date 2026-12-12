// Signers: the curve signer of a key, a supplied TxSigner read once, and the lengths of the areas a signer writes.
import { type Tx, txid, sighash, SCRIPTSIG_OLD_BYTES } from "@inversealtruism/csd-codec";
import { addrFromPriv, addrFromScriptPubkey, signDigest, buildScriptSig, isValidAddr } from "@inversealtruism/csd-crypto";
import { type NodeTxJson, txToNodeJson } from "./wire.js";

export interface Signed { tx: Tx; txid: string; sighash: string; nodeJson: NodeTxJson }

/**
 * What signs a transaction for one address. `addr` is the address whose coins a builder spends and to which it pays
 * change: an input, never derived from a key, since a bound address signs with a key that does not hash to it.
 * `signInputs` gets sighash(tx) as 0x hex and the number of inputs, every one a coin of `addr`, and returns each
 * input's signature area as 0x hex, in input order. csd-slh's slhTxSigner is the post-quantum one. The Verified
 * builders take a signer and check every coin's owner against `addr` by their verifier; signTx takes the caller's word.
 */
export interface TxSigner {
  readonly addr: string;
  signInputs(digest: string, inputs: number): readonly string[];
  /** The byte lengths of the areas it writes, on the first input and on every later one, where they are fixed
   *  (csd-slh's: 7,889 and 1). A builder computing a fee from H reads them; a signer that names none is asked once. */
  readonly areaBytes?: readonly [number, number];
}

/** The signer of a 32-byte secp256k1 key: its own address, and the same 99-byte area (signature and key) on every
 *  input. Throws on a key that is not a valid secp256k1 secret. */
export function curveSigner(priv: string): TxSigner {
  return {
    addr: addrFromPriv(priv),
    areaBytes: [SCRIPTSIG_OLD_BYTES, SCRIPTSIG_OLD_BYTES],
    signInputs(digest, inputs) {
      const { sig64, pub33 } = signDigest(digest, priv);
      const ss = buildScriptSig(sig64, pub33);
      return Array.from({ length: inputs }, () => ss);
    },
  };
}

const AREA_HEX = /^0x(?:[0-9a-fA-F]{2})*$/;

/** Sign an already-constructed tx with `key`: a secp256k1 key (the curve signer) or a TxSigner. One sighash signs every
 *  input (CSD blanks every input). It signs the caller's whole transaction as given, its locktime and payload
 *  included, so a key holder does not pass it a transaction another party assembled; the builders write the locktime
 *  themselves (0, or K for a key record). Throws when the signer does, or returns anything but one 0x-hex area per
 *  input. */
export function signTx(tx: Tx, key: string | TxSigner): Signed {
  const signer = typeof key === "string" ? curveSigner(key) : key;
  const sh = sighash(tx);
  const areas: unknown = signer.signInputs(sh, tx.inputs.length);
  if (!Array.isArray(areas) || areas.length !== tx.inputs.length || !areas.every((a) => typeof a === "string" && AREA_HEX.test(a)))
    throw new Error(`the signer must return one 0x-hex signature area for each of the ${tx.inputs.length} inputs`);
  const signed: Tx = { ...tx, inputs: tx.inputs.map((i, n) => ({ ...i, scriptSig: areas[n] as string })) };
  return { tx: signed, txid: txid(signed), sighash: sh, nodeJson: txToNodeJson(signed) };
}

/** Who signs a Verified builder's transaction: `priv`, a 32-byte secp256k1 key whose curve signer is the default, or `signer`.
 *  Exactly one of the two. */
export type SignWith = { priv: string; signer?: undefined } | { signer: TxSigner; priv?: undefined };

/** The signer a builder uses and the owner it requires of every coin, or why there is none. A supplied signer's coins
 *  must pay its own address (canonical); the curve key of `priv` requires none, as the node checks its coins against
 *  that key. A bad `priv` throws here, as addrFromPriv always has. */
export function signerOf(p: SignWith): { signer: TxSigner; owner: string | undefined; areaBytes?: unknown } | { error: string } {
  const { priv, signer } = p as { priv?: unknown; signer?: unknown };
  if (priv !== undefined && signer !== undefined) return { error: "pass priv or signer, not both" };
  if (signer === undefined) {
    if (typeof priv !== "string") return { error: "a builder needs priv (a secp256k1 key) or signer" };
    const curve = curveSigner(priv);
    return { signer: curve, owner: undefined, areaBytes: curve.areaBytes };
  }
  const s = signer as Partial<TxSigner> | null;
  const sign = s?.signInputs, addr = s?.addr, areaBytes: unknown = s?.areaBytes;
  if (typeof sign !== "function") return { error: "signer.signInputs must be a function" };
  const owner = typeof addr === "string" && isValidAddr(addr) ? addrFromScriptPubkey(addr) : null;
  if (typeof addr !== "string" || owner === null) return { error: "signer.addr must be a 0x… 20-byte address" };
  // `p.signer`, its `signInputs`, its `addr` and its `areaBytes` are read here once: the coins' owners are checked
  // against `owner`, the change is paid to `addr` and the signer's method runs with its own object as `this`, whatever
  // any of them reads later.
  return { signer: { addr, signInputs: (digest, inputs) => sign.call(s, digest, inputs) }, owner, areaBytes };
}

const DRY_DIGEST = `0x${"00".repeat(32)}`;

const isLength = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

/** The signature areas' lengths a signer writes, on a first input and on a later one: the ones it names
 *  (TxSigner.areaBytes), else measured once by asking it for two areas over a digest of zeros, which signs no
 *  transaction. */
export function areasOf(so: { signer: TxSigner; areaBytes?: unknown }): readonly [number, number] | { error: string } {
  if (so.areaBytes !== undefined) {
    const a = so.areaBytes;
    if (!Array.isArray(a) || a.length !== 2 || !isLength(a[0]) || !isLength(a[1])) return { error: "signer.areaBytes must be two byte lengths, the first input's and a later one's" };
    return [a[0], a[1]];
  }
  let a: unknown;
  try { a = so.signer.signInputs(DRY_DIGEST, 2); }
  catch (e) { return { error: `no transaction was signed: the signer failed to give its areas' lengths (${e instanceof Error ? e.message : String(e)})` }; }
  if (!Array.isArray(a) || a.length !== 2 || !a.every((x) => typeof x === "string" && AREA_HEX.test(x)))
    return { error: "the signer must return one 0x-hex signature area for each of the 2 inputs asked for its areas' lengths" };
  return [(a[0].length - 2) / 2, (a[1].length - 2) / 2];
}
