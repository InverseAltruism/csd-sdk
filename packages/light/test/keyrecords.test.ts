// The reader's key-record fold (keyrecords.ts) against csd-vectors' fold cases, written by hand from the node's rule
// (src/state/keys.rs apply_key_record), and keyRecordCommitment against the frozen key-record set: a key record is the
// payload in a transaction whose locktime is K.
import { deserialize, hb, hx, serialize, txid, type Tx } from "@inversealtruism/csd-codec";
import {
  KEY_RECORD_BAD_TEXTS, KEY_RECORD_BINDING_TX, KEY_RECORD_BINDING_TX_700, KEY_RECORD_FOLD_CASES, KEY_RECORD_KEY_A, KEY_RECORD_KEY_B, KEY_RECORD_REFUSED_FOLDS,
  type KeyRecordFoldStart,
} from "@inversealtruism/csd-vectors";
import { applyKeyRecords, emptyKeyRecordState, keyRecordCommitment, keyRecordShapeCommitment, type KeyRecordEntry, type KeyRecordState } from "../src/index.js";

let pass = 0, fail = 0;
const ok = (n: string, c: boolean, detail = "") => { c ? pass++ : fail++; console.log(`  ${c ? "✅" : "❌"} ${n}${c || !detail ? "" : `\n      ${detail}`}`); };
const throws = (f: () => unknown) => { try { f(); return false; } catch { return true; } };
// A start without `seen` stays without it, as a state saved before the set existed.
const stateOf = (s: KeyRecordFoldStart): KeyRecordState =>
  ({ keys: new Map(s.keys.map(({ address, ...b }) => [address, b])), ...(s.seen ? { seen: new Set(s.seen) } : {}), last: s.last }) as KeyRecordState;
const view = (s: KeyRecordState) => ({ keys: [...s.keys].map(([address, b]) => ({ address, ...b })).sort((a, b) => (a.address < b.address ? -1 : 1)), seen: [...s.seen].sort(), last: s.last });
const bodyOnly = (es: readonly KeyRecordEntry[]): KeyRecordEntry[] => es.map(({ tx, author, height, pos }) => ({ tx, author, height, pos }));
const RULES = { keyRecordsFrom: 1000, pqHeight: 2000 };

// Each case twice: with each entry's txid given, as an index that keeps no bytes folds, and computed from the body.
for (const c of KEY_RECORD_FOLD_CASES) {
  const got = view(applyKeyRecords(stateOf(c.start), c.entries as KeyRecordEntry[], c.rules));
  const fromBody = view(applyKeyRecords(stateOf(c.start), bodyOnly(c.entries as KeyRecordEntry[]), c.rules));
  const want = { keys: c.expected.keys.map(({ address, commitment, txid, height, pos }) => ({ address, commitment, txid, height, pos })), seen: c.expected.seen, last: c.expected.last };
  ok(`fold: ${c.name}`, JSON.stringify(got) === JSON.stringify(want) && JSON.stringify(fromBody) === JSON.stringify(want), JSON.stringify(got));
  ok(`fold: ${c.name}: each entry's txid and bytes are its body's`, c.entries.every((e) => txid(e.tx as Tx) === e.txid && hx(serialize(e.tx as Tx)) === e.txBytes));
}
// onBind in one call names exactly the entries that a fold one entry per call sees change their author's binding.
const at = (e: KeyRecordEntry) => `${e.height}:${e.pos}`;
for (const c of KEY_RECORD_FOLD_CASES) {
  const es = c.entries as KeyRecordEntry[];
  const stepwise: string[] = [];
  es.reduce((s, e) => { const n = applyKeyRecords(s, [e], c.rules); if (n.keys.get(e.author) !== s.keys.get(e.author)) stepwise.push(at(e)); return n; }, stateOf(c.start));
  const called: string[] = [];
  const end = applyKeyRecords(stateOf(c.start), es, c.rules, (e, b) => { called.push(at(e)); if (b.txid !== (e.txid ?? b.txid)) called.push("txid differs"); });
  ok(`onBind: ${c.name}: the entries that bound, in order, in one call`, called.join() === stepwise.join() &&
    JSON.stringify(view(end)) === JSON.stringify(view(applyKeyRecords(stateOf(c.start), es, c.rules))));
}
for (const r of KEY_RECORD_REFUSED_FOLDS) ok(`refused: ${r.name}`, throws(() => applyKeyRecords(stateOf(r.start), r.entries as KeyRecordEntry[], r.rules)));

