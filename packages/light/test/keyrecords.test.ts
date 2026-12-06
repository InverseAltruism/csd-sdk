// The reader's key-record fold (keyrecords.ts) against csd-vectors' fold cases, written by hand from the node's rule
// (src/state/keys.rs apply_key_record), and keyRecordCommitment against the frozen key-record set.
import { deserialize, hb, txid, type Tx } from "@inversealtruism/csd-codec";
import { KEY_RECORD_BAD_TEXTS, KEY_RECORD_BINDING_TX, KEY_RECORD_FOLD_CASES, KEY_RECORD_KEY_A, KEY_RECORD_REFUSED_RULES } from "@inversealtruism/csd-vectors";
import { applyKeyRecords, keyRecordCommitment, type KeyBinding, type KeyRecordEntry } from "../src/index.js";

let pass = 0, fail = 0;
const ok = (n: string, c: boolean, detail = "") => { c ? pass++ : fail++; console.log(`  ${c ? "✅" : "❌"} ${n}${c || !detail ? "" : `\n      ${detail}`}`); };
const throws = (f: () => unknown) => { try { f(); return false; } catch { return true; } };
const rows = (m: Map<string, KeyBinding>) => [...m].map(([address, b]) => ({ address, ...b })).sort((a, b) => (a.address < b.address ? -1 : 1));
const RULES = { keyRecordsFrom: 1000, pqHeight: 2000 };

for (const c of KEY_RECORD_FOLD_CASES) {
  const got = rows(applyKeyRecords(new Map(), c.entries as KeyRecordEntry[], c.rules));
  const want = c.expected.map(({ address, commitment, txid, height }) => ({ address, commitment, txid, height }));
  ok(`fold: ${c.name}`, JSON.stringify(got) === JSON.stringify(want), JSON.stringify(got));
  ok(`fold: ${c.name}: each entry's txid is its body's`, c.entries.every((e) => txid(e.tx as Tx) === e.txid));
}
for (const r of KEY_RECORD_REFUSED_RULES) ok(`rules refused: ${r.name}`, throws(() => applyKeyRecords(new Map(), [], r.rules)));

// A named H needs a K above 0 (the node's params: PQ_ACTIVATION_HEIGHT == u64::MAX || KEY_RECORDS_FROM_HEIGHT > 0).
const one = KEY_RECORD_FOLD_CASES[0]!.entries as KeyRecordEntry[];
ok("H named with K null or 0 is refused before any entry is read",
  throws(() => applyKeyRecords(new Map(), one, { keyRecordsFrom: null, pqHeight: 2000 })) && throws(() => applyKeyRecords(new Map(), one, { keyRecordsFrom: 0, pqHeight: 2000 })));
ok("paired: H and K both named, K above 0, folds the record", applyKeyRecords(new Map(), one, { keyRecordsFrom: 1, pqHeight: 2000 }).size === 1 &&
  applyKeyRecords(new Map(), one, RULES).get(KEY_RECORD_BINDING_TX.author)?.commitment === KEY_RECORD_KEY_A.commitment);
ok("H unnamed with K at 0 or null is no refusal and binds nothing",
  applyKeyRecords(new Map(), one, { keyRecordsFrom: 0, pqHeight: null }).size === 0 && applyKeyRecords(new Map(), one, { keyRecordsFrom: null, pqHeight: null }).size === 0);

// The fold continues from a state: two halves give the whole, and the state passed in is not changed.
for (const c of KEY_RECORD_FOLD_CASES.filter((x) => x.entries.length > 1)) {
  const es = c.entries as KeyRecordEntry[], mid = Math.floor(es.length / 2);
  const first = applyKeyRecords(new Map(), es.slice(0, mid), c.rules), before = JSON.stringify(rows(first));
  const whole = applyKeyRecords(first, es.slice(mid), c.rules);
  ok(`fold in two parts equals one: ${c.name}`, JSON.stringify(rows(whole)) === JSON.stringify(rows(applyKeyRecords(new Map(), es, c.rules))) &&
    JSON.stringify(rows(first)) === before);
}

const bound = KEY_RECORD_BINDING_TX, X = bound.author;
const entry = (height: number, author: string = X): KeyRecordEntry => ({ tx: bound.tx as Tx, author, height });
ok("an entry below the one before it is refused", throws(() => applyKeyRecords(new Map(), [entry(1001), entry(1000)], RULES)));
ok("an author that is not a lowercase 0x address is refused", throws(() => applyKeyRecords(new Map(), [entry(1000, X.toUpperCase().replace("0X", "0x"))], RULES)) &&
  throws(() => applyKeyRecords(new Map(), [entry(1000, "")], RULES)));
ok("an entry height that is not a height is refused", [-1, 1.5, Number.NaN].every((h) => throws(() => applyKeyRecords(new Map(), [entry(h)], RULES))));

// keyRecordCommitment on the call shape a reader has: the body decoded from the node's bytes (u64 values as bigint).
const decoded = deserialize(hb(bound.bytes));
ok("the frozen binding transaction, decoded from its 279 bytes, is a key record of key A", keyRecordCommitment(decoded) === KEY_RECORD_KEY_A.commitment &&
  typeof (decoded.app as { expiresEpoch: unknown }).expiresEpoch === "bigint");
const withApp = (app: Partial<Extract<Tx["app"], { type: "Propose" }>>): Tx => ({ ...decoded, app: { ...(decoded.app as Extract<Tx["app"], { type: "Propose" }>), ...app } });
ok("each text that is not exactly the 17 bytes is no key record",
  KEY_RECORD_BAD_TEXTS.every((t) => keyRecordCommitment(withApp({ uri: new TextDecoder().decode(hb(t.bytes)) })) === null));
ok("an expiry of 2^32 is no key record, as a bigint and as a number; 2^32 - 1 is one",
  keyRecordCommitment(withApp({ expiresEpoch: 2n ** 32n })) === null && keyRecordCommitment(withApp({ expiresEpoch: 2 ** 32 })) === null &&
  keyRecordCommitment(withApp({ expiresEpoch: 2n ** 32n - 1n })) === KEY_RECORD_KEY_A.commitment);
ok("another topic is no key record", ["csd.keys", "CSD.key", "", "cairnx:v1"].every((domain) => keyRecordCommitment(withApp({ domain })) === null));
ok("a payment and an attestation are no key record", keyRecordCommitment({ ...decoded, app: { type: "None" } }) === null &&
  keyRecordCommitment({ ...decoded, app: { type: "Attest", proposalId: KEY_RECORD_KEY_A.commitment, score: 1, confidence: 1 } }) === null);
ok("the commitment is lowercase with 0x whatever case the body carries", keyRecordCommitment(withApp({ payloadHash: KEY_RECORD_KEY_A.commitment.toUpperCase().replace("0X", "0x") })) === KEY_RECORD_KEY_A.commitment);

console.log(`\n${fail === 0 ? "ALL PASS" : "FAILURES"}: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
