// Opt-in: csd-slh against the node's own post-quantum fixture files, read from a local checkout of compute-substrate
// (its tests/fixtures directory) named by CSD_UPSTREAM_PQ_FIXTURES. Those files carry no licence, so they are never
// committed here; this test is a release-gate step (docs/release.md) and is skipped when the variable is unset.
//   CSD_UPSTREAM_PQ_FIXTURES=<compute-substrate>/tests/fixtures pnpm --filter @inversealtruism/csd-slh test:upstream
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { deserialize, hb, hx, sighash } from "@inversealtruism/csd-codec";
import { keyCommitment } from "@inversealtruism/csd-crypto";
import { parseSigArea } from "../src/sigarea.js";
import { signTxDigestDeterministic, slhKeygen, verifyPure, verifyTxDigest } from "../src/sign.js";

const dir = process.env.CSD_UPSTREAM_PQ_FIXTURES;
if (!dir) {
  console.log("SKIPPED: CSD_UPSTREAM_PQ_FIXTURES is unset (a release-gate step: docs/release.md)");
  process.exit(0);
}
let pass = 0, fail = 0;
const ok = (n: string, c: boolean) => { c ? pass++ : fail++; console.log(`  ${c ? "✅" : "❌"} ${n}`); };
const lines = (f: string) => readFileSync(join(dir, f), "utf8").split("\n").filter((l) => l !== "" && !l.startsWith("#"));
const fields = (f: string, sep: string) => new Map(lines(f).map((l) => { const i = l.indexOf(sep); return [l.slice(0, i), l.slice(i + 1)] as const; }));
const h = (s: string) => hb("0x" + s);

console.log("pq_slh_noble.txt: noble's values as the node reads them:");
const n = fields("pq_slh_noble.txt", "=");
const key = slhKeygen(h(n.get("seed")!)), digest = h(n.get("digest")!);
ok("the key from the 48-byte seed: the same secret and public key", hx(key.secretKey) === "0x" + n.get("sk") && hx(key.publicKey) === "0x" + n.get("pub"));
ok("the key record's commitment (csd-crypto keyCommitment)", keyCommitment("0x" + n.get("pub")) === "0x" + n.get("commitment"));
ok("the deterministic signature under csd/tx/v1 is byte for byte sig_det", hx(signTxDigestDeterministic(digest, key.secretKey)) === "0x" + n.get("sig_det"));
ok("sig_det and sig_hedged verify", verifyTxDigest(digest, h(n.get("sig_det")!), key.publicKey) && verifyTxDigest(digest, h(n.get("sig_hedged")!), key.publicKey));
for (const k of ["sig_noctx", "sig_internal", "sig_prehash"]) ok(`${k} is refused`, !verifyTxDigest(digest, h(n.get(k)!), key.publicKey));

console.log("nist_slh_sha2_128s_sigver.txt: NIST's verdict on each test:");
const dash = (s: string) => (s === "-" ? "" : s);
const nist = lines("nist_slh_sha2_128s_sigver.txt").map((l) => l.split(" "));
ok("the file holds tests", nist.length > 0);
for (const [tcId, expected, pk, msg, ctx, sig] of nist)
  ok(`tcId ${tcId}: ${expected === "1" ? "accepted" : "refused"}`, verifyPure(h(dash(sig!)), h(dash(msg!)), h(pk!), h(dash(ctx!))) === (expected === "1"));

console.log("the transactions shared by the node and the kit:");
const txOf = (f: string) => { const m = fields(f, " "); return { m, bytes: h(m.get("tx")!) }; };
function newFormInputs(bytes: Uint8Array): boolean[] {
  const tx = deserialize(bytes), digest32 = hb(sighash(tx));
  let pub: Uint8Array | null = null;
  return tx.inputs.map((i) => {
    const a = parseSigArea(hb(i.scriptSig));
    if (a?.form === "new") { pub = a.pub; return verifyTxDigest(digest32, a.sig, a.pub); }
    return a?.form === "same" && pub !== null;
  });
}
const node = txOf("pq_node_tx.txt"), kit = txOf("pq_kit_tx.txt"), refused = txOf("pq_refused_form_byte.txt");
const nodeArea = parseSigArea(hb(deserialize(node.bytes).inputs[0]!.scriptSig));
ok("pq_node_tx: input 0 is a new-form area whose key has the file's commitment, and its signature verifies",
  nodeArea?.form === "new" && keyCommitment(hx(nodeArea.pub)) === "0x" + node.m.get("commitment") && newFormInputs(node.bytes).every(Boolean));
ok("pq_kit_tx: a new-form first input and a same-key second, the signature verifying", newFormInputs(kit.bytes).join() === "true,true");
const at = Number(refused.m.get("byte"));
const back = refused.bytes.slice(); back[at] = 1;
ok("pq_refused_form_byte: input 0's area with the first byte 3 is no signature area, and with 1 it is pq_kit_tx",
  parseSigArea(hb(deserialize(refused.bytes).inputs[0]!.scriptSig)) === null && refused.bytes[at] === 3 && hx(back) === hx(kit.bytes));

console.log(`\n${fail === 0 ? "ALL PASS" : "FAILURES"}: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
