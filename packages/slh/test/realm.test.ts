// Bytes made in another realm (an iframe, a vm context) are bytes to every entry point that takes them: their
// Uint8Array is not this realm's, so `instanceof Uint8Array` is false for them. Each case is paired with the same call
// on this realm's bytes, and things that only look like bytes are still refused.
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { SCRIPTSIG_NEW_BYTES, SLH_PUB_BYTES, hexToBytes, hx, sighash, type Tx } from "@inversealtruism/csd-codec";
import { KEY_DERIVATION_PHRASES } from "@inversealtruism/csd-vectors";
import {
  KIND_ADDRESS, KIND_NEW_ADDRESS, deriveKey, deriveSecret, newSigArea, parseSigArea, sameSigArea, signSignInDigest, signTxDigest,
  signingSeed, slhKeygen, slhTxSigner, verifySignInDigest, verifyTxDigest,
} from "../src/index.js";

let pass = 0, fail = 0;
const ok = (n: string, c: boolean) => { c ? pass++ : fail++; console.log(`  ${c ? "✅" : "❌"} ${n}`); };
const throws = (f: () => unknown): boolean => { try { f(); return false; } catch { return true; } };
const same = (a: Uint8Array, b: Uint8Array) => hx(a) === hx(b);

/** The same bytes as a Uint8Array of a new vm context. */
const foreign = (b: Uint8Array): Uint8Array => runInNewContext("Uint8Array.from(a)", { a: Array.from(b) }) as Uint8Array;
const V = JSON.parse(readFileSync(new URL("./vectors.json", import.meta.url), "utf8")) as { keys: { seed: string }[]; digest: string; sigDet: string };
const seed48 = hexToBytes(V.keys[0]!.seed), digest = hexToBytes(V.digest);
const key = slhKeygen(seed48);

ok("the bytes made in the vm context are not this realm's Uint8Array", !(foreign(seed48) instanceof Uint8Array));

console.log("keys and signatures:");
ok("slhKeygen: the same key from a foreign seed", same(slhKeygen(foreign(seed48)).publicKey, key.publicKey));
const sig = signTxDigest(foreign(digest), foreign(key.secretKey));
ok("signTxDigest: a foreign digest and secret key sign, and the signature verifies", verifyTxDigest(digest, sig, key.publicKey));
ok("verifyTxDigest: true for a foreign digest, signature and key", verifyTxDigest(foreign(digest), foreign(sig), foreign(key.publicKey)));
const si = signSignInDigest(foreign(digest), key.secretKey);
ok("signSignInDigest and verifySignInDigest: the same", verifySignInDigest(foreign(digest), foreign(si), foreign(key.publicKey)));
ok("paired: a flipped bit of a foreign signature is still false", !verifyTxDigest(foreign(digest), foreign(Uint8Array.from(sig, (x, i) => (i === 9 ? x ^ 1 : x))), key.publicKey));

console.log("the signature areas:");
const area = newSigArea(foreign(key.publicKey), foreign(sig));
ok("newSigArea: a foreign key and signature make the new form", area.length === SCRIPTSIG_NEW_BYTES && same(area, newSigArea(key.publicKey, sig)));
const p = parseSigArea(foreign(area));
ok("parseSigArea: a foreign new-form area reads back with its key and signature", p?.form === "new" && same(p.pub, key.publicKey) && same(p.sig, sig));
ok("parseSigArea: a foreign single byte 2 is the same form", parseSigArea(foreign(sameSigArea()))?.form === "same");
const old = new Uint8Array(99).fill(0x5a); old[0] = 64; old[65] = 33;
ok("parseSigArea: foreign 99 bytes of the old layout are the old form", parseSigArea(foreign(old))?.form === "old");

console.log("the derivation:");
const seed64 = hexToBytes(KEY_DERIVATION_PHRASES[0]!.seed64.slice(2)), address = hexToBytes("751e76e8199196d454941c45d1b3a323f1433bd6");
ok("deriveSecret: a foreign seed gives the same secret", same(deriveSecret(foreign(seed64), { kind: KIND_NEW_ADDRESS, index: 0 }), deriveSecret(seed64, { kind: KIND_NEW_ADDRESS, index: 0 })));
const slot2 = { kind: KIND_ADDRESS, address, generation: 0 } as const;
ok("deriveKey: a foreign address in a kind-2 slot gives the same key", same(deriveKey(seed64, { ...slot2, address: foreign(address) }).publicKey, deriveKey(seed64, slot2).publicKey));
const secret = deriveSecret(seed64, slot2);
ok("signingSeed: a foreign secret gives the same 48 bytes", same(signingSeed(foreign(secret)), signingSeed(secret)));

