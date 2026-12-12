// Generator for csd-vectors' key-record fold cases (packages/vectors/src/keyrecord-fold.ts). Each case is written here by
// hand from the node's rule (compute-substrate src/state/keys.rs apply_key_record): the state it starts from, the
// entries in block order and, as `wins`, which entry each bound address ends on. The generator only fills in what the
// codec computes (each entry's txid and its bytes, each entry's position, numbered within its height, and the txids
// of the entries whose payload has a key record's shape, which the state has then seen) and the binding each `wins`
// names; it never runs the fold. A key record carries K in its transaction's locktime: `rec` writes the K of RULES
// unless a case names another locktime. A record that appears again is the same transaction at a later position (`again`), with the same txid.
// Refused cases are inputs no fold may take. csd-light's test and keyrecord-crosslang.mjs (the Python reference) run
// their folds against the file.
// Run: node conformance/gen-keyrecord-vectors.mjs [--check] (after building packages/codec, crypto and vectors).
import { readFileSync, writeFileSync } from "node:fs";
import { hb, hx, KEY_RECORD_DOMAIN, KEY_RECORD_URI, keyRecordShapeCommitment, serialize, sighash, txid } from "../packages/codec/dist/index.js";
import { addrFromPriv, buildScriptSig, signDigest } from "../packages/crypto/dist/index.js";
import { KEY_RECORD_BAD_TEXTS, KEY_RECORD_BINDING_TX, KEY_RECORD_BINDING_TX_700, KEY_RECORD_KEY_A, KEY_RECORD_KEY_B } from "../packages/vectors/dist/index.js";

const OUT = new URL("../packages/vectors/src/keyrecord-fold.ts", import.meta.url);
const CA = KEY_RECORD_KEY_A.commitment, CB = KEY_RECORD_KEY_B.commitment;
const X = KEY_RECORD_BINDING_TX.author;
const PRIV_X = KEY_RECORD_BINDING_TX.oldPriv, PRIV_Y = "0x" + "00".repeat(31) + "02";
const Y = addrFromPriv(PRIV_Y), Z = "0x" + "5a".repeat(20);
const K = 1000, H = 2000, RULES = { keyRecordsFrom: K, pqHeight: H };
const EXPIRY = 10_000_000;

let serial = 0;
/** A transaction of `author` carrying `app`, its input a distinct invented coin so every txid differs. */
const txOf = (author, app, locktime = 0) => ({
  version: 1, locktime,
  inputs: [{ prevTxid: "0x" + (++serial).toString(16).padStart(64, "0"), vout: 0, scriptSig: "0x" }],
  outputs: [{ value: 1000, scriptPubkey: author }],
  app,
});
const propose = (payloadHash, { domain = KEY_RECORD_DOMAIN, uri = KEY_RECORD_URI, expiresEpoch = EXPIRY } = {}) =>
  ({ type: "Propose", domain, payloadHash, uri, expiresEpoch });
/** A record of `author` at `height`, with K of RULES in its locktime unless `opts.locktime` names another. */
const rec = (author, height, commitment, opts = {}) => ({ author, height, tx: txOf(author, propose(commitment, opts), opts.locktime ?? K) });
const other = (author, height, app) => ({ author, height, tx: txOf(author, app) });
/** The same transaction as `e`, appearing again at `height`. */
const again = (e, height) => ({ author: e.author, height, tx: e.tx });
const textOf = (h) => new TextDecoder("utf-8", { fatal: true }).decode(hb(h));
const EMPTY = { keys: [], seen: [], last: null };

/** Entries with their positions: 1, 2, ... within each height, in the order given, unless an entry names its own. */
function placed(entries) {
  const next = new Map();
  return entries.map((e) => {
    const pos = e.pos ?? (next.get(e.height) ?? 1);
    next.set(e.height, pos + 1);
    return { author: e.author, height: e.height, pos, tx: e.tx, txid: txid(e.tx), txBytes: hx(serialize(e.tx)), ...(e.sources ? { sources: e.sources } : {}) };
  });
}

