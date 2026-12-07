// Every signature is checked before it is returned. src/sign.ts runs here over a copy of the library whose signer can
// change one bit of a signature and whose verifier can throw (test/fault/slh-dsa.ts, put in place for sign.ts alone by
// a module hook): a faulty signature makes signTxDigest and signSignInDigest throw and gives nothing out, a throw of
// the library's verifier is a false verdict, and with no fault both sign as before through the same calls.
//   pnpm exec tsx test/check.test.ts   (Node 22.15 or later: node:module registerHooks)
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { hb, hexToBytes, sighash, type Tx } from "@inversealtruism/csd-codec";

let pass = 0, fail = 0;
const ok = (n: string, c: boolean) => { c ? pass++ : fail++; console.log(`  ${c ? "✅" : "❌"} ${n}`); };
const threw = (f: () => unknown, re: RegExp): boolean => { try { f(); return false; } catch (e) { return re.test(String((e as Error).message)); } };

if (typeof registerHooks !== "function") { console.log("FAIL: node:module registerHooks is missing (Node 22.15 or later)"); process.exit(1); }
const FAULTY = new URL("./fault/slh-dsa.ts", import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "@noble/post-quantum/slh-dsa.js" && context.parentURL?.endsWith("/src/sign.ts")) return next(FAULTY, context);
    return next(specifier, context);
  },
});
const { fault } = await import("./fault/slh-dsa.js");
const sign = await import("../src/sign.js");
const { slhTxSigner } = await import("../src/txsigner.js");
const { signSignInDigest, signTxDigest, signTxDigestDeterministic, slhKeygen, signPure, verifyPure, verifySignInDigest, verifyTxDigest } = sign;
const { SLH_TX_CONTEXT, SLH_SIG_BYTES, utf8ToBytes } = await import("@inversealtruism/csd-codec");

const V = JSON.parse(readFileSync(new URL("./vectors.json", import.meta.url), "utf8")) as { keys: { seed: string }[]; digest: string };
const key = slhKeygen(hexToBytes(V.keys[0]!.seed)), digest = hexToBytes(V.digest);
const TX = utf8ToBytes(SLH_TX_CONTEXT);

console.log("no fault: the same calls sign as before");
const tx = signTxDigest(digest, key.secretKey), si = signSignInDigest(digest, key.secretKey);
ok("signTxDigest gives a signature that verifies", tx.length === SLH_SIG_BYTES && verifyTxDigest(digest, tx, key.publicKey));
ok("signSignInDigest gives a signature that verifies", si.length === SLH_SIG_BYTES && verifySignInDigest(digest, si, key.publicKey));
ok("the deterministic variant gives a signature that verifies", verifyTxDigest(digest, signTxDigestDeterministic(digest, key.secretKey), key.publicKey));

console.log("one bit of the library's signature changed: nothing is given out");
// The first byte (the randomizer R), one in the FORS part, and the last byte (the top layer's authentication path).
for (const bit of [0, 8 * 3000 + 5, 8 * SLH_SIG_BYTES - 1]) {
  fault.flipBit = bit;
  const raw = signPure(digest, key.secretKey, TX);
  ok(`bit ${bit}: the library's own signature is faulty (it does not verify)`, !verifyPure(raw, digest, key.publicKey, TX));
  ok(`bit ${bit}: signTxDigest throws`, threw(() => signTxDigest(digest, key.secretKey), /signTxDigest: the signature did not verify under the key; none is returned/));
  ok(`bit ${bit}: signSignInDigest throws`, threw(() => signSignInDigest(digest, key.secretKey), /signSignInDigest: the signature did not verify/));
  ok(`bit ${bit}: the deterministic variant throws`, threw(() => signTxDigestDeterministic(digest, key.secretKey), /did not verify/));
}
{
  fault.flipBit = 100;
  const body: Tx = { version: 1, locktime: 0, app: { type: "None" }, outputs: [{ value: 5, scriptPubkey: "0x" + "77".repeat(20) }],
    inputs: [{ prevTxid: "0x" + "11".repeat(32), vout: 0, scriptSig: "0x" }] };
  ok("slhTxSigner, as csd-tx's builders call it: throws, no area", threw(() => slhTxSigner(key, "0x" + "42".repeat(20)).signInputs(sighash(body), 1), /did not verify/));
  fault.flipBit = null;
  ok("paired: with no fault the same call gives the new form", hb(slhTxSigner(key, "0x" + "42".repeat(20)).signInputs(sighash(body), 1)[0]!).length === 1 + 32 + SLH_SIG_BYTES);
}
fault.flipBit = null;

console.log("a throw from the library's verifier is a false verdict");
fault.verifyThrows = true;
let vt: boolean | "threw" = "threw", vs: boolean | "threw" = "threw";
try { vt = verifyTxDigest(digest, tx, key.publicKey); } catch { vt = "threw"; }
try { vs = verifySignInDigest(digest, si, key.publicKey); } catch { vs = "threw"; }
ok("verifyTxDigest: false, no throw", vt === false);
ok("verifySignInDigest: false, no throw", vs === false);
ok("signing with a verifier that throws: no signature", threw(() => signTxDigest(digest, key.secretKey), /did not verify/));
fault.verifyThrows = false;
ok("paired: the verifier back, the same signatures verify", verifyTxDigest(digest, tx, key.publicKey) && verifySignInDigest(digest, si, key.publicKey));

console.log(`\n${fail === 0 ? "ALL PASS" : "FAILURES"}: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
