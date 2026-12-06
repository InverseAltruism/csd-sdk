// Key-record cross-language differential: csd-vectors' frozen key-record set and fold cases, run through the shipping
// JS (csd-crypto keyCommitment and newAddress, csd-light keyRecordCommitment and applyKeyRecords) and the independent
// Python reference (keyrecord_ref.py, which parses each record from its payload bytes), each against the vectors.
// Exits 1 on any disagreement. Run: node conformance/keyrecord-crosslang.mjs (after pnpm -r build).
import { spawnSync } from "node:child_process";
import { serialize } from "../packages/codec/dist/index.js";
import { keyCommitment, newAddress } from "../packages/crypto/dist/index.js";
import { applyKeyRecords, keyRecordCommitment } from "../packages/light/dist/index.js";
import { KEY_RECORD_BINDING_TX, KEY_RECORD_FOLD_CASES, KEY_RECORD_KEYS, KEY_RECORD_REFUSED_RULES } from "../packages/vectors/dist/index.js";

let pass = 0, fail = 0;
const ok = (name, c, detail = "") => { if (c) pass++; else { fail++; console.error(`  FAIL ${name} ${detail}`); } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const hex = (b) => "0x" + Buffer.from(b).toString("hex");

const gen = spawnSync(process.execPath, [new URL("./gen-keyrecord-vectors.mjs", import.meta.url).pathname, "--check"], { encoding: "utf8" });
ok("csd-vectors' fold cases are the generator's output", gen.status === 0, gen.stdout + gen.stderr);

const BAD_PUBS = ["0x" + "20".repeat(31), "0x" + "20".repeat(33), "0x" + "zz".repeat(32), ""];
const entries = KEY_RECORD_FOLD_CASES.flatMap((c) => c.entries);
// The bytes of a payload as the codec writes them: the tail of the transaction's encoding.
const appBytesOf = (tx, n) => { const b = serialize(tx); return hex(b.subarray(b.length - n)); };
const job = {
  pubs: KEY_RECORD_KEYS.map((k) => k.pub32),
  badPubs: BAD_PUBS,
  records: [...KEY_RECORD_KEYS.map((k) => k.record), ...entries.map((e) => e.appBytes)],
  folds: KEY_RECORD_FOLD_CASES.map((c) => ({ rules: c.rules, entries: c.entries.map(({ author, height, txid, appBytes }) => ({ author, height, txid, appBytes })) })),
  refusedRules: KEY_RECORD_REFUSED_RULES.map((r) => r.rules),
};
const py = spawnSync("python3", ["-I", new URL("./keyrecord_ref.py", import.meta.url).pathname], { input: JSON.stringify(job), encoding: "utf8" });
if (py.status !== 0) { console.error("keyrecord_ref.py failed:", py.stderr); process.exit(1); }
const p = JSON.parse(py.stdout);

for (const [i, k] of KEY_RECORD_KEYS.entries()) {
  ok(`key ${k.name}: JS commitment and new address`, keyCommitment(k.pub32) === k.commitment && newAddress(k.pub32) === k.newAddress);
  ok(`key ${k.name}: Python commitment and new address`, p.keys[i].commitment === k.commitment && p.keys[i].newAddress === k.newAddress);
  ok(`key ${k.name}: Python reads the 84-byte record's commitment`, p.records[i] === k.commitment);
  const tx = { ...KEY_RECORD_BINDING_TX.tx, app: { ...KEY_RECORD_BINDING_TX.tx.app, payloadHash: k.commitment } };
  ok(`key ${k.name}: the codec writes the 84-byte record and JS reads its commitment`, appBytesOf(tx, 84) === k.record && keyRecordCommitment(tx) === k.commitment);
}
for (const [i, b] of BAD_PUBS.entries()) {
  let js = "accepted";
  try { keyCommitment(b); } catch { js = "refused"; }
  ok(`a key of ${b.length} hex characters is refused by both`, js === "refused" && p.badPubs[i] === "refused", `JS ${js}, Python ${p.badPubs[i]}`);
}
for (const [i, e] of entries.entries()) {
  const js = keyRecordCommitment(e.tx), py0 = p.records[KEY_RECORD_KEYS.length + i];
  ok(`entry ${e.txid}: JS and Python read the same record`, js === py0 && appBytesOf(e.tx, (e.appBytes.length - 2) / 2) === e.appBytes, `JS ${js}, Python ${py0}`);
}
for (const [i, c] of KEY_RECORD_FOLD_CASES.entries()) {
  const js = [...applyKeyRecords(new Map(), c.entries, c.rules)].map(([address, b]) => ({ address, ...b })).sort((a, b) => (a.address < b.address ? -1 : 1));
  const want = c.expected.map(({ address, commitment, txid, height }) => ({ address, commitment, txid, height }));
  ok(`fold "${c.name}": JS`, same(js, want), JSON.stringify(js));
  ok(`fold "${c.name}": Python`, same(p.folds[i], want), JSON.stringify(p.folds[i]));
}
for (const [i, r] of KEY_RECORD_REFUSED_RULES.entries()) {
  let js = "accepted";
  try { applyKeyRecords(new Map(), [], r.rules); } catch { js = "refused"; }
  ok(`rules "${r.name}" are refused by both`, js === "refused" && p.refused[i] === "refused", `JS ${js}, Python ${p.refused[i]}`);
}

console.log(`keyrecord-crosslang: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