// [name, rules, start, entries, wins: [address, index of the entry it ends on, or a binding of `start`], last]
const CARRIED = { address: X, commitment: CA, txid: "0x" + "ab".repeat(32), height: K, pos: 2 };
// Records that appear twice in the cases below. BELOW first appears below K; SEEN appears before a carried state's position.
const BELOW = rec(X, K - 1, CA), AT_K = rec(X, K, CA), AT_H = rec(X, H, CA), SEEN = rec(X, K - 1, CA);
// Section 3's body where K is 700 and H 1,000, with each locktime first mined at each height: only locktime 700 binds, and
// only from 700. Locktime 0 is the frozen section 3 (the historical fixture of a network where key records counted from
// block 0), 700 the maintainer's WHOLE_TX_700.
const K7 = KEY_RECORD_BINDING_TX_700.keyRecordsFrom, RULES_700 = { keyRecordsFrom: K7, pqHeight: 1_000 };
const section3 = (locktime) => locktime === 0 ? KEY_RECORD_BINDING_TX.tx : locktime === K7 ? KEY_RECORD_BINDING_TX_700.tx
  : { ...KEY_RECORD_BINDING_TX.tx, inputs: [{ ...KEY_RECORD_BINDING_TX.tx.inputs[0], scriptSig: "0x" }], locktime };
const SECTION_3_GRID = [0, K7 - 1, K7, K7 + 1].flatMap((lt) => [K7 - 1, K7, 800, 1_005].map((height) =>
  [`section 3 with locktime ${lt} first mined at ${height} where K is ${K7} and H 1000 ${lt === K7 && height >= K7 ? "binds" : "binds nothing"}`,
    RULES_700, EMPTY, [{ author: X, height, tx: section3(lt) }], lt === K7 && height >= K7 ? [[X, 0]] : []]));
// A key record whose inputs spend coins of two addresses, each signed in the old form by its owner, its one output paying
// `payTo`: it binds the owner of the coin input 0 spends, and nobody else, whoever the output pays. `sources` are the
// inputs' source transactions, in input order.
const OWNER = { [X]: PRIV_X, [Y]: PRIV_Y };
const sourceOf = (owner, n) => ({ version: 1, locktime: 0, app: { type: "None" },
  inputs: [{ prevTxid: "0x" + (0xf000 + n).toString(16).padStart(64, "0"), vout: 0, scriptSig: "0x" }], outputs: [{ value: 50_000_000, scriptPubkey: owner }] });
