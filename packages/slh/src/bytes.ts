// The byte check of every csd-slh entry point: noble's isBytes, which also takes a Uint8Array made in another realm
// (an iframe, a vm context), where `instanceof Uint8Array` is false.
import { isBytes } from "@noble/hashes/utils.js";

export { isBytes };

/** True for a Uint8Array of exactly `n` bytes, from any realm. */
export const isBytesOf = (b: unknown, n: number): b is Uint8Array => isBytes(b) && b.length === n;