// Section 3's body with K = 1000 (RULES) in its locktime: a key record where key records count from 1000.
const boundTx: Tx = { ...(KEY_RECORD_BINDING_TX.tx as Tx), locktime: RULES.keyRecordsFrom };
const bound = { tx: boundTx, txid: txid(boundTx) }, X = KEY_RECORD_BINDING_TX.author;
const one: KeyRecordEntry[] = [{ tx: boundTx, author: X, height: 1000, pos: 1 }];
// A named H needs a K above 0 (the node's params: PQ_ACTIVATION_HEIGHT == u64::MAX || KEY_RECORDS_FROM_HEIGHT > 0).
ok("H named with K null or 0 is refused before any entry is read",
  throws(() => applyKeyRecords(emptyKeyRecordState(), one, { keyRecordsFrom: null, pqHeight: 2000 })) &&
  throws(() => applyKeyRecords(emptyKeyRecordState(), one, { keyRecordsFrom: 0, pqHeight: 2000 })));
ok("K above H is refused", throws(() => applyKeyRecords(emptyKeyRecordState(), [], { keyRecordsFrom: 2001, pqHeight: 2000 })));
ok("K past 2^32 - 1, which no locktime holds, is refused with H unnamed and with H named",
  throws(() => applyKeyRecords(emptyKeyRecordState(), [], { keyRecordsFrom: 2 ** 32, pqHeight: null })) &&
  throws(() => applyKeyRecords(emptyKeyRecordState(), [], { keyRecordsFrom: 2 ** 32, pqHeight: 2 ** 32 })));
ok("paired: H and K both named, K above 0 and at most H, folds the record",
  applyKeyRecords(emptyKeyRecordState(), one, { keyRecordsFrom: 1000, pqHeight: 2000 }).keys.size === 1 &&
  applyKeyRecords(emptyKeyRecordState(), one, { keyRecordsFrom: 1000, pqHeight: 1000 }).keys.get(X)?.commitment === KEY_RECORD_KEY_A.commitment);
ok("H unnamed: K null binds nothing, a named K binds the first record",
  applyKeyRecords(emptyKeyRecordState(), one, { keyRecordsFrom: null, pqHeight: null }).keys.size === 0 &&
  applyKeyRecords(emptyKeyRecordState(), one, { keyRecordsFrom: 1000, pqHeight: null }).keys.get(X)?.commitment === KEY_RECORD_KEY_A.commitment);
ok("a record whose locktime is another K binds nothing: the same entry where K is 999 or 1001",
  applyKeyRecords(emptyKeyRecordState(), one, { keyRecordsFrom: 999, pqHeight: 2000 }).keys.size === 0 &&
  applyKeyRecords(emptyKeyRecordState(), one, { keyRecordsFrom: 1001, pqHeight: null }).keys.size === 0);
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
  throws(() => applyKeyRecords({ keys: new Map([[X.toUpperCase().replace("0X", "0x"), { commitment: KEY_RECORD_KEY_A.commitment, txid: bound.txid, height: 1000, pos: 1 }]]), seen: new Set([bound.txid]), last: null }, [], RULES)) &&
  throws(() => applyKeyRecords({ keys: new Map(), seen: new Set(), last: { height: -1, pos: 0 } }, [], RULES)));
ok("paired: the same state with its key written as the node writes it is taken",
  applyKeyRecords({ keys: new Map([[X, { commitment: KEY_RECORD_KEY_A.commitment, txid: bound.txid, height: 1000, pos: 1 }]]), seen: new Set([bound.txid]), last: null }, [], RULES).keys.size === 1);
ok("the state passed in is not changed", (() => {
  const s = emptyKeyRecordState(); applyKeyRecords(s, one, RULES); return s.keys.size === 0 && s.seen.size === 0 && s.last === null;
})());

// A key record counts at its first appearance. A state saved in the shape without the seen set is refused; the state a
// fold from emptyKeyRecordState() returns carries the set and is taken, and a record that appears again after it binds nothing.
const below = entry(999, 1);
ok("a state without the seen set is refused, before any entry is read",
  throws(() => applyKeyRecords({ keys: new Map(), last: { height: 999, pos: 1 } } as unknown as KeyRecordState, [entry(1000, 1)], RULES)) &&
  throws(() => applyKeyRecords({ keys: new Map(), seen: [bound.txid], last: null } as unknown as KeyRecordState, [], RULES)));
