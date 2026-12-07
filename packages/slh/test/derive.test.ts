// The key derivation frozen on 2026-12-07 (src/derive.ts) against csd-vectors' derivation vectors, value for value, and
// every input the frozen function refuses. Two implementations that differ on a refusal differ on a key, so each
// refusal is pinned here and again against the Python reference in conformance/derive-crosslang.mjs.
import { pbkdf2 } from "@noble/hashes/pbkdf2.js";
import { bytesToHex, hb, hx, serialize, sighash, txid, type Tx } from "@inversealtruism/csd-codec";
import { buildScriptSig, keyCommitment, newAddress, signDigest } from "@inversealtruism/csd-crypto";
import { KEY_DERIVATION_BINDING, KEY_DERIVATION_DOORWAY, KEY_DERIVATION_PASSPHRASES, KEY_DERIVATION_PHRASES, KEY_RECORD_BINDING_TX, type KeyDerivationSlot } from "@inversealtruism/csd-vectors";
import { deriveKey, deriveSecret, signingSeed, KIND_ADDRESS, KIND_NEW_ADDRESS, type KeySlot } from "../src/derive.js";
import { newSigArea } from "../src/sigarea.js";
import { signTxDigestDeterministic, slhKeygen, verifyTxDigest } from "../src/sign.js";
import { sha256, sha512 } from "@noble/hashes/sha2.js";

let pass = 0, fail = 0;
const ok = (n: string, c: boolean) => { c ? pass++ : fail++; console.log(`  ${c ? "✅" : "❌"} ${n}`); };
const throws = (f: () => unknown): boolean => { try { f(); return false; } catch { return true; } };

// BIP-39's seed as the wallet computes it from a canonical phrase (PBKDF2-HMAC-SHA512, 2,048 rounds, NFKD of both).
const enc = new TextEncoder();
const bip39Seed = (mnemonic: string, passphrase: string): Uint8Array =>
  pbkdf2(sha512, enc.encode(mnemonic.normalize("NFKD")), enc.encode(("mnemonic" + passphrase).normalize("NFKD")), { c: 2048, dkLen: 64 });
const toSlot = (s: KeyDerivationSlot): KeySlot => s.kind === 1 ? { kind: 1, index: s.index } : { kind: 2, address: hb(s.address), generation: s.generation };

console.log("the vectors, value for value:");
ok("the kinds are 1 (a new address) and 2 (an existing address)", KIND_NEW_ADDRESS === 1 && KIND_ADDRESS === 2);
for (const [pi, p] of KEY_DERIVATION_PHRASES.entries()) {
  const seed64 = hb(p.seed64);
  ok(`phrase ${pi}: its seed is BIP-39's from the phrase and the passphrase`, hx(bip39Seed(p.mnemonic, p.passphrase)) === p.seed64);
  for (const c of p.cases) {
    const slot = toSlot(c.slot);
    const name = `phrase ${pi}, kind ${c.slot.kind} ${c.slot.kind === 1 ? `index ${c.slot.index}` : `${c.slot.address.slice(0, 8)}... generation ${c.slot.generation}`}`;
    const secret = deriveSecret(seed64, slot);
    ok(`${name}: secret32 and seed48`, hx(secret) === c.secret32 && hx(signingSeed(secret)) === c.seed48);
    if (c.pub32 !== undefined) {
      const { publicKey, secretKey } = deriveKey(seed64, slot);
      const pub = hx(publicKey);
      ok(`${name}: the key pair, its commitment${c.newAddress ? " and its new address" : ""}`, pub === c.pub32 &&
        bytesToHex(secretKey) === c.seed48.slice(2) + c.pub32.slice(34) && keyCommitment(pub) === c.commitment &&
        (c.newAddress === undefined || newAddress(pub) === c.newAddress));
    }
  }
}
for (const pp of KEY_DERIVATION_PASSPHRASES) {
  const m = KEY_DERIVATION_PHRASES[0]!.mnemonic;
  ok(`the passphrase ${JSON.stringify(pp.passphrase)} is taken as given (${pp.same.length ? "its other normal form gives the same seed" : "spaces and case kept"})`,
    hx(bip39Seed(m, pp.passphrase)) === pp.seed64 && pp.same.every((s) => hx(bip39Seed(m, s)) === pp.seed64) &&
    (pp.passphrase.trim().toLowerCase() === pp.passphrase || hx(bip39Seed(m, pp.passphrase.trim().toLowerCase())) !== pp.seed64));
}
ok("stage 2 is Doorway's: its frozen secret gives its seed and its public key",
  hx(signingSeed(hb(KEY_DERIVATION_DOORWAY.secret32))) === KEY_DERIVATION_DOORWAY.seed48 &&
  hx(slhKeygen(hb(KEY_DERIVATION_DOORWAY.seed48)).publicKey) === KEY_DERIVATION_DOORWAY.pub32);

