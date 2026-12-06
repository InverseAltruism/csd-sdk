// The reader's key-record fold (keyrecords.ts) against csd-vectors' fold cases, written by hand from the node's rule
// (src/state/keys.rs apply_key_record), and keyRecordCommitment against the frozen key-record set.
import { deserialize, hb, hx, serialize, txid, type Tx } from "@inversealtruism/csd-codec";
import {
  KEY_RECORD_BAD_TEXTS, KEY_RECORD_BINDING_TX, KEY_RECORD_FOLD_CASES, KEY_RECORD_KEY_A, KEY_RECORD_REFUSED_FOLDS,
  type KeyRecordFoldState,
} from "@inversealtruism/csd-vectors";
import { applyKeyRecords, emptyKeyRecordState, keyRecordCommitment, type KeyRecordEntry, type KeyRecordState } from "../src/index.js";

let pass = 0, fail = 0;
const ok = (n: string, c: boolean, detail = "") => { c ? pass++ : fail++; console.log(`  ${c ? "✅" : "❌"} ${n}${c || !detail ? "" : `\n      ${detail}`}`); };
const throws = (f: () => unknown) => { try { f(); return false; } catch { return true; } };
const stateOf = (s: KeyRecordFoldState): KeyRecordState =>
  ({ keys: new Map(s.keys.map(({ address, ...b }) => [address, b])), last: s.last });
const view = (s: KeyRecordState) => ({ keys: [...s.keys].map(([address, b]) => ({ address, ...b })).sort((a, b) => (a.address < b.address ? -1 : 1)), last: s.last });
const RULES = { keyRecordsFrom: 1000, pqHeight: 2000 };

for (const c of KEY_RECORD_FOLD_CASES) {
  const got = view(applyKeyRecords(stateOf(c.start), c.entries as KeyRecordEntry[], c.rules));
  const want = { keys: c.expected.keys.map(({ address, commitment, txid, height, pos }) => ({ address, commitment, txid, height, pos })), last: c.expected.last };
  ok(`fold: ${c.name}`, JSON.stringify(got) === JSON.stringify(want), JSON.stringify(got));
  ok(`fold: ${c.name}: each entry's txid and bytes are its body's`, c.entries.every((e) => txid(e.tx as Tx) === e.txid && hx(serialize(e.tx as Tx)) === e.txBytes));
}
for (const r of KEY_RECORD_REFUSED_FOLDS) ok(`refused: ${r.name}`, throws(() => applyKeyRecords(stateOf(r.start), r.entries as KeyRecordEntry[], r.rules)));

// A named H needs a K above 0 (the node's params: PQ_ACTIVATION_HEIGHT == u64::MAX || KEY_RECORDS_FROM_HEIGHT > 0).
const one = KEY_RECORD_FOLD_CASES[0]!.entries as KeyRecordEntry[], X = KEY_RECORD_BINDING_TX.author;
ok("H named with K null or 0 is refused before any entry is read",
  throws(() => applyKeyRecords(emptyKeyRecordState(), one, { keyRecordsFrom: null, pqHeight: 2000 })) &&
  throws(() => applyKeyRecords(emptyKeyRecordState(), one, { keyRecordsFrom: 0, pqHeight: 2000 })));
ok("K above H is refused", throws(() => applyKeyRecords(emptyKeyRecordState(), [], { keyRecordsFrom: 2001, pqHeight: 2000 })));
ok("paired: H and K both named, K above 0 and at most H, folds the record",
  applyKeyRecords(emptyKeyRecordState(), one, { keyRecordsFrom: 1, pqHeight: 2000 }).keys.size === 1 &&
  applyKeyRecords(emptyKeyRecordState(), one, { keyRecordsFrom: 1000, pqHeight: 1000 }).keys.get(X)?.commitment === KEY_RECORD_KEY_A.commitment);
ok("H unnamed: K null binds nothing, a named K binds the first record",
  applyKeyRecords(emptyKeyRecordState(), one, { keyRecordsFrom: null, pqHeight: null }).keys.size === 0 &&
  applyKeyRecords(emptyKeyRecordState(), one, { keyRecordsFrom: 1, pqHeight: null }).keys.get(X)?.commitment === KEY_RECORD_KEY_A.commitment);
