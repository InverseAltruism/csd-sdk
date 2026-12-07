// Byte/hex helpers shared by the codec. Zero Buffer, MV3/browser-safe.
import { bytesToHex, hexToBytes, concatBytes, utf8ToBytes } from "@noble/hashes/utils";
import { sha256 } from "@noble/hashes/sha256";

export { bytesToHex, hexToBytes, concatBytes, utf8ToBytes };

// The getters of %TypedArray%.prototype read a view's internal slots: they answer the same for a Uint8Array made in
// another realm (an iframe, a vm context), where `instanceof Uint8Array` is false, and an object's own properties
// (`constructor`, `length`) cannot change their answer.
const typedArrayProto = Object.getPrototypeOf(Uint8Array.prototype) as object;
const tagOf = Object.getOwnPropertyDescriptor(typedArrayProto, Symbol.toStringTag)!.get!;
const lengthOf = Object.getOwnPropertyDescriptor(typedArrayProto, "length")!.get!;

/** True for a Uint8Array from any realm, a subclass such as Buffer included; false for every other value, including
 *  other typed arrays and DataViews whatever their properties say. Never throws. */
export const isBytes = (b: unknown): b is Uint8Array => tagOf.call(b) === "Uint8Array";
/** True for a Uint8Array (as isBytes) of exactly `n` bytes. Never throws. */
export const isBytesOf = (b: unknown, n: number): b is Uint8Array => isBytes(b) && lengthOf.call(b) === n;

export const strip0x = (h: string): string => (h.startsWith("0x") ? h.slice(2) : h);
export const hb = (h: string): Uint8Array => hexToBytes(strip0x(h));
export const hx = (b: Uint8Array): string => "0x" + bytesToHex(b);
export const sha256d = (b: Uint8Array): Uint8Array => sha256(sha256(b));

export function u32(n: number): Uint8Array {
  // REJECT out-of-range like u64() does (symmetry the consensus encoder must keep): `n >>> 0`
  // silently wraps, so `version = 2^32+1` would sign as `1`, and crucially `vout = -1` would wrap
  // to 0xffffffff — the coinbase sentinel — making stripped-tx mis-classify the input. A real
  // coinbase passes vout = 4294967295 explicitly (a valid u32), so [0, 2^32) stays accepted.
  if (!Number.isSafeInteger(n) || n < 0 || n > 0xffff_ffff) {
    throw new Error(`u32: value ${n} out of range [0, 2^32)`);
  }
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, true);
  return b;
}
export function u64(n: number | bigint): Uint8Array {
  // REJECT inputs that can't be encoded faithfully. A `number` ≥ 2^53 has already lost precision
  // (so two different intended amounts could sign to identical bytes), and a negative would wrap
  // to a huge u64. CSD supply (~1e17 sats) exceeds 2^53, so callers MUST pass amounts in that
  // range as bigint. This guards the consensus primitive itself, not just the tx-builder layer.
  let v: bigint;
  if (typeof n === "bigint") {
    v = n;
  } else {
    if (!Number.isSafeInteger(n)) {
      throw new Error(`u64: unsafe number ${n} — pass values ≥ 2^53 (or negatives) as bigint`);
    }
    v = BigInt(n);
  }
  if (v < 0n || v > 0xffff_ffff_ffff_ffffn) {
    throw new Error(`u64: value ${v} out of range [0, 2^64)`);
  }
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, v, true);
  return b;
}
export const lenBytes = (b: Uint8Array): Uint8Array => concatBytes(u64(b.length), b);

/** True iff `s` is well-formed UTF-16 (no unpaired surrogate), i.e. iff it has a UTF-8 encoding. */
export function isWellFormedUtf16(s: string): boolean {
  const wf = (String.prototype as { isWellFormed?: (this: string) => boolean }).isWellFormed;
  if (typeof wf === "function") return wf.call(s);
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {                 // high surrogate: must be followed by a low one
      const n = s.charCodeAt(i + 1);
      if (!(n >= 0xdc00 && n <= 0xdfff)) return false;
      i++;
    } else if (c >= 0xdc00 && c <= 0xdfff) {          // lone low surrogate
      return false;
    }
  }
  return true;
}

// Rust's char::is_whitespace, the Unicode White_Space property. JS String#trim strips another set: it strips U+FEFF,
// which is not White_Space, and keeps U+0085, which is.
const RUST_WS = /[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/;

/** `s` without leading and trailing Unicode White_Space, as the node's str::trim gives it. */
export const rustTrim = (s: string): string => {
  let a = 0, b = s.length;
  while (a < b && RUST_WS.test(s.charAt(a))) a++;
  while (b > a && RUST_WS.test(s.charAt(b - 1))) b--;
  return s.slice(a, b);
};

/** UTF-8 bytes of `s`; throws on an unpaired surrogate, which `utf8ToBytes` would map to U+FFFD (so two
 *  different strings would encode alike) and Python's `str.encode("utf-8")` refuses. */
export function utf8Strict(s: string, field: string): Uint8Array {
  if (!isWellFormedUtf16(s)) throw new Error(`${field} must not contain an unpaired surrogate`);
  return utf8ToBytes(s);
}

// Fixed-width field decode that REJECTS a wrong byte length (consensus uses [u8;32]/[u8;20]
// and rejects anything else) — so a raw-tx builder can't silently truncate a field and sign
// bytes the caller didn't intend.
export function hbFixed(h: string, n: number): Uint8Array {
  const b = hb(h);
  if (b.length !== n) throw new Error(`expected a ${n}-byte (0x…${n * 2}-hex) field, got ${b.length} bytes`);
  return b;
}
