// NIST's ACVP known answers for SLH-DSA-SHA2-128s (test/acvp.json, written by scripts/acvp-extract.mjs from the
// ACVP-Server files whose sha256 it records), through the package's own key generation and its one pure signer and
// verifier (src/sign.ts signPure, verifyPure), which the transaction functions call with csd/tx/v1. A change of the
// mode, the context handling, the randomness or the seed's byte order fails here against NIST's values.
import { readFileSync } from "node:fs";
import { slh_dsa_sha2_128s as slh } from "@noble/post-quantum/slh-dsa.js";
import { sha256, sha512 } from "@noble/hashes/sha2.js";
import { sha3_384 } from "@noble/hashes/sha3.js";
import { bytesToHex, hexToBytes } from "@inversealtruism/csd-codec";
import { signPure, slhKeygen, verifyPure } from "../src/sign.js";

let pass = 0, fail = 0;
const ok = (n: string, c: boolean) => { c ? pass++ : fail++; console.log(`  ${c ? "✅" : "❌"} ${n}`); };

type Acvp = {
  source: { repository: string; parameterSet: string; files: Record<string, string> };
  keyGen: { tcId: number; skSeed: string; skPrf: string; pkSeed: string; pk: string; sk: string }[];
  sigGen: { tcId: number; deterministic: boolean; sk: string; message: string; context: string; rnd?: string; sigSha256: string }[];
  sigVer: { tcId: number; testPassed: boolean; pk: string; message: string; context: string; signature: string; reason: string }[];
  otherModes: { tcId: number; mode: "internal" | "preHash"; hashAlg: string; pk: string; message: string; context: string; signature: string }[];
};
const V = JSON.parse(readFileSync(new URL("./acvp.json", import.meta.url), "utf8")) as Acvp;
const h = hexToBytes;
const sha = (b: Uint8Array) => bytesToHex(sha256(b));
/** The verdict, with a throw on hostile bytes counted as a refusal (verifyTxDigest refuses a wrong length before). */
const verdict = (f: () => boolean): boolean => { try { return f(); } catch { return false; } };

ok(`the file is NIST's ${V.source.parameterSet} set with 10 keyGen, 14 sigGen, 14 sigVer and 4 other-mode cases`,
  V.source.parameterSet === "SLH-DSA-SHA2-128s" && V.keyGen.length === 10 && V.sigGen.length === 14 && V.sigVer.length === 14 && V.otherModes.length === 4);

console.log("keyGen: SK.seed, SK.prf and PK.seed, in that order, give NIST's keys:");
for (const t of V.keyGen) {
  const { publicKey, secretKey } = slhKeygen(h(t.skSeed + t.skPrf + t.pkSeed));
  ok(`tcId ${t.tcId}`, bytesToHex(publicKey) === t.pk && bytesToHex(secretKey) === t.sk);
}

console.log("sigGen, pure external interface: the signature NIST made, byte for byte (by its sha256):");
for (const t of V.sigGen) {
  const sig = signPure(h(t.message), h(t.sk), h(t.context), t.deterministic ? false : h(t.rnd!));
  ok(`tcId ${t.tcId}, ${t.deterministic ? "deterministic" : "with NIST's randomness"}, context of ${t.context.length / 2} bytes, message of ${t.message.length / 2}`,
    sha(sig) === t.sigSha256);
}

console.log("sigVer, pure external interface: NIST's verdict:");
let accepted = 0;
for (const t of V.sigVer) {
  const got = verdict(() => verifyPure(h(t.signature), h(t.message), h(t.pk), h(t.context)));
  if (got) accepted++;
  ok(`tcId ${t.tcId}: ${t.testPassed ? "accepted" : `refused (${t.reason})`}`, got === t.testPassed);
}
ok("two accepted and twelve refused, as NIST's file says", accepted === 2);

console.log("signatures NIST made in the other two modes: valid there, refused by the pure verifier:");
const prehashOf: Record<string, Parameters<typeof slh.prehash>[0]> = { "SHA2-512": sha512, "SHA3-384": sha3_384 };
for (const t of V.otherModes) {
  const [sig, msg, pk, ctx] = [h(t.signature), h(t.message), h(t.pk), h(t.context)];
  const own = t.mode === "internal" ? slh.internal.verify(sig, msg, pk) : slh.prehash(prehashOf[t.hashAlg]!).verify(sig, msg, pk, { context: ctx });
  ok(`tcId ${t.tcId} (${t.mode}${t.mode === "preHash" ? `, ${t.hashAlg}` : ""}): valid in its own mode, refused as pure`,
    own && verdict(() => verifyPure(sig, msg, pk, ctx)) === false);
}

console.log(`\n${fail === 0 ? "ALL PASS" : "FAILURES"}: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