ok("a state folded while K was null, its last position below K, has seen the record and carries on once K is named: the record appearing again at K binds nothing", (() => {
  const unnamed = applyKeyRecords(emptyKeyRecordState(), [below], { keyRecordsFrom: null, pqHeight: null });
  return unnamed.seen.has(bound.txid) && applyKeyRecords(unnamed, [entry(1000, 1)], RULES).keys.size === 0;
})());
// The limit of carrying on: a state folded while K was null past K (a locktime-K record first mined at K + 5) has the
// record seen and unbound; carried on under the named K it differs from a fold from the first block, which binds it.
ok("a state folded while K was null past K, carried on under the named K, is not the fold from the first block: fold again", (() => {
  const late = entry(1005, 1), after = { tx: { ...late.tx, locktime: 0, inputs: [{ prevTxid: "0x" + "09".padStart(64, "0"), vout: 0, scriptSig: "0x" }] }, author: X, height: 1009, pos: 1 };
  const carried = applyKeyRecords(applyKeyRecords(emptyKeyRecordState(), [late], { keyRecordsFrom: null, pqHeight: null }), [after], RULES);
  const fresh = applyKeyRecords(emptyKeyRecordState(), [late, after], RULES);
  return carried.seen.has(bound.txid) && carried.keys.size === 0 && fresh.keys.get(X)?.txid === bound.txid;
})());
ok("paired: the state a fold from the first block returns is carried on, and the record appearing again at K binds nothing", (() => {
  const saved = applyKeyRecords(emptyKeyRecordState(), [below], RULES);
  const on = applyKeyRecords(saved, [entry(1000, 1)], RULES);
  return saved.seen.has(bound.txid) && saved.keys.size === 0 && on.keys.size === 0 && on.last?.height === 1000 &&
    applyKeyRecords(emptyKeyRecordState(), [entry(1000, 1)], RULES).keys.get(X)?.txid === bound.txid;
})());

// The call shape of an index that keeps a record's payload and not its bytes (csd-indexer's foldKeys): one row at a
// time, per author, from emptyKeyRecordState(), the body a stub with no inputs, the txid given and the row's stored
// locktime (here K). Two records with one
// payload are two transactions; the same txid again is the same transaction.
const stub = (commitment: string): Tx => ({ version: 1, inputs: [], outputs: [], locktime: RULES.keyRecordsFrom,
  app: { ...(bound.tx.app as Extract<Tx["app"], { type: "Propose" }>), payloadHash: commitment } });
const row = (commitment: string, id: string, height: number, pos: number): KeyRecordEntry => ({ tx: stub(commitment), author: X, height, pos, txid: id });
const ID = (n: number) => "0x" + n.toString(16).padStart(64, "0");
const rowByRow = (rows: KeyRecordEntry[]) => rows.reduce((s, r) => applyKeyRecords(s, [r], RULES), emptyKeyRecordState());
const CA = KEY_RECORD_KEY_A.commitment, CB = KEY_RECORD_KEY_B.commitment;
ok("row by row with the txid given: from H a record with an earlier record's payload but its own txid replaces",
  rowByRow([row(CA, ID(1), 2000, 1), row(CB, ID(2), 2001, 1), row(CA, ID(3), 2002, 1)]).keys.get(X)?.txid === ID(3));
ok("row by row with the txid given: the same txid appearing again from H moves nothing",
  rowByRow([row(CA, ID(1), 2000, 1), row(CB, ID(2), 2001, 1), row(CA, ID(1), 2002, 1)]).keys.get(X)?.txid === ID(2));
ok("row by row with the txid given: first seen below K, appearing again at K, binds nothing",
  rowByRow([row(CA, ID(1), 999, 1), row(CA, ID(1), 1000, 1)]).keys.size === 0);
ok("a key record with no inputs and no txid (a payload alone) is refused, so a reader that holds only the payload cannot fold it by its payload's id",
  throws(() => applyKeyRecords(emptyKeyRecordState(), [{ tx: stub(CA), author: X, height: 1000, pos: 1 }], RULES)));
ok("paired: the same payload with its txid folds, and a full record with inputs needs none",
  applyKeyRecords(emptyKeyRecordState(), [row(CA, ID(1), 1000, 1)], RULES).keys.get(X)?.txid === ID(1) &&
  applyKeyRecords(emptyKeyRecordState(), [entry(1000, 1)], RULES).keys.size === 1);
ok("a given txid that is not one as the node writes it is refused",
  ["0x" + "AB".repeat(32), "ab".repeat(32), "0x" + "ab".repeat(31), 7].every((t) =>
    throws(() => applyKeyRecords(emptyKeyRecordState(), [{ ...row(CA, ID(1), 1000, 1), txid: t as string }], RULES))));

ok("row by row with the txid given: a payload in a transaction with locktime 0 binds nothing from K or from H",
  rowByRow([{ ...row(CA, ID(1), 1000, 1), tx: { ...stub(CA), locktime: 0 } }, { ...row(CA, ID(2), 2000, 1), tx: { ...stub(CA), locktime: 0 } }]).keys.size === 0);

