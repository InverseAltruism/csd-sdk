// Generator for csd-vectors' key-record fold cases (packages/vectors/src/keyrecord-fold.ts). Each case is written here by
// hand from the node's rule (compute-substrate src/state/keys.rs apply_key_record): the state it starts from, the
// entries in block order and, as `wins`, which entry each bound address ends on. The generator only fills in what the
// codec computes (each entry's txid and its bytes, and each entry's position, numbered within its height) and the
// binding each `wins` names; it never runs the fold. Refused cases are inputs no fold may take. csd-light's test and
// keyrecord-crosslang.mjs (the Python reference) run their folds against the file.
// Run: node conformance/gen-keyrecord-vectors.mjs [--check] (after building packages/codec, crypto and vectors).
import { readFileSync, writeFileSync } from "node:fs";
import { hb, hx, KEY_RECORD_DOMAIN, KEY_RECORD_URI, serialize, txid } from "../packages/codec/dist/index.js";
import { addrFromPriv } from "../packages/crypto/dist/index.js";
import { KEY_RECORD_BAD_TEXTS, KEY_RECORD_BINDING_TX, KEY_RECORD_KEY_A, KEY_RECORD_KEY_B } from "../packages/vectors/dist/index.js";

const OUT = new URL("../packages/vectors/src/keyrecord-fold.ts", import.meta.url);
const CA = KEY_RECORD_KEY_A.commitment, CB = KEY_RECORD_KEY_B.commitment;
const X = KEY_RECORD_BINDING_TX.author;
const Y = addrFromPriv("0x" + "00".repeat(31) + "02");
const K = 1000, H = 2000, RULES = { keyRecordsFrom: K, pqHeight: H };
const EXPIRY = 10_000_000;

let serial = 0;
/** A transaction of `author` carrying `app`, its input a distinct invented coin so every txid differs. */
const txOf = (author, app) => ({
  version: 1, locktime: 0,
  inputs: [{ prevTxid: "0x" + (++serial).toString(16).padStart(64, "0"), vout: 0, scriptSig: "0x" }],
  outputs: [{ value: 1000, scriptPubkey: author }],
  app,
});
const propose = (payloadHash, { domain = KEY_RECORD_DOMAIN, uri = KEY_RECORD_URI, expiresEpoch = EXPIRY } = {}) =>
  ({ type: "Propose", domain, payloadHash, uri, expiresEpoch });
const rec = (author, height, commitment, opts) => ({ author, height, tx: txOf(author, propose(commitment, opts)) });
const other = (author, height, app) => ({ author, height, tx: txOf(author, app) });
const textOf = (h) => new TextDecoder("utf-8", { fatal: true }).decode(hb(h));
const EMPTY = { keys: [], last: null };

/** Entries with their positions: 1, 2, ... within each height, in the order given, unless an entry names its own. */
function placed(entries) {
  const next = new Map();
  return entries.map((e) => {
    const pos = e.pos ?? (next.get(e.height) ?? 1);
    next.set(e.height, pos + 1);
    return { author: e.author, height: e.height, pos, tx: e.tx, txid: txid(e.tx), txBytes: hx(serialize(e.tx)) };
  });
}