ok("K at 0 is refused with H unnamed and with H named: it is an unnamed K read as a number",
  throws(() => applyKeyRecords(emptyKeyRecordState(), one, { keyRecordsFrom: 0, pqHeight: null })) &&
  throws(() => applyKeyRecords(emptyKeyRecordState(), [], { keyRecordsFrom: 0, pqHeight: 0 })));

// The fold continues from a state: every split of a case's entries into two calls gives the whole, the state passed in
// is not changed, and the second call refuses what the first already passed.
for (const c of KEY_RECORD_FOLD_CASES.filter((x) => x.entries.length > 1)) {
  const es = c.entries as KeyRecordEntry[], whole = JSON.stringify(view(applyKeyRecords(stateOf(c.start), es, c.rules)));
  const splits = es.slice(1).map((_, i) => {
    const first = applyKeyRecords(stateOf(c.start), es.slice(0, i + 1), c.rules), before = JSON.stringify(view(first));
    const rest = applyKeyRecords(first, es.slice(i + 1), c.rules);
    return JSON.stringify(view(rest)) === whole && JSON.stringify(view(first)) === before && throws(() => applyKeyRecords(first, es.slice(i), c.rules));
  });
  ok(`fold in two calls equals one, at every split, and refuses a repeated entry: ${c.name}`, splits.every(Boolean));
}

const bound = KEY_RECORD_BINDING_TX;
const entry = (height: number, pos: number, author: string = X): KeyRecordEntry => ({ tx: bound.tx as Tx, author, height, pos });
ok("an entry at the position of the one before, or lower in its block, is refused",
  throws(() => applyKeyRecords(emptyKeyRecordState(), [entry(1000, 2), entry(1000, 2)], RULES)) &&
  throws(() => applyKeyRecords(emptyKeyRecordState(), [entry(1000, 2), entry(1000, 1)], RULES)));
ok("paired: a higher position in the same block and a lower one in the next block are taken",
  applyKeyRecords(emptyKeyRecordState(), [entry(1000, 2), entry(1000, 3), entry(1001, 1)], RULES).last?.pos === 1);
ok("an entry height or position that is not one is refused",
  [-1, 1.5, Number.NaN].every((h) => throws(() => applyKeyRecords(emptyKeyRecordState(), [entry(h, 1)], RULES)) &&
    throws(() => applyKeyRecords(emptyKeyRecordState(), [entry(1000, h)], RULES))));
ok("a state key that is not an address as the node writes it is refused, and so is a last position that is not one",
  throws(() => applyKeyRecords({ keys: new Map([[X.toUpperCase().replace("0X", "0x"), { commitment: KEY_RECORD_KEY_A.commitment, txid: bound.txid, height: 1000, pos: 1 }]]), last: null }, [], RULES)) &&
  throws(() => applyKeyRecords({ keys: new Map(), last: { height: -1, pos: 0 } }, [], RULES)));
ok("the state passed in is not changed", (() => { const s = emptyKeyRecordState(); applyKeyRecords(s, one, RULES); return s.keys.size === 0 && s.last === null; })());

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
ok("a negative or fractional expiry is no key record", [-1, -1n, 1.5].every((e) => keyRecordCommitment(withApp({ expiresEpoch: e as number })) === null));
ok("another topic is no key record", ["csd.keys", "CSD.key", "", "cairnx:v1"].every((domain) => keyRecordCommitment(withApp({ domain })) === null));
ok("a payment and an attestation are no key record", keyRecordCommitment({ ...decoded, app: { type: "None" } }) === null &&
  keyRecordCommitment({ ...decoded, app: { type: "Attest", proposalId: KEY_RECORD_KEY_A.commitment, score: 1, confidence: 1 } }) === null);
ok("the commitment is lowercase with 0x whatever case the body carries", keyRecordCommitment(withApp({ payloadHash: KEY_RECORD_KEY_A.commitment.toUpperCase().replace("0X", "0x") })) === KEY_RECORD_KEY_A.commitment);
ok("a payload_hash that is not 32 bytes of hex throws, as documented",
  ["0x" + "ab".repeat(31), "0x" + "ab".repeat(33), "0x" + "zz".repeat(32)].every((payloadHash) => throws(() => keyRecordCommitment(withApp({ payloadHash })))));

console.log(`\n${fail === 0 ? "ALL PASS" : "FAILURES"}: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