function twoOwners(first, second, height, payTo = first) {
  const srcs = [sourceOf(first, 1), sourceOf(second, 2)];
  const body = { version: 1, locktime: K, app: propose(CA), outputs: [{ value: 75_000_000, scriptPubkey: payTo }],
    inputs: srcs.map((src) => ({ prevTxid: txid(src), vout: 0, scriptSig: "0x" })) };
  const digest = sighash(body);
  const areas = [first, second].map((o) => { const s = signDigest(digest, OWNER[o]); return buildScriptSig(s.sig64, s.pub33); });
  if (srcs[0].outputs[0].scriptPubkey !== first) throw new Error("twoOwners: input 0's coin is not the first owner's");
  return { author: first, height, tx: { ...body, inputs: body.inputs.map((i, n) => ({ ...i, scriptSig: areas[n] })) }, sources: srcs.map((t) => hx(serialize(t))) };
}
// Locktimes that are not K: 0, K - 1, K + 1 and the largest u32, each mined at `h`; none binds or takes the first place.
const NOT_K = [0, K - 1, K + 1, 2 ** 32 - 1];
const wrongLocktimes = (h) => NOT_K.map((locktime) => rec(X, h, CA, { locktime }));
const CASES = [
  ...SECTION_3_GRID,
  ["where K is 700 a locktime-0 record at 700 takes no first place: the locktime-700 record at 701 binds", RULES_700, EMPTY,
    [{ author: X, height: K7, tx: section3(0) }, { author: X, height: K7 + 1, tx: section3(K7) }], [[X, 1]]],
  ...[K - 1, K, K + 1].map((h) => [`a record whose locktime is not K, mined at ${h}, binds nothing and takes no first place`, RULES, EMPTY,
    [...wrongLocktimes(h), rec(X, H - 1, CB)], [[X, NOT_K.length]]]),
  ["from H a record whose locktime is not K binds nothing and replaces nothing", RULES, EMPTY,
    [rec(X, K, CA), ...wrongLocktimes(H)], [[X, 0]]],
  ["inputs of two addresses, X's coin first: the record binds X and not Y", RULES, EMPTY, [twoOwners(X, Y, K + 1)], [[X, 0]]],
  ["inputs of two addresses, Y's coin first: the record binds Y and not X", RULES, EMPTY, [twoOwners(Y, X, K + 1)], [[Y, 0]]],
  ["inputs of two addresses, Y's coin first, the output paying a third address: the record binds Y", RULES, EMPTY, [twoOwners(Y, X, K + 1, Z)], [[Y, 0]]],
  ["inputs of two addresses, X's coin first, the output paying Y: the record binds X and not Y", RULES, EMPTY, [twoOwners(X, Y, K + 1, Y)], [[X, 0]]],
  ["the frozen section 3 (locktime 0) binds nothing where K is named", RULES, EMPTY, [{ author: X, height: K, tx: KEY_RECORD_BINDING_TX.tx }], []],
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
  ["K may equal H: from there a record replaces", { keyRecordsFrom: H, pqHeight: H }, EMPTY,
    [rec(X, H - 1, CA, { locktime: H }), rec(X, H, CA, { locktime: H }), rec(X, H, CB, { locktime: H })], [[X, 2]]],
  ["a record first seen below K binds nothing when it appears again at K", RULES, EMPTY, [BELOW, again(BELOW, K)], []],
  ["a record first seen below K binds nothing when it appears again at K and from H", RULES, EMPTY,
    [BELOW, again(BELOW, K), again(BELOW, H + 1)], []],
  ["from H an old record that appears again after a newer one moves nothing", RULES, EMPTY,
    [AT_K, rec(X, H, CB), again(AT_K, H + 1)], [[X, 1]]],
  ["from H a record that appears again keeps the place of its first appearance", RULES, EMPTY, [AT_H, again(AT_H, H + 1)], [[X, 0]]],
  ["between K and H a record that appears again binds once, at its first appearance", RULES, EMPTY, [AT_K, again(AT_K, K + 1)], [[X, 0]]],
  ["a record first seen below K appears again in the block of a fresh record: the fresh one binds", RULES, EMPTY,
    [BELOW, again(BELOW, K), rec(X, K, CB)], [[X, 2]]],
  ["with H unnamed a record first seen below K binds nothing when it appears again at K", { keyRecordsFrom: K, pqHeight: null }, EMPTY,
    [BELOW, again(BELOW, K)], []],
  ["a fold carried on from a state that has seen a record: the record appearing again binds nothing", RULES,
    { keys: [], seen: [txid(SEEN.tx)], last: { height: K - 1, pos: 1 } }, [again(SEEN, K), again(SEEN, H)], []],
  ["a fold carried on from a state: before H the binding stays, from H it is replaced", RULES,
    { keys: [CARRIED], seen: [CARRIED.txid], last: { height: K + 10, pos: 1 } }, [{ ...rec(X, K + 10, CB), pos: 2 }, rec(Y, H - 1, CB), rec(X, H, CB)], [[X, 2], [Y, 1]]],
  ["a fold carried on from a state keeps the bindings no entry touches", RULES,
    { keys: [CARRIED], seen: [CARRIED.txid], last: { height: K, pos: 2 } }, [{ ...rec(Y, K, CB), pos: 3 }], [[X, "start"], [Y, 0]]],
];