// [name, rules, start, entries, wins: [address, index of the entry it ends on, or a binding of `start`], last]
const CARRIED = { address: X, commitment: CA, txid: "0x" + "ab".repeat(32), height: K, pos: 2 };
const CASES = [
  ["the frozen binding transaction at K binds its author to key A", RULES, EMPTY, [{ author: X, height: K, tx: KEY_RECORD_BINDING_TX.tx }], [[X, 0]]],
  ["a record below K binds nothing", RULES, EMPTY, [rec(X, K - 1, CA)], []],
  ["a record below K uses no first place: a record at K binds", RULES, EMPTY, [rec(X, K - 1, CB), rec(X, K, CA)], [[X, 1]]],
  ["before H the first record wins: a second record of the address is ignored", RULES, EMPTY, [rec(X, K, CA), rec(X, H - 1, CB)], [[X, 0]]],
  ["before H in one block the earlier record wins", RULES, EMPTY, [rec(X, K + 5, CA), rec(X, K + 5, CB)], [[X, 0]]],
  ["from H a record replaces the binding", RULES, EMPTY, [rec(X, K, CA), rec(X, H, CB)], [[X, 1]]],
  ["from H in one block the later record replaces the earlier", RULES, EMPTY, [rec(X, H, CA), rec(X, H, CB)], [[X, 1]]],
  ["a record from H with no binding before binds", RULES, EMPTY, [rec(X, H + 1, CB)], [[X, 0]]],
  ["an expiry of 2^32 binds nothing and uses no first place; 2^32 - 1 binds", RULES, EMPTY,
    [rec(X, K, CA, { expiresEpoch: 2 ** 32 }), rec(X, K + 1, CB, { expiresEpoch: 2 ** 32 - 1 })], [[X, 1]]],
  ["a wrong topic binds nothing and uses no first place", RULES, EMPTY,
    [rec(X, K, CA, { domain: "csd.keys" }), rec(X, K, CA, { domain: "CSD.key" }), rec(X, K, CA, { domain: "csd.key " }), rec(X, K + 1, CB)], [[X, 3]]],
  ["a text that is not exactly the 17 bytes binds nothing and uses no first place", RULES, EMPTY,
    [...KEY_RECORD_BAD_TEXTS.map((t) => rec(X, K, CA, { uri: textOf(t.bytes) })), rec(X, K + 1, CB)], [[X, KEY_RECORD_BAD_TEXTS.length]]],
  ["two addresses with one key are both bound", RULES, EMPTY, [rec(X, K, CA), rec(Y, K, CA)], [[X, 0], [Y, 1]]],
  ["the author is the entry's, never another address's", RULES, EMPTY, [rec(Y, K, CA), rec(X, K + 1, CB)], [[X, 1], [Y, 0]]],
  ["a payment or an attestation binds nothing", RULES, EMPTY,
    [other(X, K, { type: "None" }), other(X, K, { type: "Attest", proposalId: CA, score: 1, confidence: 1 })], []],
  ["with K and H unnamed no record counts", { keyRecordsFrom: null, pqHeight: null }, EMPTY, [rec(X, K, CA), rec(Y, H, CB)], []],
  ["with K named and H unnamed the first record from K binds for good", { keyRecordsFrom: K, pqHeight: null }, EMPTY,
    [rec(X, K - 1, CB), rec(X, K, CA), rec(X, H, CB), rec(X, H + 100_000, CB)], [[X, 1]]],
  ["with K at 0 and H unnamed a record at any height binds", { keyRecordsFrom: 0, pqHeight: null }, EMPTY, [rec(X, 5, CA), rec(X, 6, CB)], [[X, 0]]],
  ["K may equal H: from there a record replaces", { keyRecordsFrom: H, pqHeight: H }, EMPTY, [rec(X, H - 1, CA), rec(X, H, CA), rec(X, H, CB)], [[X, 2]]],
  ["a fold carried on from a state: before H the binding stays, from H it is replaced", RULES,
    { keys: [CARRIED], last: { height: K + 10, pos: 1 } }, [{ ...rec(X, K + 10, CB), pos: 2 }, rec(Y, H - 1, CB), rec(X, H, CB)], [[X, 2], [Y, 1]]],
  ["a fold carried on from a state keeps the bindings no entry touches", RULES,
    { keys: [CARRIED], last: { height: K, pos: 2 } }, [{ ...rec(Y, K, CB), pos: 3 }], [[X, "start"], [Y, 0]]],
];

