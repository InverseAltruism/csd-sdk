// Key-record cross-language differential: csd-vectors' frozen key-record set and fold cases, run through the shipping
// JS (csd-crypto keyCommitment and newAddress, csd-light keyRecordCommitment, keyRecordShapeCommitment and
// applyKeyRecords) and the independent Python reference (keyrecord_ref.py, which reads each transaction from its bytes
// and derives its txid, record and locktime),
// each against the vectors. Exits 1 on any disagreement. Run: node conformance/keyrecord-crosslang.mjs (after pnpm -r build).
import { spawnSync } from "node:child_process";
import { deserialize, hb, hx, serialize, txid } from "../packages/codec/dist/index.js";
import { keyCommitment, newAddress } from "../packages/crypto/dist/index.js";
import { applyKeyRecords, keyRecordCommitment, keyRecordShapeCommitment } from "../packages/light/dist/index.js";
import { KEY_RECORD_BINDING_TX, KEY_RECORD_BINDING_TX_700, KEY_RECORD_FOLD_CASES, KEY_RECORD_KEYS, KEY_RECORD_REFUSED_FOLDS } from "../packages/vectors/dist/index.js";

let pass = 0, fail = 0;
const ok = (name, c, detail = "") => { if (c) pass++; else { fail++; console.error(`  FAIL ${name} ${detail}`); } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const verdict = (f) => { try { f(); return "accepted"; } catch { return "refused"; } };

const gen = spawnSync(process.execPath, [new URL("./gen-keyrecord-vectors.mjs", import.meta.url).pathname, "--check"], { encoding: "utf8" });
ok("csd-vectors' fold cases are the generator's output", gen.status === 0, gen.stdout + gen.stderr);

// Keys Python and JS must both refuse: wrong lengths, not hex, hex without 0x, upper case, whitespace inside.
const pubA = KEY_RECORD_KEYS[0].pub32;
const BAD_PUBS = ["0x" + "20".repeat(31), "0x" + "20".repeat(33), "0x" + "zz".repeat(32), "", pubA.slice(2), pubA.slice(0, 10) + " " + pubA.slice(10),
  KEY_RECORD_KEYS[1].pub32.toUpperCase().replace("0X", "0x"), "20" + pubA.slice(2)];
const entries = KEY_RECORD_FOLD_CASES.flatMap((c) => c.entries);
// Transactions both must refuse: a trailing byte, a truncated body.
const BAD_TXS = [KEY_RECORD_BINDING_TX.bytes + "00", KEY_RECORD_BINDING_TX.bytes.slice(0, -2)];
// An entry with sources goes to the reference without its author, which the reference derives from them alone.
const plain = (c) => ({ rules: c.rules, start: c.start, entries: c.entries.map(({ author, height, pos, txBytes, sources }) => ({ height, pos, txBytes, ...(sources ? { sources } : { author }) })) });
const job = {
  pubs: KEY_RECORD_KEYS.map((k) => k.pub32),
  badPubs: BAD_PUBS,
  records: KEY_RECORD_KEYS.map((k) => k.record),
  txs: [KEY_RECORD_BINDING_TX.bytes, KEY_RECORD_BINDING_TX_700.bytes, ...entries.map((e) => e.txBytes), ...BAD_TXS],
  folds: KEY_RECORD_FOLD_CASES.map(plain),
  refusedFolds: KEY_RECORD_REFUSED_FOLDS.map(plain),
};
const py = spawnSync("python3", ["-I", new URL("./keyrecord_ref.py", import.meta.url).pathname], { input: JSON.stringify(job), encoding: "utf8" });
if (py.status !== 0) { console.error("keyrecord_ref.py failed:", py.stderr); process.exit(1); }
const p = JSON.parse(py.stdout);

for (const [i, k] of KEY_RECORD_KEYS.entries()) {
  ok(`key ${k.name}: JS commitment and new address`, keyCommitment(k.pub32) === k.commitment && newAddress(k.pub32) === k.newAddress);
  ok(`key ${k.name}: Python commitment and new address`, p.keys[i].commitment === k.commitment && p.keys[i].newAddress === k.newAddress);
  ok(`key ${k.name}: Python reads the 84-byte record's commitment`, p.records[i] === k.commitment);
  const tx = { ...KEY_RECORD_BINDING_TX.tx, app: { ...KEY_RECORD_BINDING_TX.tx.app, payloadHash: k.commitment } };
  const bytes = serialize(tx);
  const tx700 = { ...KEY_RECORD_BINDING_TX_700.tx, app: tx.app };
  ok(`key ${k.name}: the codec writes the 84-byte record and JS reads its commitment, as a key record only with locktime K`,
    hx(bytes.subarray(bytes.length - 84)) === k.record && keyRecordShapeCommitment(tx.app) === k.commitment &&
    keyRecordCommitment(tx700, 700) === k.commitment && keyRecordCommitment(tx, 700) === null);
}
for (const [i, b] of BAD_PUBS.entries()) {
  const js = [verdict(() => keyCommitment(b)), verdict(() => newAddress(b))];
  ok(`a key ${JSON.stringify(b.slice(0, 14))}... is refused by both, commitment and new address`, same(js, ["refused", "refused"]) && same(p.badPubs[i], ["refused", "refused"]),
    `JS ${js}, Python ${p.badPubs[i]}`);
}
const txs = [{ tx: KEY_RECORD_BINDING_TX.tx, txid: KEY_RECORD_BINDING_TX.txid, txBytes: KEY_RECORD_BINDING_TX.bytes },
  { tx: KEY_RECORD_BINDING_TX_700.tx, txid: KEY_RECORD_BINDING_TX_700.txid, txBytes: KEY_RECORD_BINDING_TX_700.bytes }, ...entries];
for (const [i, e] of txs.entries()) {
  const back = deserialize(hb(e.txBytes));
  const js = { txid: txid(back), commitment: keyRecordShapeCommitment(back.app), locktime: back.locktime };
  ok(`tx ${e.txid}: JS and Python derive the same txid and record from its bytes`, same(js, p.txs[i]) && js.txid === e.txid && hx(serialize(e.tx)) === e.txBytes,
    `JS ${JSON.stringify(js)}, Python ${JSON.stringify(p.txs[i])}`);
}
for (const [i, b] of BAD_TXS.entries()) {
  ok(`malformed transaction bytes ${i}: refused by both`, verdict(() => deserialize(hb(b))) === "refused" && p.txs[txs.length + i] === "refused");
}
// A start without `seen` stays without it, as a state saved before the set existed.
const stateOf = (s) => ({ keys: new Map(s.keys.map(({ address, ...b }) => [address, b])), ...(s.seen ? { seen: new Set(s.seen) } : {}), last: s.last });
const view = (s) => ({ keys: [...s.keys].map(([address, b]) => ({ address, ...b })).sort((a, b) => (a.address < b.address ? -1 : 1)), seen: [...s.seen].sort(), last: s.last });
for (const [i, c] of KEY_RECORD_FOLD_CASES.entries()) {
  // Each entry without its txid, so the fold derives it from the body as the reference derives it from the bytes.
  const js = view(applyKeyRecords(stateOf(c.start), c.entries.map(({ tx, author, height, pos }) => ({ tx, author, height, pos })), c.rules));
  const want = { keys: c.expected.keys.map(({ address, commitment, txid, height, pos }) => ({ address, commitment, txid, height, pos })), seen: c.expected.seen, last: c.expected.last };
  ok(`fold "${c.name}": JS`, same(js, want), JSON.stringify(js));
  ok(`fold "${c.name}": Python`, same(p.folds[i], want), JSON.stringify(p.folds[i]));
}
for (const [i, r] of KEY_RECORD_REFUSED_FOLDS.entries()) {
  const js = verdict(() => applyKeyRecords(stateOf(r.start), r.entries, r.rules));
  ok(`refused "${r.name}": by both`, js === "refused" && p.refused[i] === "refused", `JS ${js}, Python ${p.refused[i]}`);
}

console.log(`keyrecord-crosslang: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