// keyRecordCommitment on the call shape a reader has: the body decoded from the node's bytes (u64 values as bigint),
// section 3 where K is 700 (the node's maintainer's WHOLE_TX_700).
const K7 = KEY_RECORD_BINDING_TX_700.keyRecordsFrom, decoded = deserialize(hb(KEY_RECORD_BINDING_TX_700.bytes));
const keyRecordAt700 = (tx: Tx) => keyRecordCommitment(tx, K7);
ok("section 3 where K is 700, decoded from its 279 bytes, is a key record of key A", keyRecordAt700(decoded) === KEY_RECORD_KEY_A.commitment &&
  decoded.locktime === 700 && typeof (decoded.app as { expiresEpoch: unknown }).expiresEpoch === "bigint");
ok("the frozen section 3 (locktime 0) has a key record's shape and is no key record where K is named",
  keyRecordShapeCommitment((KEY_RECORD_BINDING_TX.tx as Tx).app) === KEY_RECORD_KEY_A.commitment &&
  [1, 699, 700, 701, 2 ** 32 - 1].every((k) => keyRecordCommitment(KEY_RECORD_BINDING_TX.tx as Tx, k) === null));
ok("a locktime other than K is no key record: 0, K - 1, K + 1 and 2^32 - 1 where K is 700",
  [0, K7 - 1, K7 + 1, 2 ** 32 - 1].every((locktime) => keyRecordAt700({ ...decoded, locktime }) === null));
ok("paired: locktime K is a key record at the u32 edges of K, 1 and 2^32 - 1",
  [1, 2 ** 32 - 1].every((k) => keyRecordCommitment({ ...decoded, locktime: k }, k) === KEY_RECORD_KEY_A.commitment));
ok("K null (no height named) makes no transaction a key record, whatever its locktime",
  [0, 700].every((locktime) => keyRecordCommitment({ ...decoded, locktime }, null) === null));
ok("a K that no node names throws: 0, past 2^32 - 1, negative, fractional, undefined",
  [0, 2 ** 32, -1, 700.5, undefined].every((k) => throws(() => keyRecordCommitment(decoded, k as number))));
const withApp = (app: Partial<Extract<Tx["app"], { type: "Propose" }>>): Tx => ({ ...decoded, app: { ...(decoded.app as Extract<Tx["app"], { type: "Propose" }>), ...app } });
ok("each text that is not exactly the 17 bytes is no key record",
  KEY_RECORD_BAD_TEXTS.every((t) => keyRecordAt700(withApp({ uri: new TextDecoder().decode(hb(t.bytes)) })) === null));
ok("an expiry of 2^32 is no key record, as a bigint and as a number; 2^32 - 1 is one",
  keyRecordAt700(withApp({ expiresEpoch: 2n ** 32n })) === null && keyRecordAt700(withApp({ expiresEpoch: 2 ** 32 })) === null &&
  keyRecordAt700(withApp({ expiresEpoch: 2n ** 32n - 1n })) === KEY_RECORD_KEY_A.commitment);
ok("a negative or fractional expiry is no key record", [-1, -1n, 1.5].every((e) => keyRecordAt700(withApp({ expiresEpoch: e as number })) === null));
ok("another topic is no key record", ["csd.keys", "CSD.key", "", "cairnx:v1"].every((domain) => keyRecordAt700(withApp({ domain })) === null));
ok("a payment and an attestation are no key record", keyRecordAt700({ ...decoded, app: { type: "None" } }) === null &&
  keyRecordAt700({ ...decoded, app: { type: "Attest", proposalId: KEY_RECORD_KEY_A.commitment, score: 1, confidence: 1 } }) === null);
ok("the commitment is lowercase with 0x whatever case the body carries", keyRecordAt700(withApp({ payloadHash: KEY_RECORD_KEY_A.commitment.toUpperCase().replace("0X", "0x") })) === KEY_RECORD_KEY_A.commitment);
ok("a payload_hash that is not 32 bytes of hex throws, as documented",
  ["0x" + "ab".repeat(31), "0x" + "ab".repeat(33), "0x" + "zz".repeat(32)].every((payloadHash) => throws(() => keyRecordAt700(withApp({ payloadHash })))));

{
  const plain = applyKeyRecords(emptyKeyRecordState(), [entry(1000, 1)], RULES);
  const changed = applyKeyRecords(emptyKeyRecordState(), [entry(1000, 1)], RULES, (_e, b) => {
    try { (b as { txid: string }).txid = "0x" + "00".repeat(32); } catch { /* frozen: the write is refused in strict mode */ }
  });
  ok("onBind cannot change the state through the binding it is given",
    changed.keys.get(X)?.txid === plain.keys.get(X)?.txid && !throws(() => applyKeyRecords(changed, [], RULES)));
}

console.log(`\n${fail === 0 ? "ALL PASS" : "FAILURES"}: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
