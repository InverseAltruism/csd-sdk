// csd-slh keys and transaction signatures against committed known answers (test/vectors.json), and every signature
// the node refuses: another context, the other two FIPS 205 modes, a flipped bit, a wrong length.
import { readFileSync } from "node:fs";
import { slh_dsa_sha2_128s as slh } from "@noble/post-quantum/slh-dsa.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { SLH_SIG_BYTES, SLH_TX_CONTEXT, bytesToHex, hb, hexToBytes, utf8ToBytes } from "@inversealtruism/csd-codec";
import { KEY_RECORD_KEY_A, KEY_RECORD_NEW_FORM_SIG, KEY_RECORD_SIG_CONTEXTS } from "@inversealtruism/csd-vectors";
import * as root from "../src/index.js";
import { signTxDigest, signTxDigestDeterministic, slhKeygen, verifyTxDigest } from "../src/sign.js";

let pass = 0, fail = 0;
const ok = (n: string, c: boolean) => { c ? pass++ : fail++; console.log(`  ${c ? "✅" : "❌"} ${n}`); };
const throws = (f: () => unknown): boolean => { try { f(); return false; } catch { return true; } };
/** The verdict, or "threw": a verifier that throws on hostile bytes fails the test as surely as one that accepts. */
const verdict = (f: () => boolean): boolean | "threw" => { try { return f(); } catch { return "threw"; } };

type Vectors = {
  keys: { name: string; seed: string; pub: string }[];
  digest: string; sigDet: string; sigDetSha256: string;
  otherModesSha256: { emptyContext: string; internal: string; prehashSha256: string };
};
const V = JSON.parse(readFileSync(new URL("./vectors.json", import.meta.url), "utf8")) as Vectors;
const sha = (b: Uint8Array) => bytesToHex(sha256(b));
const flip = (b: Uint8Array, at: number) => { const c = b.slice(); c[at]! ^= 1; return c; };

console.log("keys from 48 bytes:");
for (const k of V.keys) {
  const seed = hexToBytes(k.seed);
  const { publicKey, secretKey } = slhKeygen(seed);
  ok(`${k.name}: the public key`, bytesToHex(publicKey) === k.pub);
  ok(`${k.name}: the secret key is the seed followed by PK.root`, bytesToHex(secretKey) === k.seed + k.pub.slice(32));
  ok(`${k.name}: the seed is left as it was`, bytesToHex(seed) === k.seed);
}
const A = V.keys.find((k) => k.name === "A")!;
const seedA = hexToBytes(A.seed);
for (const [name, bad] of [["47 bytes", seedA.slice(0, 47)], ["49 bytes", new Uint8Array(49)], ["no seed", undefined],
  ["the seed as hex text", A.seed], ["an array of 48 numbers", Array.from(seedA)]] as const) {
  ok(`slhKeygen refuses ${name}`, throws(() => slhKeygen(bad as unknown as Uint8Array)));
}

const { publicKey: pubA, secretKey: skA } = slhKeygen(seedA);
const digest = hexToBytes(V.digest);
ok("the digest is sha256(\"csd pq test digest\")", bytesToHex(sha256(utf8ToBytes("csd pq test digest"))) === V.digest);

console.log("signing under csd/tx/v1:");
const skBefore = bytesToHex(skA);
const det = signTxDigestDeterministic(digest, skA);
ok("the deterministic signature is the known answer, byte for byte", bytesToHex(det) === V.sigDet && sha(det) === V.sigDetSha256);
ok("the known answer verifies", verifyTxDigest(digest, hexToBytes(V.sigDet), pubA) === true);
const h1 = signTxDigest(digest, skA), h2 = signTxDigest(digest, skA);
ok(`a hedged signature is ${SLH_SIG_BYTES} bytes`, h1.length === SLH_SIG_BYTES && h2.length === SLH_SIG_BYTES);
ok("two hedged signatures differ, and neither is the deterministic one", bytesToHex(h1) !== bytesToHex(h2) && bytesToHex(h1) !== V.sigDet && bytesToHex(h2) !== V.sigDet);
ok("both hedged signatures verify", verifyTxDigest(digest, h1, pubA) && verifyTxDigest(digest, h2, pubA));
ok("signing leaves the secret key as it was", bytesToHex(skA) === skBefore);
for (const [name, d, sk] of [["a 31-byte digest", digest.slice(0, 31), skA], ["a 33-byte digest", new Uint8Array(33), skA],
  ["a 63-byte secret key", digest, skA.slice(0, 63)], ["a 65-byte secret key", digest, new Uint8Array(65)],
  ["the digest as hex text", V.digest, skA], ["the secret key as hex text", digest, skBefore]] as const) {
  ok(`signTxDigest refuses ${name}`, throws(() => signTxDigest(d as unknown as Uint8Array, sk as unknown as Uint8Array)));
}