console.log("the transaction signer:");
const body: Tx = { version: 1, locktime: 0, app: { type: "None" }, outputs: [{ value: 5, scriptPubkey: "0x" + "77".repeat(20) }],
  inputs: [{ prevTxid: "0x" + "11".repeat(32), vout: 0, scriptSig: "0x" }] };
const areas = slhTxSigner({ publicKey: foreign(key.publicKey), secretKey: foreign(key.secretKey) }, "0x" + "42".repeat(20)).signInputs(sighash(body), 2);
const a0 = parseSigArea(hexToBytes(areas[0]!.slice(2)));
ok("slhTxSigner: a foreign key pair signs the new form and the byte 2", a0?.form === "new" && verifyTxDigest(hexToBytes(sighash(body).slice(2)), a0.sig, key.publicKey) && areas[1] === "0x02");

console.log("what only looks like bytes is refused:");
const u16 = runInNewContext("new Uint16Array(24)") as unknown as Uint8Array;
const fake = { constructor: { name: "Uint8Array" }, length: 48, BYTES_PER_ELEMENT: 1 } as unknown as Uint8Array;
ok("slhKeygen refuses a foreign Uint16Array of 48 bytes and an object named Uint8Array", throws(() => slhKeygen(u16)) && throws(() => slhKeygen(fake)));
ok("newSigArea refuses them as the key", throws(() => newSigArea(runInNewContext("new Uint16Array(16)") as unknown as Uint8Array, sig)));
ok("parseSigArea gives null for them", parseSigArea(u16) === null && parseSigArea(fake) === null);
ok("verifyTxDigest gives false for them", verifyTxDigest(fake, sig, key.publicKey) === false);
ok("deriveSecret refuses them as the seed", throws(() => deriveSecret(runInNewContext("new Uint16Array(32)") as unknown as Uint8Array, { kind: KIND_NEW_ADDRESS, index: 0 })));

console.log("what claims to be bytes by its own properties is refused, and nothing here throws from a verifier or the parser:");
const calm = <T>(f: () => T): T | "threw" => { try { return f(); } catch { return "threw"; } };
const named = <T extends object>(b: T): Uint8Array =>
  Object.defineProperty(Object.defineProperty(b, "constructor", { value: { name: "Uint8Array" } }), "BYTES_PER_ELEMENT", { value: 1 }) as unknown as Uint8Array;
ok("a Uint16Array of 32 elements that names itself Uint8Array: refused as the key, false as the digest",
  throws(() => newSigArea(named(new Uint16Array(SLH_PUB_BYTES)), sig)) && verifyTxDigest(named(new Uint16Array(32)), sig, key.publicKey) === false);
ok("a Uint16Array holding the single value 2 that names itself Uint8Array is not the same form", calm(() => parseSigArea(named(new Uint16Array([2])))) === null);
const refusedHere = (f: () => unknown): boolean => { try { f(); return false; } catch (e) { return /the secret key must be 64 bytes/.test(String(e)); } };
ok("a Uint16Array or Uint8ClampedArray of 64 that names itself Uint8Array: refused as the secret key by both signers, before the library",
  [named(new Uint16Array(64)), named(Uint8ClampedArray.from(key.secretKey))].every((k) =>
    refusedHere(() => signTxDigest(digest, k)) && refusedHere(() => signSignInDigest(digest, k))));
ok("a secret key of 63 or 65 bytes: refused as the secret key by both signers, before the library",
  [key.secretKey.slice(0, 63), Uint8Array.of(...key.secretKey, 0)].every((k) =>
    refusedHere(() => signTxDigest(digest, k)) && refusedHere(() => signSignInDigest(digest, k))));
const dvNoCtor = Object.defineProperty(new DataView(new ArrayBuffer(32)), "constructor", { value: undefined }) as unknown as Uint8Array;
ok("a DataView without a constructor: false from both verifiers, null from parseSigArea, no throw",
  calm(() => verifyTxDigest(dvNoCtor, sig, key.publicKey)) === false && calm(() => verifySignInDigest(dvNoCtor, si, key.publicKey)) === false &&
  calm(() => parseSigArea(dvNoCtor)) === null);
const nullCtor = Object.defineProperty(foreign(digest), "constructor", { value: null }) as Uint8Array;
ok("another realm's digest whose constructor is null: a verdict from verifyTxDigest, not a throw", typeof calm(() => verifyTxDigest(nullCtor, sig, key.publicKey)) === "boolean");
const trapped = newSigArea(key.publicKey, sig);
Object.defineProperty(trapped, "subarray", { value: () => { throw new Error("own subarray"); } });
ok("an area whose own subarray throws: null from parseSigArea, no throw", calm(() => parseSigArea(trapped)) === null);
ok("paired: the same area without the trap reads back", parseSigArea(newSigArea(key.publicKey, sig))?.form === "new");

console.log(`\n${fail === 0 ? "ALL PASS" : "FAILURES"}: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
