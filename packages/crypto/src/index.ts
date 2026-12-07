// @inversealtruism/csd-crypto: Compute Substrate crypto primitives. Thin, debuggable wrappers over @noble.
//   address  = hash160(compressed pubkey)  (raw 20-byte hash160, 0x-hex; no base58/bech32)
//   sign     = secp256k1 ECDSA, RFC6979 deterministic, LOW-S enforced, compact 64-byte
// (Matches consensus crypto/mod.rs + the proven csdcore.ts.)
import { secp256k1 } from "@noble/curves/secp256k1";
import { ripemd160 } from "@noble/hashes/ripemd160";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex, concatBytes, randomBytes } from "@noble/hashes/utils";
import {
  hb, hx, isCoinbaseInput, isHeight, isNewSigArea, isPqHeight, KEY_COMMIT_TAG, SCRIPTSIG_NEW_TAG, serialize, sighash, SLH_PUB_BYTES, strip0x, taggedHash,
  txid, type Tx,
} from "@inversealtruism/csd-codec";

/** hash160(x) = ripemd160(sha256(x)) → 0x-hex (20 bytes). */
export function hash160(bytes: Uint8Array): string { return hx(ripemd160(sha256(bytes))); }

export function pubFromPriv(priv: string): string { return hx(secp256k1.getPublicKey(hb(priv), true)); }
export function addrFromPub(pub33: string): string { return hash160(hb(pub33)); }
export function addrFromPriv(priv: string): string { return hash160(secp256k1.getPublicKey(hb(priv), true)); }

/** A valid 0x..40-hex CSD address (raw hash160). */
export const ADDR_RE = /^0x[0-9a-fA-F]{40}$/;
export function isValidAddr(a: string): boolean { return ADDR_RE.test(a); }

