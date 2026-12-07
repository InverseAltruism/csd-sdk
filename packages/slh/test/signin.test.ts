// Sign-in with the new key: csd-slh's sign-in signature under its own context, through csd-siwc
// verifySiwcWithKeyRecord as a relying party calls it. A transaction signature over the same 32 bytes is no sign-in,
// and a sign-in signature is no transaction signature.
import { slh_dsa_sha2_128s as slh } from "@noble/post-quantum/slh-dsa.js";
import { SLH_SIGNIN_CONTEXT, SLH_TX_CONTEXT, hb, hx, utf8ToBytes } from "@inversealtruism/csd-codec";
import { keyCommitment } from "@inversealtruism/csd-crypto";
import { buildSiwcMessage, siwcDigest, rfc3339, verifySiwcWithKeyRecord, CSD_CHAIN_MAINNET } from "@inversealtruism/csd-siwc";
import { KEY_DERIVATION_PHRASES } from "@inversealtruism/csd-vectors";
import * as root from "../src/index.js";
import { deriveKey } from "../src/derive.js";
import { signSignInDigest, signTxDigest, verifySignInDigest, verifyTxDigest } from "../src/sign.js";

let pass = 0, fail = 0;
const ok = (n: string, c: boolean) => { c ? pass++ : fail++; console.log(`  ${c ? "✅" : "❌"} ${n}`); };
const throws = (f: () => unknown): boolean => { try { f(); return false; } catch { return true; } };

const address = "0x751e76e8199196d454941c45d1b3a323f1433bd6";
const key = deriveKey(hb(KEY_DERIVATION_PHRASES[0]!.seed64), { kind: 2, address: hb(address), generation: 0 });
const pub32 = hx(key.publicKey), commitment = keyCommitment(pub32);
const T0 = Date.parse("2026-12-07T12:00:00Z"), H = 200_000;
const message = buildSiwcMessage({ domain: "cairn.example", account: address, uri: "https://cairn.example/auth", version: "1",
  chainId: CSD_CHAIN_MAINNET, nonce: "n0nce12345678", issuedAt: rfc3339(T0), expirationTime: rfc3339(T0 + 600_000) });
const digest = hb(siwcDigest(message));
const expected = { domain: "cairn.example", nonce: "n0nce12345678", chainId: CSD_CHAIN_MAINNET, now: T0 + 60_000,
  key: { address, commitment }, chain: { nextHeight: H, pqHeight: H }, verifySlh: root.verifySignInDigest };

console.log("the sign-in context:");
ok("is its own, not the transaction context", SLH_SIGNIN_CONTEXT === "csd/siwc/v1" && (SLH_SIGNIN_CONTEXT as string) !== SLH_TX_CONTEXT);
ok("the package root exports the sign-in signer and verifier", root.signSignInDigest === signSignInDigest && root.verifySignInDigest === verifySignInDigest);

console.log("a sign-in with the bound key, as the wallet sends it and a relying party checks it:");
const s = signSignInDigest(digest, key.secretKey);
ok("the signature verifies under the sign-in context, and is pure FIPS 205 under it",
  verifySignInDigest(digest, s, key.publicKey) && slh.verify(s, digest, key.publicKey, { context: utf8ToBytes(SLH_SIGNIN_CONTEXT) }));
const r = verifySiwcWithKeyRecord({ message, pub32, sig: hx(s) }, expected);
ok("verifySiwcWithKeyRecord with csd-slh's verifier: ok, keyForm new, from H", r.ok && r.keyForm === "new" && r.account === address);
ok("it is no transaction signature: verifyTxDigest refuses it", verifyTxDigest(digest, s, key.publicKey) === false);
const s2 = signSignInDigest(digest, key.secretKey);
ok("hedged: a second sign-in over the same digest with the same key differs, and both verify", hx(s2) !== hx(s) && verifySignInDigest(digest, s2, key.publicKey));

console.log("a transaction signature over the same 32 bytes is no sign-in:");
const t = signTxDigest(digest, key.secretKey);
ok("verifyTxDigest takes it", verifyTxDigest(digest, t, key.publicKey));
ok("verifySignInDigest refuses it", verifySignInDigest(digest, t, key.publicKey) === false);
const rt = verifySiwcWithKeyRecord({ message, pub32, sig: hx(t) }, expected);
ok("verifySiwcWithKeyRecord refuses it as bad-signature", !rt.ok && rt.reason === "bad-signature");

console.log("wrong lengths and types: the verifier says false and never throws, the signer throws:");
ok("a digest of 31 bytes, a short signature, a key of 33 bytes: false",
  !verifySignInDigest(digest.slice(0, 31), s, key.publicKey) && !verifySignInDigest(digest, s.slice(1), key.publicKey) &&
  !verifySignInDigest(digest, s, new Uint8Array(33)) && !verifySignInDigest(undefined as never, undefined as never, undefined as never));
ok("signing a digest of 33 bytes throws", throws(() => signSignInDigest(new Uint8Array(33), key.secretKey)));

console.log(`\n${fail === 0 ? "ALL PASS" : "FAILURES"}: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