console.log("what the node refuses:");
// Each made by the library in its own mode, deterministic, so its sha256 shows which mode made it; the library's
// verifier for that mode accepts it, so the refusal below is the mode's and not broken bytes.
const ctx = utf8ToBytes(SLH_TX_CONTEXT);
const others: [string, Uint8Array, string, boolean][] = [
  ["the empty context", slh.sign(digest, skA, { extraEntropy: false }), V.otherModesSha256.emptyContext, false],
  ["the internal interface", slh.internal.sign(digest, skA, { extraEntropy: false }), V.otherModesSha256.internal, false],
  ["the pre-hash variant (SHA-256)", slh.prehash(sha256).sign(digest, skA, { context: ctx, extraEntropy: false }), V.otherModesSha256.prehashSha256, true],
];
for (const [name, sig, want, prehash] of others) {
  const valid = name.includes("internal") ? slh.internal.verify(sig, digest, pubA)
    : prehash ? slh.prehash(sha256).verify(sig, digest, pubA, { context: ctx }) : slh.verify(sig, digest, pubA);
  ok(`${name}: the known answer, valid in its own mode`, sha(sig) === want && valid);
  ok(`${name}: refused`, verifyTxDigest(digest, sig, pubA) === false);
}
for (const at of [0, 15, 16, 500, 3000, SLH_SIG_BYTES - 1]) ok(`a bit flipped at signature byte ${at}: refused`, verifyTxDigest(digest, flip(det, at), pubA) === false);
for (const at of [0, 31]) ok(`a bit flipped at key byte ${at}: refused`, verifyTxDigest(digest, det, flip(pubA, at)) === false);
ok("a bit flipped in the digest: refused", verifyTxDigest(flip(digest, 31), det, pubA) === false);
ok("another key's signature: refused", verifyTxDigest(digest, det, slhKeygen(hexToBytes(V.keys[1]!.seed)).publicKey) === false);
// The library verifies a message of any length; a valid signature over 31 bytes is still no transaction signature.
const short = digest.slice(0, 31);
const sigShort = slh.sign(short, skA, { context: ctx, extraEntropy: false });
ok("a signature over a 31-byte message under the context: refused", slh.verify(sigShort, short, pubA, { context: ctx }) && verifyTxDigest(short, sigShort, pubA) === false);

// The new form's known answer agreed with the node's maintainer (csd-vectors KEY_RECORD_NEW_FORM_SIG, the frozen file's
// section 4) and the contexts of its section 5, each of which the node refuses but csd/tx/v1.
console.log("the frozen key-record vectors, sections 4 and 5:");
{
  const S4 = KEY_RECORD_NEW_FORM_SIG, k = slhKeygen(hb(KEY_RECORD_KEY_A.keygenInput)), d = hb(S4.digest);
  const sig4 = signTxDigestDeterministic(d, k.secretKey);
  ok("key A from its 48 bytes is the frozen key", "0x" + bytesToHex(k.publicKey) === KEY_RECORD_KEY_A.pub32);
  ok("the deterministic signature over the frozen digest: its first 16 bytes and its sha256", S4.context === SLH_TX_CONTEXT &&
    "0x" + bytesToHex(sig4.slice(0, 16)) === S4.sigFirst16 && "0x" + sha(sig4) === S4.sigSha256);
  ok("its 7,889-byte area (the byte 1, the key, the signature) has the frozen sha256", "0x" + sha(root.newSigArea(k.publicKey, sig4)) === S4.areaSha256);
  for (const row of KEY_RECORD_SIG_CONTEXTS) {
    const s = row.flipBit ? flip(sig4, 100) : sig4;
    const got = row.context === null ? slh.verify(s, d, k.publicKey) : slh.verify(s, d, k.publicKey, { context: utf8ToBytes(row.context) });
    const name = `${row.context === null ? "no context" : JSON.stringify(row.context)}${row.flipBit ? " with one bit changed" : ""}`;
    ok(`section 5, ${name}: ${row.verifies ? "verifies" : "refused"}`, got === row.verifies &&
      (row.context !== SLH_TX_CONTEXT || verifyTxDigest(d, s, k.publicKey) === row.verifies));
  }
}

console.log("wrong lengths and types: false, never a throw:");
const cases: [string, unknown, unknown, unknown][] = [
  ["digest of 31 bytes", digest.slice(0, 31), det, pubA], ["digest of 33 bytes", new Uint8Array(33), det, pubA],
  ["signature of 7,855 bytes", digest, det.slice(0, SLH_SIG_BYTES - 1), pubA], ["signature of 7,857 bytes", digest, new Uint8Array(SLH_SIG_BYTES + 1), pubA],
  ["key of 31 bytes", digest, det, pubA.slice(0, 31)], ["key of 33 bytes", digest, det, new Uint8Array(33)],
  ["empty signature", digest, new Uint8Array(0), pubA], ["digest as hex text", V.digest, det, pubA],
  ["key as hex text", digest, det, A.pub], ["signature as null", digest, null, pubA], ["key as an array", digest, det, Array.from(pubA)],
  ["no arguments", undefined, undefined, undefined],
];
for (const [name, d, s, p] of cases) {
  ok(`${name}: false`, verdict(() => verifyTxDigest(d as Uint8Array, s as Uint8Array, p as Uint8Array)) === false);
}

console.log("the package root:");
ok("exports exactly the public API, and not the deterministic signer",
  JSON.stringify(Object.keys(root).sort()) === JSON.stringify(["KIND_ADDRESS", "KIND_NEW_ADDRESS", "SLH_SECRET_BYTES", "SLH_SEED_BYTES", "TX_REFUSALS", "deriveKey", "deriveSecret", "newSigArea", "parseSigArea", "sameSigArea", "signSignInDigest", "signTxDigest", "signingSeed", "slhKeygen", "slhTxSigner", "verifySignInDigest", "verifyTx", "verifyTxDigest"]));
ok("the seed and secret key lengths are the library's", root.SLH_SEED_BYTES === slh.lengths.seed && root.SLH_SECRET_BYTES === slh.lengths.secretKey);

console.log(`\n${fail === 0 ? "ALL PASS" : "FAILURES"}: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