// The node's address text parser (compute-substrate src/api/mod.rs parse_addr20): str::trim, one lowercase "0x"
// stripped, hex digits of either case, exactly 20 bytes. str::trim strips Unicode White_Space, which JS
// String#trim does not match (it strips U+FEFF and keeps U+0085).
const RUST_WS = /[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/;
const rustTrim = (s: string): string => {
  let a = 0, b = s.length;
  while (a < b && RUST_WS.test(s.charAt(a))) a++;
  while (b > a && RUST_WS.test(s.charAt(b - 1))) b--;
  return s.slice(a, b);
};
const HEX40 = /^[0-9a-fA-F]{40}$/;

/** The address a script_pubkey pays (every CSD script_pubkey is the payee's 20-byte hash160), in the canonical
 *  lowercase 0x form; null for anything the node's address parser rejects. */
export function addrFromScriptPubkey(spk: unknown): string | null {
  if (typeof spk !== "string") return null;
  const t = rustTrim(spk);
  const h = t.startsWith("0x") ? t.slice(2) : t;
  return HEX40.test(h) ? "0x" + h.toLowerCase() : null;
}

export function isValidPriv(h: string): boolean {
  try { const b = hb(h); return b.length === 32 && secp256k1.utils.isValidPrivateKey(b); } catch { return false; }
}

export function keygen(): { priv: string; pub: string; addr: string } {
  const k = secp256k1.utils.randomPrivateKey();
  const priv = hx(k);
  return { priv, pub: pubFromPriv(priv), addr: addrFromPriv(priv) };
}

export const randomNonce = (): string => bytesToHex(randomBytes(32));

/** Sign a 32-byte digest (e.g. a sighash). RFC6979 + LOW-S; returns compact 64-byte sig + pub33. */
export function signDigest(digestHex: string, priv: string): { sig64: string; pub33: string } {
  const d = hb(digestHex);
  // The Rust node's Message::from_digest_slice requires EXACTLY 32 bytes; noble would silently
  // pad/truncate, a latent cross-impl divergence. Enforce it here (audit L14).
  if (d.length !== 32) throw new Error(`signDigest: digest must be exactly 32 bytes, got ${d.length}`);
  const sig = secp256k1.sign(d, hb(priv), { lowS: true });
  return { sig64: hx(sig.toCompactRawBytes()), pub33: pubFromPriv(priv) };
}

/** Verify a compact-64 LOW-S signature over a digest under the node's rule (crypto/mod.rs verify_sig): the 64 bytes
 *  are read as r || s only, never as DER. Rejects high-S (malleability). */
export function verifyDigest(sig64: string, pub33: string, digestHex: string): boolean {
  // Whole body fail-closed: hb() throws on malformed hex, so an attacker-supplied bad sig/pubkey/digest
  // must return false, not throw (it is reachable unauthenticated via verifySiwc; audit M1). Also enforce the
  // exact 32-byte digest length (L14).
  try {
    const s = hb(sig64), p = hb(pub33), d = hb(digestHex);
    if (s.length !== 64 || p.length !== 33 || d.length !== 32) return false;
    if (secp256k1.Signature.fromCompact(s).hasHighS()) return false;
    // Without a format noble tries DER first, and 64 bytes can be both (csd-vectors SIG_VECTORS).
    return secp256k1.verify(s, d, p, { lowS: true, format: "compact" });
  } catch { return false; }
}

/** p2pkh scriptSig = 0x40 ‖ sig64 ‖ 0x21 ‖ pub33 (the 99-byte spend script). */
export function buildScriptSig(sig64: string, pub33: string): string {
  return "0x40" + strip0x(sig64) + "21" + strip0x(pub33);
}

// ── scriptSig parsing (Plan 56 item 18: the SDK gap that made three consumers re-roll this) ──
// TWO exports with DELIBERATELY distinct contracts. Do not "unify" them:
//   parseScriptSig / signerAddrFromScriptSig: STRUCTURAL, the scanner contract.
//     Attribution-compatible with the copies it replaces (cairn chainscan.ts + csd-indexer
//     decode.ts; one documented strictness, see the sig-regex note below): length >= 198 hex
//     chars, TRAILING BYTES TOLERATED, no signature verification. Scanners attribute txs the node
//     has already consensus-validated, so a sig check there is redundant CPU with new failure
//     modes; changing tolerance would silently change historical attribution (the full-chain
//     differential in conformance/ pins zero deltas before any consumer swap).
//   recoverSigner: STRICT: EXACT length AND the signature must verify against the caller-supplied
//     digest. It proves that some key signed that digest, not who authored the tx: authorOf below.

export interface ParsedScriptSig { sig64: string; pub33: string }

/** Structural parse of a CSD_SIG_V1 scriptSig (scanner contract; see block comment above).
 *  null on malformation. Trailing bytes beyond the 99-byte script are tolerated by design. */
export function parseScriptSig(scriptSig: string | null | undefined): ParsedScriptSig | null {
  if (typeof scriptSig !== "string") return null;
  const h = strip0x(scriptSig).toLowerCase();
  if (h.length < 2 + 128 + 2 + 66) return null;
  if (h.slice(0, 2) !== "40") return null;          // 0x40 = 64-byte sig follows
  if (h.slice(130, 132) !== "21") return null;      // 0x21 = 33-byte pubkey follows
  const sig = h.slice(2, 130), pub = h.slice(132, 198);
  // One deliberate strictness over the replaced copies: the sig region is hex-validated too (the
  // old scanners never read those bytes, so garbage there still attributed). Unreachable via node
  // RPC (script_sig is bytes, always hex-encoded) and proven delta-free over the full live chain
  // (conformance/scriptsig-differential.mjs); required so the returned sig64 is always safe to
  // hand to verifyDigest and friends.
  if (!/^[0-9a-f]{128}$/.test(sig) || !/^[0-9a-f]{66}$/.test(pub)) return null;
  return { sig64: "0x" + sig, pub33: "0x" + pub };
}

/** The signer's addr20 (hash160 of the embedded pubkey) under the SCANNER contract.
 *  Drop-in for the deriveAddr copies in cairn/chainscan.ts and csd-indexer/decode.ts. */
export function signerAddrFromScriptSig(scriptSig: string | null | undefined): string | null {
  const p = parseScriptSig(scriptSig);
  if (!p) return null;
  try { return hash160(hb(p.pub33)); } catch { return null; }
}

/** Recover + AUTHENTICATE the signer under the STRICT wallet contract: exact 99-byte script and
 *  the signature must verify against `digestHex` (e.g. sighash(tx)). null on any malformation,
 *  trailing bytes, or bad signature. Mirrors cairn-wallet namespv's recoverSigner. */
export function recoverSigner(scriptSig: string | null | undefined, digestHex: string): string | null {
  if (typeof scriptSig !== "string") return null;
  const h = strip0x(scriptSig).toLowerCase();
  if (h.length !== 198) return null;
  const p = parseScriptSig(h);
  if (!p) return null;
  try {
    if (!verifyDigest(p.sig64, p.pub33, digestHex)) return null;
    return addrFromPub(p.pub33).toLowerCase();
  } catch { return null; }
}

/**
 * The author of a mined tx: the owner of the coin its first input spends, returned only when the first input's
 * scriptSig is a valid signature over sighash(tx) by that owner's key; null otherwise. The txid and sighash strip
 * every scriptSig, so a body served with another key's valid signature still matches its merkle root; the node
 * accepts the input only when hash160(pubkey) equals the spent output's script_pubkey, so the coin owner is the
 * author. `prevoutScriptPubkey` must be read from the source tx after recomputing its txid (the txid commits it).
 * @deprecated Use `recordAuthor`, which checks the source transaction itself and applies the rule from the fork height.
 */
export function authorOf(tx: Tx, prevoutScriptPubkey: string | null | undefined): string | null {
  const in0 = tx.inputs?.[0];
  if (!in0) return null;
  const owner = addrFromScriptPubkey(prevoutScriptPubkey);
  if (!owner) return null;
  let digest: string;
  try { digest = sighash(tx); } catch { return null; }   // a tx the codec cannot encode has no signer
  return recoverSigner(in0.scriptSig, digest) === owner ? owner : null;
}

/** Where a record is read: its block's height, and H, the height from which a new-form input 0 makes the coin's owner
 *  the author on its own (null while no height is named). */
export interface AuthorAt { readonly height: number; readonly pqHeight: number | null }

const TXID = /^0x[0-9a-f]{64}$/;

/**
 * The author of a mined record: the owner of the coin its first input spends. `sourceTx` is the transaction that
 * created that coin; its txid is recomputed here and must be input 0's prevTxid, written as the codec writes a txid
 * (0x and lowercase hex). Below `at.pqHeight`, or while it is null, the owner is returned only when input 0 carries the
 * owner's signature over sighash(tx) in the 99-byte form, which is authorOf's rule, with two differences, both on
 * bodies no node serves: the whole transaction must encode, so a later input whose scriptSig is not hex gives no
 * author (authorOf hashes the stripped transaction and does not read it); and input 0's prevTxid in another spelling
 * (upper case, no 0x) gives no author, where authorOf, given the coin's script_pubkey, never reads it. From
 * `at.pqHeight` an input 0 in the new form's shape (csd-codec isNewSigArea) gives the owner without reading its key or
 * signature, which the node checked against the address's key record; every other input 0, the 99-byte form among
 * them, is checked as below H at every height. So an H named too low credits an author without a signature check only
 * on a record with a new-form area, which below the real H no node accepts. Valid areas lose nothing: below H a node
 * takes only the 99-byte form, and from H an old-form area is valid only for an unbound address, under its own
 * signature. The bytes of a new-form area are the block's when csd-light's bindBlockTxs checks the coinbase's
 * signature root, given H. null, never a throw, on a
 * coinbase or missing input 0, a malformed outpoint, a tx that does not encode, a source whose txid cannot be
 * computed or is not input 0's prevTxid, an output index past its outputs, a height that is not a non-negative
 * safe integer, or an H that is neither null nor a height above 0 (csd-codec isPqHeight).
 */
export function recordAuthor(tx: Tx, sourceTx: Tx | null | undefined, at: AuthorAt): string | null {
  if (!isHeight(at?.height) || !isPqHeight(at.pqHeight)) return null;
  const in0 = tx?.inputs?.[0];
  if (!in0) return null;
  // Explicit form of the txid check below: no source hashes to the coinbase's zero txid.
  if (isCoinbaseInput(in0)) return null;
  // Explicit form of the encode and txid checks below: only 0x and 64 lowercase hex digits can equal a recomputed txid.
  if (typeof in0.prevTxid !== "string" || !TXID.test(in0.prevTxid)) return null;
  // Explicit form of the encode check below: serialize refuses a vout outside [0, 2^32 - 1].
  if (!Number.isSafeInteger(in0.vout) || in0.vout < 0 || in0.vout > 0xffff_ffff) return null;
  if (!sourceTx) return null;
  let sourceId: string;
  try {
    serialize(tx);
    sourceId = txid(sourceTx);
  } catch { return null; }   // a tx the codec cannot encode, or a source whose txid it cannot compute, has no author
  if (sourceId !== in0.prevTxid) return null;
  const spk = sourceTx.outputs[in0.vout]?.scriptPubkey;
  const owner = addrFromScriptPubkey(spk);
  if (!owner) return null;
  if (at.pqHeight !== null && at.height >= at.pqHeight && isNewSigArea(hb(in0.scriptSig))) return owner;
  return authorOf(tx, spk);
}

const PUB32 = new RegExp(`^0x[0-9a-f]{${2 * SLH_PUB_BYTES}}$`);
// The preimage of a new address and of a key record's commitment: SCRIPTSIG_NEW_TAG then the 32-byte SLH-DSA key. A
// compressed secp256k1 key is also 33 bytes but begins 0x02 or 0x03, so an old and a new address never share one.
const taggedPub = (pub32: string): Uint8Array => {
  if (typeof pub32 !== "string" || !PUB32.test(pub32)) throw new Error(`an SLH-DSA public key is 0x and ${2 * SLH_PUB_BYTES} lower-case hex digits`);
  return concatBytes(Uint8Array.of(SCRIPTSIG_NEW_TAG), hb(pub32));
};

/** The commitment a key record carries for an SLH-DSA-SHA2-128s public key: taggedHash(KEY_COMMIT_TAG, 0x01 || pub32).
 *  Throws unless `pub32` is 0x and 64 lower-case hex digits. */
export function keyCommitment(pub32: string): string { return hx(taggedHash(KEY_COMMIT_TAG, taggedPub(pub32))); }

/** The address of an SLH-DSA-SHA2-128s public key with no key record: hash160(0x01 || pub32). Throws unless `pub32` is
 *  0x and 64 lower-case hex digits. */
export function newAddress(pub32: string): string { return hash160(taggedPub(pub32)); }
