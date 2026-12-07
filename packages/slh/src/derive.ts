// The derivation of SLH-DSA-SHA2-128s keys from a wallet's 64-byte BIP-39 seed, frozen on 2026-12-07. Stage 1 makes a
// 32-byte secret per key slot by HKDF-SHA512; stage 2 turns a 32-byte secret into the 48 bytes key generation takes by
// upstream Doorway's HKDF-SHA256, unchanged, so a secret moved between the two wallets is the same key in both. Once a
// key record commits to a key made here, these bytes can never change for that address: the vectors and the refusals
// in test/derive.test.ts are the function.
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256, sha512 } from "@noble/hashes/sha2.js";
import { utf8ToBytes } from "@inversealtruism/csd-codec";
import { slhKeygen, SLH_SEED_BYTES, type SlhKeyPair } from "./sign.js";

/** Kind 1 makes the new-form address of an index of this seed, hash160(0x01 || pub), at generation 0 only. */
export const KIND_NEW_ADDRESS = 1;
/** Kind 2 is every key an existing address gets: the binding of an old-form address however the wallet holds it, and
 *  every later change of key of any address. Its inputs are the seed, the address that authors the record and the
 *  generation, which counts the address's kind-2 keys under this seed from 0. */
export const KIND_ADDRESS = 2;

/** Which key of a seed: the new address of `index`, or generation `generation` of an existing 20-byte address. */
export type KeySlot =
  | { readonly kind: typeof KIND_NEW_ADDRESS; readonly index: number }
  | { readonly kind: typeof KIND_ADDRESS; readonly address: Uint8Array; readonly generation: number };

const SEED_BYTES = 64;
const SECRET_BYTES = 32;
const ADDRESS_BYTES = 20;
// No other length is ever derived under this salt: a different length or scheme takes a new salt.
const SALT_SECRET = utf8ToBytes("csd.secret/v1");
const SALT_SIGN = utf8ToBytes("csd.sign");
const INFO_SIGN = utf8ToBytes("csd.sign/v1 slh-dsa-sha2-128s");

const isBytes = (b: unknown, n: number): b is Uint8Array => b instanceof Uint8Array && b.length === n;
const isU32 = (x: unknown): x is number => typeof x === "number" && Number.isInteger(x) && x >= 0 && x <= 0xffff_ffff;
const be32 = (out: Uint8Array, at: number, x: number): void => new DataView(out.buffer, out.byteOffset).setUint32(at, x, false);

/** The info of stage 1: kind || be32(index) || be32(generation) || address (kind 2 only). Throws on every input the
 *  frozen function refuses: a kind other than 1 or 2; kind 1 with an address or a generation other than 0; kind 2
 *  without a 20-byte address or with an index other than 0; an index or generation that is not an integer from 0 to
 *  2^32 - 1. */
function slotInfo(slot: KeySlot): Uint8Array {
  if (typeof slot !== "object" || slot === null) throw new Error("deriveSecret: the slot must be an object");
  const s = slot as { kind?: unknown; index?: unknown; generation?: unknown; address?: unknown };
  let index: unknown, generation: unknown, address: Uint8Array | null;
  if (s.kind === KIND_NEW_ADDRESS) {
    if (s.address !== undefined && s.address !== null) throw new Error("deriveSecret: kind 1 takes no address");
    index = s.index;
    generation = s.generation === undefined ? 0 : s.generation;
    if (isU32(generation) && generation !== 0) throw new Error("deriveSecret: kind 1 takes generation 0 only");
    address = null;
  } else if (s.kind === KIND_ADDRESS) {
    if (!isBytes(s.address, ADDRESS_BYTES)) throw new Error(`deriveSecret: kind 2 takes a ${ADDRESS_BYTES}-byte address`);
    index = s.index === undefined ? 0 : s.index;
    if (isU32(index) && index !== 0) throw new Error("deriveSecret: kind 2 takes index 0");
    generation = s.generation;
    address = s.address;
  } else {
    throw new Error("deriveSecret: the kind must be 1 or 2");
  }
  if (!isU32(index)) throw new Error("deriveSecret: the index must be an integer from 0 to 2^32 - 1");
  if (!isU32(generation)) throw new Error("deriveSecret: the generation must be an integer from 0 to 2^32 - 1");
  const info = new Uint8Array(9 + (address === null ? 0 : ADDRESS_BYTES));
  info[0] = s.kind;
  be32(info, 1, index);
  be32(info, 5, generation);
  if (address !== null) info.set(address, 9);
  return info;
}

/** Stage 1: the 32-byte secret of `slot`, HKDF-SHA512(ikm = seed64, salt = "csd.secret/v1", info, 32). `seed64` is the
 *  BIP-39 seed of the canonical mnemonic. Throws on a seed other than 64 bytes and on every slot slotInfo refuses. */
export function deriveSecret(seed64: Uint8Array, slot: KeySlot): Uint8Array {
  if (!isBytes(seed64, SEED_BYTES)) throw new Error(`deriveSecret: the seed must be ${SEED_BYTES} bytes`);
  return hkdf(sha512, seed64, SALT_SECRET, slotInfo(slot), SECRET_BYTES);
}

/** Stage 2, upstream Doorway's: the 48 bytes of key generation from a 32-byte secret, HKDF-SHA256(ikm = secret32,
 *  salt = "csd.sign", info = "csd.sign/v1 slh-dsa-sha2-128s", 48). Throws on a secret other than 32 bytes. */
export function signingSeed(secret32: Uint8Array): Uint8Array {
  if (!isBytes(secret32, SECRET_BYTES)) throw new Error(`signingSeed: the secret must be ${SECRET_BYTES} bytes`);
  return hkdf(sha256, secret32, SALT_SIGN, INFO_SIGN, SLH_SEED_BYTES);
}

/** The key pair of `slot`: slhKeygen(signingSeed(deriveSecret(seed64, slot))). The intermediate secret and seed are
 *  overwritten before return, best effort (JavaScript may hold other copies). */
export function deriveKey(seed64: Uint8Array, slot: KeySlot): SlhKeyPair {
  const secret = deriveSecret(seed64, slot);
  const seed48 = signingSeed(secret);
  try {
    return slhKeygen(seed48);
  } finally {
    secret.fill(0);
    seed48.fill(0);
  }
}
