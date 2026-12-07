// SLH-DSA-SHA2-128s keys and transaction signatures as the node makes and checks them (crypto/mod.rs
// slh_keypair_from_seed, sign_slh_digest, verify_slh_digest): FIPS 205 pure signing under SLH_TX_CONTEXT over the
// 32-byte sighash; and sign-in signatures under SLH_SIGNIN_CONTEXT over csd-siwc's 32-byte digest, which no node reads. The library's top-level sign and verify are the pure interface; its `.internal` and `.prehash`
// surfaces are the two modes the node refuses, and nothing here calls them.
import { slh_dsa_sha2_128s as slh } from "@noble/post-quantum/slh-dsa.js";
import { SLH_PUB_BYTES, SLH_SIG_BYTES, SLH_SIGNIN_CONTEXT, SLH_TX_CONTEXT, isBytesOf, utf8ToBytes } from "@inversealtruism/csd-codec";

/** The 48 bytes a key is made from: SK.seed, SK.prf and PK.seed, 16 bytes each, in that order. */
export const SLH_SEED_BYTES = 48;
/** The secret key: SK.seed, SK.prf, then the 32-byte public key (PK.seed, PK.root). */
export const SLH_SECRET_BYTES = 64;
const DIGEST_BYTES = 32;

const TX_CONTEXT = utf8ToBytes(SLH_TX_CONTEXT);
const SIGNIN_CONTEXT = utf8ToBytes(SLH_SIGNIN_CONTEXT);

export interface SlhKeyPair { publicKey: Uint8Array; secretKey: Uint8Array }

/** The key pair FIPS 205 derives from 48 bytes. Throws on anything but 48 bytes (the library would make a random key
 *  from a missing seed). */
export function slhKeygen(seed48: Uint8Array): SlhKeyPair {
  if (!isBytesOf(seed48, SLH_SEED_BYTES)) throw new Error(`slhKeygen: the seed must be ${SLH_SEED_BYTES} bytes`);
  const { publicKey, secretKey } = slh.keygen(seed48);
  return { publicKey, secretKey };
}

/** FIPS 205 pure signing (the external interface, not pre-hashed) of `msg` under `context`. `rnd` is opt_rand:
 *  undefined for fresh randomness (hedged), false for the deterministic variant, or the library's 16 bytes. The one
 *  call into the library's signer: the fixed-context wrappers below and the NIST known answers both go through it, so
 *  a change of mode or context shows in test/acvp.test.ts. Not exported from the package root. */
export function signPure(msg: Uint8Array, secretKey: Uint8Array, context: Uint8Array, rnd?: Uint8Array | false): Uint8Array {
  return rnd === undefined ? slh.sign(msg, secretKey, { context }) : slh.sign(msg, secretKey, { context, extraEntropy: rnd });
}

/** FIPS 205 pure verification of `sig` over `msg` under `context` by `pub`. The one call into the library's verifier.
 *  Not exported from the package root. */
export function verifyPure(sig: Uint8Array, msg: Uint8Array, pub: Uint8Array, context: Uint8Array): boolean {
  return slh.verify(sig, msg, pub, { context });
}

// Every signature is checked before it is returned: under the same context, by the public key that ends the secret
// key (FIPS 205: SK.seed, SK.prf, PK.seed, PK.root). A signature that does not verify is never given out.
function signUnder(digest: Uint8Array, secretKey: Uint8Array, context: Uint8Array, deterministic: boolean, who: string): Uint8Array {
  // The library signs a message of any length; the node's message is the 32-byte sighash and nothing else, and a
  // sign-in's is the 32-byte csd-siwc digest.
  if (!isBytesOf(digest, DIGEST_BYTES)) throw new Error(`${who}: the digest must be ${DIGEST_BYTES} bytes`);
  if (!isBytesOf(secretKey, SLH_SECRET_BYTES)) throw new Error(`${who}: the secret key must be ${SLH_SECRET_BYTES} bytes`);
  const sig = signPure(digest, secretKey, context, deterministic ? false : undefined);
  if (!verifyUnder(digest, sig, secretKey.subarray(SLH_SECRET_BYTES - SLH_PUB_BYTES), context)) {
    throw new Error(`${who}: the signature did not verify under the key; none is returned`);
  }
  return sig;
}

/** False, never a throw, for a wrong length or type of any argument and for any throw of the library. */
function verifyUnder(digest32: Uint8Array, sig: Uint8Array, pub32: Uint8Array, context: Uint8Array): boolean {
  try {
    if (!isBytesOf(digest32, DIGEST_BYTES) || !isBytesOf(sig, SLH_SIG_BYTES) || !isBytesOf(pub32, SLH_PUB_BYTES)) return false;
    return verifyPure(sig, digest32, pub32, context);
  } catch {
    return false;
  }
}

/** A transaction signature (SLH_SIG_BYTES) over `digest = sighash(tx)`, hedged: fresh randomness in every call, and
 *  checked under the key before it is returned. Throws on a digest other than 32 bytes, a secret key other than
 *  SLH_SECRET_BYTES, or a signature that does not verify. */
export function signTxDigest(digest32: Uint8Array, secretKey64: Uint8Array): Uint8Array {
  return signUnder(digest32, secretKey64, TX_CONTEXT, false, "signTxDigest");
}

/** FIPS 205's deterministic variant, for known-answer tests only; the package root does not export it. */
export function signTxDigestDeterministic(digest32: Uint8Array, secretKey64: Uint8Array): Uint8Array {
  return signUnder(digest32, secretKey64, TX_CONTEXT, true, "signTxDigestDeterministic");
}

/** The node's verdict on a transaction signature: true only for a pure FIPS 205 signature under SLH_TX_CONTEXT over
 *  this 32-byte digest by this key. False, without a throw, for a wrong length or type of any argument. */
export function verifyTxDigest(digest32: Uint8Array, sig: Uint8Array, pub32: Uint8Array): boolean {
  return verifyUnder(digest32, sig, pub32, TX_CONTEXT);
}

/** A sign-in signature (SLH_SIG_BYTES) over the 32-byte csd-siwc digest of the message (siwcDigest), pure FIPS 205
 *  under SLH_SIGNIN_CONTEXT, hedged. The context differs from the transaction context, so a sign-in signature is never
 *  a transaction signature and a transaction signature never a sign-in. Throws as signTxDigest does. */
export function signSignInDigest(digest32: Uint8Array, secretKey64: Uint8Array): Uint8Array {
  return signUnder(digest32, secretKey64, SIGNIN_CONTEXT, false, "signSignInDigest");
}

/** True only for a pure FIPS 205 signature under SLH_SIGNIN_CONTEXT over this 32-byte digest by this key; false,
 *  without a throw, for a transaction signature, another mode, a flipped bit or a wrong length or type. The verifier
 *  csd-siwc verifySiwcWithKeyRecord takes. */
export function verifySignInDigest(digest32: Uint8Array, sig: Uint8Array, pub32: Uint8Array): boolean {
  return verifyUnder(digest32, sig, pub32, SIGNIN_CONTEXT);
}
