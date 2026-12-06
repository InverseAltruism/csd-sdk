// csd-slh signature areas: the new and same forms written and read back, the old form recognised, every other byte
// string refused without a throw; and the call shape a wallet sends: a signature over sighash(tx) in the new form
// carried through the codec's serialize and deserialize and read back to the node's verdict.
import { readFileSync } from "node:fs";
import { SCRIPTSIG_NEW_BYTES, SLH_SIG_BYTES, bytesToHex, deserialize, hb, hexToBytes, hx, serialize, sighash, type Tx } from "@inversealtruism/csd-codec";
import { newSigArea, parseSigArea, sameSigArea, signTxDigest, slhKeygen, verifyTxDigest } from "../src/index.js";

let pass = 0, fail = 0;
const ok = (n: string, c: boolean) => { c ? pass++ : fail++; console.log(`  ${c ? "✅" : "❌"} ${n}`); };
const throws = (f: () => unknown): boolean => { try { f(); return false; } catch { return true; } };
const parsed = (b: unknown) => { try { return parseSigArea(b as Uint8Array); } catch { return "threw" as const; } };

const V = JSON.parse(readFileSync(new URL("./vectors.json", import.meta.url), "utf8")) as { keys: { seed: string; pub: string }[]; sigDet: string };
const pub = hexToBytes(V.keys[0]!.pub), sig = hexToBytes(V.sigDet);
const bytes = (n: number, first: number) => { const b = new Uint8Array(n).fill(0x5a); if (n > 0) b[0] = first; return b; };

console.log("the new form:");
const area = newSigArea(pub, sig);
ok(`${SCRIPTSIG_NEW_BYTES} bytes, [1][pub32][sig]`, area.length === 7_889 && area[0] === 1 && bytesToHex(area) === "01" + V.keys[0]!.pub + V.sigDet);
const p = parseSigArea(area);
ok("reads back with its key and signature", p?.form === "new" && bytesToHex(p.pub) === V.keys[0]!.pub && bytesToHex(p.sig) === V.sigDet);
area[1]! ^= 1; area[40]! ^= 1;
ok("the key and signature read back are copies", p?.form === "new" && bytesToHex(p.pub) === V.keys[0]!.pub && bytesToHex(p.sig) === V.sigDet);
// A Node Buffer is a Uint8Array whose slice is a view of the same memory: the parts must still be copies.
const buf = Buffer.from(newSigArea(pub, sig)), fromBuf = parseSigArea(buf);
buf[1]! ^= 1; buf[40]! ^= 1;
ok("read from a Node Buffer, the key and signature are copies too", fromBuf?.form === "new" && bytesToHex(fromBuf.pub) === V.keys[0]!.pub &&
  bytesToHex(fromBuf.sig) === V.sigDet);
for (const [name, k, s] of [["a 31-byte key", pub.slice(0, 31), sig], ["a 33-byte key", new Uint8Array(33), sig],
  ["a 7,855-byte signature", pub, sig.slice(0, SLH_SIG_BYTES - 1)], ["a 7,857-byte signature", pub, new Uint8Array(SLH_SIG_BYTES + 1)],
  ["the key as hex text", V.keys[0]!.pub, sig]] as const) {
  ok(`newSigArea refuses ${name}`, throws(() => newSigArea(k as unknown as Uint8Array, s)));
}

console.log("the same form and the old form:");
ok("sameSigArea() is the single byte 2, and reads back as the same form", bytesToHex(sameSigArea()) === "02" && parseSigArea(sameSigArea())?.form === "same");
const mine = sameSigArea(); mine[0] = 0;
ok("each sameSigArea() is a fresh array: changing one leaves the next as it was", bytesToHex(sameSigArea()) === "02");
const old = new Uint8Array(99); old[0] = 64; old.fill(0x11, 1, 65); old[65] = 33; old[66] = 2; old.fill(0x22, 67);
ok("99 bytes, first byte 64 and byte 65 33: the old form", parseSigArea(old)?.form === "old");
ok("the same 99 bytes with byte 65 not 33 (the node: expected 33-byte compressed pubkey): null",
  [0, 32, 34, 64, 255].every((v) => { const o = old.slice(); o[65] = v; return parsed(o) === null; }));

console.log("anything else: null, never a throw:");
const refused: [string, unknown][] = [
  ["7,888 bytes, first byte 1", bytes(7_888, 1)], ["7,890 bytes, first byte 1", bytes(7_890, 1)],
  ["7,889 bytes, first byte 0", bytes(7_889, 0)], ["7,889 bytes, first byte 2", bytes(7_889, 2)],
  ["7,889 bytes, first byte 3", bytes(7_889, 3)], ["7,889 bytes, first byte 64", bytes(7_889, 64)],
  ["99 bytes, first byte 0", bytes(99, 0)], ["99 bytes, first byte 1", bytes(99, 1)], ["99 bytes, first byte 2", bytes(99, 2)],
  ["99 bytes, first byte 3", bytes(99, 3)], ["99 bytes, first byte 65", bytes(99, 65)],
  ["98 bytes, first byte 64", bytes(98, 64)], ["100 bytes, first byte 64", bytes(100, 64)], ["1 byte, 64", bytes(1, 64)],
  ["1 byte, 0", bytes(1, 0)], ["1 byte, 1", bytes(1, 1)], ["1 byte, 3", bytes(1, 3)],
  ["2 bytes, first byte 2", bytes(2, 2)], ["empty", new Uint8Array(0)],
  ["hex text of the same form", "0x02"], ["null", null], ["an array [2]", [2]], ["nothing", undefined],
];
for (const [name, b] of refused) ok(`${name}: null`, parsed(b) === null);

console.log("the wallet's call shape, through the codec:");
const { publicKey, secretKey } = slhKeygen(hexToBytes(V.keys[0]!.seed));
const tx: Tx = {
  version: 1,
  inputs: [{ prevTxid: "0x" + "07".repeat(32), vout: 0, scriptSig: "0x" }, { prevTxid: "0x" + "07".repeat(32), vout: 1, scriptSig: "0x" }],
  outputs: [{ value: 1000, scriptPubkey: "0x" + "09".repeat(20) }],
  locktime: 0,
  app: { type: "None" },
};
const signed: Tx = { ...tx, inputs: [
  { ...tx.inputs[0]!, scriptSig: hx(newSigArea(publicKey, signTxDigest(hb(sighash(tx)), secretKey))) },
  { ...tx.inputs[1]!, scriptSig: hx(sameSigArea()) },
] };
const back = deserialize(serialize(signed));
const first = parseSigArea(hb(back.inputs[0]!.scriptSig)), second = parseSigArea(hb(back.inputs[1]!.scriptSig));
ok("the first input reads back in the new form and its signature verifies over the received transaction's sighash",
  first?.form === "new" && bytesToHex(first.pub) === bytesToHex(publicKey) && verifyTxDigest(hb(sighash(back)), first.sig, first.pub));
ok("the later input of the same address reads back in the same form", second?.form === "same");

console.log(`\n${fail === 0 ? "ALL PASS" : "FAILURES"}: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
