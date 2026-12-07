// Opt-in, beside upstream-fixtures.test.ts and under the same variable: csd-slh's transaction signer, through csd-tx's
// signTx, against the two transactions the node shares with its kit, read from a local checkout of compute-substrate.
//   CSD_UPSTREAM_PQ_FIXTURES=<compute-substrate>/tests/fixtures pnpm --filter @inversealtruism/csd-slh test:upstream
// pq_kit_tx: two coins of the new address of the key from the 48 bytes 00 .. 2f, signed with FIPS 205's deterministic
// variant; ours must give the same bytes. pq_node_tx: one coin of an old address bound to the key of 48 bytes of 01,
// signed hedged by the node; ours must give the same transaction around a signature of its own that verifies.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { deserialize, hb, hx, serialize, sighash, strippedTx, type Tx } from "@inversealtruism/csd-codec";
import { keyCommitment, newAddress } from "@inversealtruism/csd-crypto";
import { signTx } from "@inversealtruism/csd-tx";
import { parseSigArea } from "../src/sigarea.js";
import { signTxDigestDeterministic, slhKeygen, verifyTxDigest } from "../src/sign.js";
import { slhTxSigner, txSignerWith } from "../src/txsigner.js";

const dir = process.env.CSD_UPSTREAM_PQ_FIXTURES;
if (!dir) {
  console.log("SKIPPED: CSD_UPSTREAM_PQ_FIXTURES is unset (a release-gate step: docs/release.md)");
  process.exit(0);
}
let pass = 0, fail = 0;
const ok = (n: string, c: boolean) => { c ? pass++ : fail++; console.log(`  ${c ? "✅" : "❌"} ${n}`); };
const fields = (f: string) => new Map(readFileSync(join(dir, f), "utf8").split("\n").filter((l) => l !== "" && !l.startsWith("#"))
  .map((l) => { const i = l.indexOf(" "); return [l.slice(0, i), l.slice(i + 1)] as const; }));
const unsigned = (tx: Tx): Tx => ({ ...tx, inputs: tx.inputs.map((i) => ({ ...i, scriptSig: "0x" })) });

console.log("pq_kit_tx: the kit's deterministic signature, made again by csd-slh through csd-tx:");
{
  const kit = fields("pq_kit_tx.txt"), want = hx(hb(kit.get("tx")!));
  const key = slhKeygen(Uint8Array.from({ length: 48 }, (_, i) => i));
  const addr = newAddress(hx(key.publicKey));
  const signed = signTx(unsigned(deserialize(hb(want))), txSignerWith(key, addr, signTxDigestDeterministic));
  ok("the same bytes, the new form on the first coin and the byte 2 on the second", hx(serialize(signed.tx)) === want &&
    signed.tx.inputs.map((i) => parseSigArea(hb(i.scriptSig))?.form).join() === "new,same");
  ok("the coins are the new address's of the key (the outpoints the file names)", addr === "0x03fc4f4d486941c2f49ad355e968e44df4f3083e" &&
    signed.tx.inputs.map((i) => `${i.prevTxid.slice(2)}:${i.vout}`).join() === `${kit.get("coin1")},${kit.get("coin2")}`);
}

console.log("pq_node_tx: the node's hedged signature, and ours on the same transaction:");
{
  const node = fields("pq_node_tx.txt"), theirs = deserialize(hb(node.get("tx")!));
  const key = slhKeygen(new Uint8Array(48).fill(1));
  ok("the key of 48 bytes of 01 has the file's commitment", keyCommitment(hx(key.publicKey)) === "0x" + node.get("commitment"));
  const ours = signTx(unsigned(theirs), slhTxSigner(key, "0x" + node.get("address")!)).tx;
  const a = parseSigArea(hb(ours.inputs[0]!.scriptSig)), t = parseSigArea(hb(theirs.inputs[0]!.scriptSig));
  ok("the same transaction outside the signature: stripped bytes, txid, digest", hx(serialize(strippedTx(ours))) === hx(serialize(strippedTx(theirs))) &&
    sighash(ours) === sighash(theirs));
  ok("the same form and key; both signatures verify over the digest", a?.form === "new" && t?.form === "new" && hx(a.pub) === hx(t.pub) &&
    verifyTxDigest(hb(sighash(ours)), a.sig, a.pub) && verifyTxDigest(hb(sighash(theirs)), t.sig, t.pub));
  ok("the coin is the file's", `${ours.inputs[0]!.prevTxid.slice(2)}:${ours.inputs[0]!.vout}` === node.get("coin"));
}

console.log(`\n${fail === 0 ? "ALL PASS" : "FAILURES"}: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