// Inputs no fold may take: rules no node build can have, entries out of order or with no canonical author, a state
// whose keys are not canonical addresses, and a state that cannot have been folded from the first block (no seen set,
// a seen txid not written as the node writes one, a binding whose record the set lacks).
const REFUSED = [
  ["H named with K unnamed", { keyRecordsFrom: null, pqHeight: H }, EMPTY, []],
  ["H named with K at 0", { keyRecordsFrom: 0, pqHeight: H }, EMPTY, []],
  ["K above H", { keyRecordsFrom: H + 1, pqHeight: H }, EMPTY, []],
  ["K at 0 with H unnamed (an unnamed K read as a number)", { keyRecordsFrom: 0, pqHeight: null }, EMPTY, [rec(X, 5, CA)]],
  ["K negative", { keyRecordsFrom: -1, pqHeight: null }, EMPTY, []],
  ["K past 2^32 - 1, which no locktime holds", { keyRecordsFrom: 2 ** 32, pqHeight: null }, EMPTY, [rec(X, 2 ** 32, CA, { locktime: 0 })]],
  ["H not an integer", { keyRecordsFrom: K, pqHeight: 2000.5 }, EMPTY, []],
  ["two entries at one position", RULES, EMPTY, [{ ...rec(X, K, CA), pos: 3 }, { ...rec(Y, K, CB), pos: 3 }]],
  ["a position lower than the one before in the same block", RULES, EMPTY, [{ ...rec(X, K, CA), pos: 3 }, { ...rec(Y, K, CB), pos: 2 }]],
  ["a height lower than the one before", RULES, EMPTY, [rec(X, K + 1, CA), rec(Y, K, CB)]],
  ["an entry at or before the state's last position", RULES, { keys: [], seen: [], last: { height: K, pos: 4 } }, [{ ...rec(X, K, CA), pos: 4 }]],
  ["an author in upper case", RULES, EMPTY, [rec(X.toUpperCase().replace("0X", "0x"), K, CA)]],
  ["an author without 0x", RULES, EMPTY, [{ ...rec(X, K, CA), author: "ab".repeat(20) }]],
  ["a height past 2^53 - 1", RULES, EMPTY, [rec(X, 2 ** 53, CA)]],
  ["a negative position", RULES, EMPTY, [{ ...rec(X, K, CA), pos: -1 }]],
  ["a state key that is not a canonical address", RULES, { keys: [{ ...CARRIED, address: X.toUpperCase().replace("0X", "0x") }], seen: [CARRIED.txid], last: { height: K, pos: 2 } }, []],
  ["a state saved without the seen set", RULES, { keys: [CARRIED], last: { height: K, pos: 2 } }, [{ ...rec(Y, K, CB), pos: 3 }]],
  ["a state made by hand at K without the seen set", RULES, { keys: [], last: { height: K, pos: 0 } }, [{ ...rec(X, K, CA), pos: 1 }]],
  ["a state whose binding names a record its seen set lacks", RULES, { keys: [CARRIED], seen: [], last: { height: K, pos: 2 } }, []],
  ["a seen txid in upper case", RULES, { keys: [], seen: [CARRIED.txid.toUpperCase().replace("0X", "0x")], last: { height: K, pos: 2 } }, []],
  ["a seen entry that is not a txid", RULES, { keys: [], seen: ["0x" + "ab".repeat(31)], last: { height: K, pos: 2 } }, []],
];

