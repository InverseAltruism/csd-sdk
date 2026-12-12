// Opt-in: verifyTx against the node's own fixture files, read from a local checkout of compute-substrate (its
// tests/fixtures directory) named by CSD_UPSTREAM_PQ_FIXTURES, as test/upstream-fixtures.test.ts reads them. Those files
// carry no licence, so they are never committed here; this test is skipped when the variable is unset.
//   CSD_UPSTREAM_PQ_FIXTURES=<compute-substrate>/tests/fixtures pnpm --filter @inversealtruism/csd-slh test:upstream
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MIN_FEE_TX, deserialize, hb, hx, serialize, type Tx } from "@inversealtruism/csd-codec";
import { newAddress } from "@inversealtruism/csd-crypto";
import { parseSigArea } from "../src/sigarea.js";
import { verifyTx, type SpentCoin, type TxVerdict } from "../src/verifytx.js";

const dir = process.env.CSD_UPSTREAM_PQ_FIXTURES;
if (!dir) {
  console.log("SKIPPED: CSD_UPSTREAM_PQ_FIXTURES is unset (a release-gate step: docs/release.md)");
  process.exit(0);
}
let pass = 0, fail = 0;
const ok = (n: string, c: boolean) => { c ? pass++ : fail++; console.log(`  ${c ? "✅" : "❌"} ${n}`); };
const show = (v: TxVerdict) => (v.ok ? `admitted, fee ${v.fee}` : v.code);
const lines = (f: string) => readFileSync(join(dir, f), "utf8").split("\n").filter((l) => l !== "" && !l.startsWith("#"));
const fields = (f: string) => new Map(lines(f).map((l) => { const i = l.indexOf(" "); return [l.slice(0, i), l.slice(i + 1)] as const; }));
const FROM_H = { height: 1_000, pqHeight: 1_000, keyRecordsFrom: 1_000 }, BEFORE = { height: 1_000, pqHeight: null, keyRecordsFrom: null };
const coin = (address: string, value: bigint): SpentCoin => ({ address, value, coinbase: false, height: 1 });
const outSum = (tx: Tx) => tx.outputs.reduce((s, o) => s + BigInt(o.value), 0n);
const floorOf = (tx: Tx) => { const n = BigInt(serialize(tx).length); return n > BigInt(MIN_FEE_TX) ? n : BigInt(MIN_FEE_TX); };
const outpoints = (tx: Tx) => tx.inputs.map((i) => `${i.prevTxid.slice(2)}:${i.vout}`);

console.log("pq_kit_tx.txt and pq_refused_form_byte.txt: two coins of a new address, the new form and the byte 2:");
const kit = fields("pq_kit_tx.txt"), kitTx = deserialize(hb("0x" + kit.get("tx")!));
const kitArea = parseSigArea(hb(kitTx.inputs[0]!.scriptSig));
ok("the file's coins are the transaction's outpoints", outpoints(kitTx).join() === [kit.get("coin1"), kit.get("coin2")].join());
const kitAddr = kitArea?.form === "new" ? newAddress(hx(kitArea.pub)) : "";
// The file says the transaction pays the minimum from H: coins summing to its outputs and its floor.
const kitCoins = (fee: bigint) => [coin(kitAddr, outSum(kitTx) + fee - 10_000n), coin(kitAddr, 10_000n)];
const kitV = verifyTx(kitTx, { ...FROM_H, coins: kitCoins(floorOf(kitTx)), keys: new Map() });
ok(`from H, admitted paying its floor of ${floorOf(kitTx)} (${show(kitV)})`, kitV.ok && kitV.fee === floorOf(kitTx));
ok("one under its floor: fee-below-floor", show(verifyTx(kitTx, { ...FROM_H, coins: kitCoins(floorOf(kitTx) - 1n), keys: new Map() })) === "fee-below-floor");
ok("before H: area-length", show(verifyTx(kitTx, { ...BEFORE, coins: kitCoins(floorOf(kitTx)), keys: new Map() })) === "area-length");
const refused = fields("pq_refused_form_byte.txt"), refusedTx = deserialize(hb("0x" + refused.get("tx")!));
const rv = verifyTx(refusedTx, { ...FROM_H, coins: kitCoins(floorOf(kitTx)), keys: new Map() });
ok(`the node refuses it with "${refused.get("refused")}"; verifyTx: first-input-form (${show(rv)})`, show(rv) === "first-input-form");

console.log("pq_node_tx.txt: an old address bound by a key record, spent in the new form:");
const node = fields("pq_node_tx.txt"), nodeTx = deserialize(hb("0x" + node.get("tx")!));
const nodeAddr = "0x" + node.get("address")!, bound = new Map([[nodeAddr, "0x" + node.get("commitment")!]]);
ok("the file's coin is the transaction's outpoint", outpoints(nodeTx).join() === node.get("coin"));
const nodeCoins = (fee: bigint) => [coin(nodeAddr, outSum(nodeTx) + fee)];
const nv = verifyTx(nodeTx, { ...FROM_H, coins: nodeCoins(floorOf(nodeTx)), keys: bound });
ok(`from H with the record, admitted paying its floor (${show(nv)})`, nv.ok && nv.fee === floorOf(nodeTx));
ok("without the record: pubkey-hash-mismatch", show(verifyTx(nodeTx, { ...FROM_H, coins: nodeCoins(floorOf(nodeTx)), keys: new Map() })) === "pubkey-hash-mismatch");
ok("with a record committing to another key: key-not-committed",
  show(verifyTx(nodeTx, { ...FROM_H, coins: nodeCoins(floorOf(nodeTx)), keys: new Map([[nodeAddr, "0x" + "ab".repeat(32)]]) })) === "key-not-committed");

console.log("mainnet_sighash_corpus.txt: mined transactions with the coins they spend, before H:");
const corpus = lines("mainnet_sighash_corpus.txt").map((l) => l.split(" "));
ok(`the file holds ${corpus.length} transactions`, corpus.length > 0);
let admitted = 0, feesMatch = 0, flipped = 0;
for (const [hex, ...spent] of corpus) {
  const tx = deserialize(hb("0x" + hex!));
  const coins = spent.map((s) => { const [v, spk] = s.split(":"); return coin("0x" + spk!, BigInt(v!)); });
  const v = verifyTx(tx, { ...BEFORE, coins, keys: new Map() });
  if (v.ok) admitted++;
  if (v.ok && v.fee === coins.reduce((s, c) => s + c.value, 0n) - outSum(tx)) feesMatch++;
  const area = hb(tx.inputs[0]!.scriptSig);
  area[10]! ^= 1;
  const bad = { ...tx, inputs: [{ ...tx.inputs[0]!, scriptSig: hx(area) }, ...tx.inputs.slice(1)] };
  if (show(verifyTx(bad, { ...BEFORE, coins, keys: new Map() })) === "bad-ecdsa-signature") flipped++;
}
ok(`every one admitted (${admitted} of ${corpus.length})`, admitted === corpus.length);
ok(`every fee is its coins less its outputs (${feesMatch} of ${corpus.length})`, feesMatch === corpus.length);
ok(`with a bit of input 0's signature flipped, every one refused as bad-ecdsa-signature (${flipped} of ${corpus.length})`, flipped === corpus.length);

console.log(`\n${fail === 0 ? "ALL PASS" : "FAILURES"}: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