console.log("the inputs are left as they were, and the slot's optional zeros are the honest form:");
{
  const seed64 = hb(KEY_DERIVATION_PHRASES[0]!.seed64), c = KEY_DERIVATION_PHRASES[0]!.cases;
  const k1 = c.find((x) => x.slot.kind === 1)!, k2 = c.find((x) => x.slot.kind === 2)!;
  const addr = hb((k2.slot as { address: string }).address);
  const before = bytesToHex(seed64) + bytesToHex(addr);
  deriveKey(seed64, { kind: 2, address: addr, generation: 0 });
  ok("deriveKey changes neither the seed nor the address", bytesToHex(seed64) + bytesToHex(addr) === before);
  ok("kind 1 with an explicit generation 0 is the same key", hx(deriveSecret(seed64, { kind: 1, index: 0, generation: 0 } as KeySlot)) === k1.secret32);
  ok("kind 2 with an explicit index 0 is the same key", hx(deriveSecret(seed64, { kind: 2, address: addr, generation: 0, index: 0 } as KeySlot)) === k2.secret32);
}

console.log("one whole binding with a derived key (the record, its digest, the key's deterministic signature):");
{
  const B = KEY_DERIVATION_BINDING, S3 = KEY_RECORD_BINDING_TX;
  const k = deriveKey(hb(KEY_DERIVATION_PHRASES[B.phrase]!.seed64), toSlot(B.slot));
  const pub = hx(k.publicKey);
  ok("the key and its commitment", pub === B.pub32 && keyCommitment(pub) === B.commitment);
  const tx: Tx = { ...S3.tx, inputs: [{ prevTxid: S3.coin.txid, vout: S3.coin.vout, scriptSig: "" }], outputs: [...S3.tx.outputs], app: { ...S3.tx.app, payloadHash: B.commitment } };
  const digest = sighash(tx);
  const { sig64, pub33 } = signDigest(digest, S3.oldPriv);
  tx.inputs[0]!.scriptSig = buildScriptSig(sig64, pub33);
  ok("the record by the address's old key: its digest, its signature area, its txid and its bytes",
    digest === B.sighash && tx.inputs[0]!.scriptSig === B.scriptSig && txid(tx) === B.txid && hx(serialize(tx)) === B.bytes);
  const sig = signTxDigestDeterministic(hb(digest), k.secretKey);
  ok("the derived key's deterministic signature over that digest: its first 16 bytes, its sha256 and its area's sha256",
    hx(sig.slice(0, 16)) === B.sigFirst16 && hx(sha256(sig)) === B.sigSha256 && hx(sha256(newSigArea(k.publicKey, sig))) === B.areaSha256);
  ok("and it verifies under the node's rule", verifyTxDigest(hb(digest), sig, k.publicKey));
}

console.log("the refusals of the frozen function:");
{
  const S = hb(KEY_DERIVATION_PHRASES[0]!.seed64), A1 = hb("0x751e76e8199196d454941c45d1b3a323f1433bd6");
  const bad = (slot: unknown) => slot as KeySlot;
  const refusals: [string, () => unknown][] = [
    ["kind 0", () => deriveSecret(S, bad({ kind: 0, index: 0 }))],
    ["kind 3", () => deriveSecret(S, bad({ kind: 3, index: 0 }))],
    ["kind 1 with an address", () => deriveSecret(S, bad({ kind: 1, index: 0, address: A1 }))],
    ["kind 1 with generation 1", () => deriveSecret(S, bad({ kind: 1, index: 0, generation: 1 }))],
    ["kind 2 without an address", () => deriveSecret(S, bad({ kind: 2, generation: 0 }))],
    ["kind 2 with index 1", () => deriveSecret(S, bad({ kind: 2, address: A1, generation: 0, index: 1 }))],
    ["an address of 19 bytes", () => deriveSecret(S, { kind: 2, address: A1.slice(0, 19), generation: 0 })],
    ["an address as 40 hex characters, as text", () => deriveSecret(S, bad({ kind: 2, address: bytesToHex(A1), generation: 0 }))],
    ["an address as 40 hex characters, as bytes", () => deriveSecret(S, { kind: 2, address: enc.encode(bytesToHex(A1)), generation: 0 })],
    ["a seed of 63 bytes", () => deriveSecret(S.slice(0, 63), { kind: 1, index: 0 })],
    ["a seed as hex text", () => deriveSecret(bad(bytesToHex(S)) as unknown as Uint8Array, { kind: 1, index: 0 })],
    ["index 2^32", () => deriveSecret(S, { kind: 1, index: 2 ** 32 })],
    ["index -1", () => deriveSecret(S, { kind: 1, index: -1 })],
    ["generation 2^32", () => deriveSecret(S, { kind: 2, address: A1, generation: 2 ** 32 })],
    ["generation -1", () => deriveSecret(S, { kind: 2, address: A1, generation: -1 })],
    ["index true", () => deriveSecret(S, bad({ kind: 1, index: true }))],
    ["index 1.5", () => deriveSecret(S, { kind: 1, index: 1.5 })],
    ["a missing index", () => deriveSecret(S, bad({ kind: 1 }))],
    ["no slot", () => deriveSecret(S, bad(null))],
    ["a secret of 31 bytes", () => signingSeed(new Uint8Array(31))],
    ["a secret of 64 bytes", () => signingSeed(new Uint8Array(64))],
  ];
  for (const [name, f] of refusals) ok(`refused: ${name}`, throws(f));
  ok("and deriveKey refuses what deriveSecret refuses", throws(() => deriveKey(S, { kind: 1, index: -1 })));
}

console.log(`\n${fail === 0 ? "ALL PASS" : "FAILURES"}: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