// Inputs no fold may take: rules no node build can have, entries out of order or with no canonical author, a state
// whose keys are not canonical addresses.
const REFUSED = [
  ["H named with K unnamed", { keyRecordsFrom: null, pqHeight: H }, EMPTY, []],
  ["H named with K at 0", { keyRecordsFrom: 0, pqHeight: H }, EMPTY, []],
  ["K above H", { keyRecordsFrom: H + 1, pqHeight: H }, EMPTY, []],
  ["K negative", { keyRecordsFrom: -1, pqHeight: null }, EMPTY, []],
  ["H not an integer", { keyRecordsFrom: K, pqHeight: 2000.5 }, EMPTY, []],
  ["two entries at one position", RULES, EMPTY, [{ ...rec(X, K, CA), pos: 3 }, { ...rec(Y, K, CB), pos: 3 }]],
  ["a position lower than the one before in the same block", RULES, EMPTY, [{ ...rec(X, K, CA), pos: 3 }, { ...rec(Y, K, CB), pos: 2 }]],
  ["a height lower than the one before", RULES, EMPTY, [rec(X, K + 1, CA), rec(Y, K, CB)]],
  ["an entry at or before the state's last position", RULES, { keys: [], last: { height: K, pos: 4 } }, [{ ...rec(X, K, CA), pos: 4 }]],
  ["an author in upper case", RULES, EMPTY, [rec(X.toUpperCase().replace("0X", "0x"), K, CA)]],
  ["an author without 0x", RULES, EMPTY, [{ ...rec(X, K, CA), author: "ab".repeat(20) }]],
  ["a height past 2^53 - 1", RULES, EMPTY, [rec(X, 2 ** 53, CA)]],
  ["a negative position", RULES, EMPTY, [{ ...rec(X, K, CA), pos: -1 }]],
  ["a state key that is not a canonical address", RULES, { keys: [{ ...CARRIED, address: X.toUpperCase().replace("0X", "0x") }], last: { height: K, pos: 2 } }, []],
];

const cases = CASES.map(([name, rules, start, entries, wins]) => {
  const rows = placed(entries);
  const keys = wins.map(([address, i]) => {
    if (i === "start") return { ...start.keys.find((b) => b.address === address), entry: null };
    return { address, entry: i, commitment: rows[i].tx.app.payloadHash, txid: rows[i].txid, height: rows[i].height, pos: rows[i].pos };
  }).sort((a, b) => (a.address < b.address ? -1 : 1));
  const tail = rows.at(-1);
  return { name, rules, start, entries: rows, expected: { keys, last: tail ? { height: tail.height, pos: tail.pos } : start.last } };
});
const refused = REFUSED.map(([name, rules, start, entries]) => ({ name, rules, start, entries: placed(entries) }));

const body = `// Generated by conformance/gen-keyrecord-vectors.mjs; edit the cases there, never here.
// The reader's key-record fold (the node's src/state/keys.rs apply_key_record), case by case: the state a fold starts
// from, entries at their positions in block order, each with its author, and the state the rule leaves (bindings sorted
// by address, \`entry\` naming the record each one ends on, null for one carried from the start). \`txBytes\` is the
// entry's transaction as the node encodes it.
import type { VTx } from "./index.js";

export interface KeyRecordFoldRules { keyRecordsFrom: number | null; pqHeight: number | null }
export interface KeyRecordFoldPosition { height: number; pos: number }
export interface KeyRecordFoldEntry { author: string; height: number; pos: number; tx: VTx; txid: string; txBytes: string }
export interface KeyRecordFoldBinding { address: string; commitment: string; txid: string; height: number; pos: number }
export interface KeyRecordFoldState { keys: KeyRecordFoldBinding[]; last: KeyRecordFoldPosition | null }
export interface KeyRecordFoldCase {
  name: string;
  rules: KeyRecordFoldRules;
  start: KeyRecordFoldState;
  entries: KeyRecordFoldEntry[];
  expected: { keys: (KeyRecordFoldBinding & { entry: number | null })[]; last: KeyRecordFoldPosition | null };
}

export const KEY_RECORD_FOLD_CASES: KeyRecordFoldCase[] = ${JSON.stringify(cases, null, 1)};

/** Inputs a reader refuses before folding: rules no node build can have (K above H, or H named without a K above 0),
 *  entries that do not come strictly after the one before (the start's last position for the first) or whose author
 *  is not an address as the node writes it, and a start whose keys are not such addresses. */
export const KEY_RECORD_REFUSED_FOLDS: { name: string; rules: KeyRecordFoldRules; start: KeyRecordFoldState; entries: KeyRecordFoldEntry[] }[] = ${JSON.stringify(refused, null, 1)};
`;

if (process.argv[2] === "--check") {
  const same = readFileSync(OUT, "utf8") === body;
  console.log(same ? "keyrecord-fold.ts is current" : "keyrecord-fold.ts differs from the generator: run it without --check");
  process.exit(same ? 0 : 1);
}
writeFileSync(OUT, body);
console.log(`wrote ${cases.length} fold cases and ${refused.length} refused folds to packages/vectors/src/keyrecord-fold.ts`);