const cases = CASES.map(([name, rules, start, entries, wins]) => {
  const rows = placed(entries);
  const keys = wins.map(([address, i]) => {
    if (i === "start") return { ...start.keys.find((b) => b.address === address), entry: null };
    return { address, entry: i, commitment: rows[i].tx.app.payloadHash, txid: rows[i].txid, height: rows[i].height, pos: rows[i].pos };
  }).sort((a, b) => (a.address < b.address ? -1 : 1));
  const tail = rows.at(-1);
  const seen = [...new Set([...start.seen, ...rows.filter((r) => keyRecordShapeCommitment(r.tx.app) !== null).map((r) => r.txid)])].sort();
  return { name, rules, start, entries: rows, expected: { keys, seen, last: tail ? { height: tail.height, pos: tail.pos } : start.last } };
});
const refused = REFUSED.map(([name, rules, start, entries]) => ({ name, rules, start, entries: placed(entries) }));

const body = `// Generated by conformance/gen-keyrecord-vectors.mjs; edit the cases there, never here.
// The reader's key-record fold (the node's src/state/keys.rs apply_key_record), case by case: the state a fold starts
// from, entries at their positions in block order, each with its author, and the state the rule leaves (bindings sorted
// by address, \`entry\` naming the record each one ends on, null for one carried from the start; \`seen\`, sorted, the
// txid of every entry whose payload has a key record's shape, whatever its locktime). A key record is such a payload in
// a transaction whose locktime is K, and it counts at its first appearance: an entry whose txid an earlier entry
// or the start has, the same transaction appearing again, binds nothing. \`txBytes\` is the entry's transaction as the node
// encodes it.
import type { VTx } from "./index.js";

export interface KeyRecordFoldRules { keyRecordsFrom: number | null; pqHeight: number | null }
export interface KeyRecordFoldPosition { height: number; pos: number }
/** \`author\` is the owner of the coin input 0 spends; where an entry gives \`sources\` (each input's source transaction,
 *  in input order, as the node encodes it), a reader derives it from them. */
export interface KeyRecordFoldEntry { author: string; height: number; pos: number; tx: VTx; txid: string; txBytes: string; sources?: string[] }
export interface KeyRecordFoldBinding { address: string; commitment: string; txid: string; height: number; pos: number }
export interface KeyRecordFoldState { keys: KeyRecordFoldBinding[]; seen: string[]; last: KeyRecordFoldPosition | null }
/** A start a refused fold may have: one without the seen set among them. */
export type KeyRecordFoldStart = Omit<KeyRecordFoldState, "seen"> & { seen?: string[] };
export interface KeyRecordFoldCase {
  name: string;
  rules: KeyRecordFoldRules;
  start: KeyRecordFoldState;
  entries: KeyRecordFoldEntry[];
  expected: { keys: (KeyRecordFoldBinding & { entry: number | null })[]; seen: string[]; last: KeyRecordFoldPosition | null };
}

export const KEY_RECORD_FOLD_CASES: KeyRecordFoldCase[] = ${JSON.stringify(cases, null, 1)};

/** Inputs a reader refuses before folding: rules no node build can have (K above H, or H named without a K above 0),
 *  entries that do not come strictly after the one before (the start's last position for the first) or whose author
 *  is not an address as the node writes it, a start whose keys are not such addresses, and a start that cannot have
 *  been folded from the first block: no seen set, a seen entry that is not a txid as the node writes it, or a binding
 *  whose record is not in the set. */
export const KEY_RECORD_REFUSED_FOLDS: { name: string; rules: KeyRecordFoldRules; start: KeyRecordFoldStart; entries: KeyRecordFoldEntry[] }[] = ${JSON.stringify(refused, null, 1)};
`;

if (process.argv[2] === "--check") {
  const same = readFileSync(OUT, "utf8") === body;
  console.log(same ? "keyrecord-fold.ts is current" : "keyrecord-fold.ts differs from the generator: run it without --check");
  process.exit(same ? 0 : 1);
}
writeFileSync(OUT, body);
console.log(`wrote ${cases.length} fold cases and ${refused.length} refused folds to packages/vectors/src/keyrecord-fold.ts`);
