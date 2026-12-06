// Generator for csd-vectors' key-record fold cases (packages/vectors/src/keyrecord-fold.ts). Each case is written here by
// hand from the node's rule (compute-substrate src/state/keys.rs apply_key_record): the entries in block order and, as
// `wins`, which entry each bound address ends on. The generator only fills in what the codec computes (each entry's
// txid and the bytes of its app payload) and the binding each `wins` names; it never runs the fold. csd-light's test
// and keyrecord-crosslang.mjs (the Python reference) run their folds against the file.
// Run: node conformance/gen-keyrecord-vectors.mjs [--check] (after building packages/codec and packages/crypto).
import { readFileSync, writeFileSync } from "node:fs";
import { concatBytes, hx, KEY_RECORD_DOMAIN, KEY_RECORD_URI, lenBytes, txid, u32, u64, utf8ToBytes, hb } from "../packages/codec/dist/index.js";
import { addrFromPriv, keyCommitment } from "../packages/crypto/dist/index.js";

const OUT = new URL("../packages/vectors/src/keyrecord-fold.ts", import.meta.url);
const PUB_A = "0x202122232425262728292a2b2c2d2e2f990ce6298792b128846a8e4a3a68954c";
const PUB_B = "0xffffffffffffffffffffffffffffffff508b3b1cfe5ac21509c0801f4d4534ff";
const CA = keyCommitment(PUB_A), CB = keyCommitment(PUB_B);
const X = "0x751e76e8199196d454941c45d1b3a323f1433bd6";              // the author of the frozen binding transaction
const Y = addrFromPriv("0x" + "00".repeat(31) + "02");
const K = 1000, H = 2000, RULES = { keyRecordsFrom: K, pqHeight: H };
const EXPIRY = 10_000_000;
const BAD_TEXTS = [
  "0x534c482d4453412d534841322d31323873", "0x736c682d6473612d736861322d3132387320", "0x736c682d6473612d736861322d313238730a",
  "0x736c682d6473612d736861322d3132387300", "0x736c682d6473612d736861322d313238", "0x736c682d6473612d736861322d31323866",
];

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

// The app payload's bytes as the node encodes them (section 1 of the frozen file), built here from the spec.
function appBytes(app) {
  if (app.type === "None") return hx(u32(0));
  if (app.type === "Attest") return hx(concatBytes(u32(2), hb(app.proposalId), u32(app.score), u32(app.confidence)));
  return hx(concatBytes(u32(1), lenBytes(utf8ToBytes(app.domain)), hb(app.payloadHash), lenBytes(utf8ToBytes(app.uri)), u64(app.expiresEpoch)));
}

const BINDING_TX = {
  version: 1,
  inputs: [{ prevTxid: "0x" + "11".repeat(32), vout: 0, scriptSig: "0x40278d0bb62a4361edb7ca8b02e5de07dfc7c43489bba6cab8a8a2c1cbf244ecf51ed17a9a895f803b564c1cd3b0e54d91a59e19a72b62fa2cbd9680ffbdeb3dcc210279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798" }],
  outputs: [{ value: 75_000_000, scriptPubkey: X }],
  locktime: 0,
  app: propose(CA),
};

// [name, rules, entries, wins: [address, index of the entry it ends on]]
const CASES = [
  ["the frozen binding transaction at K binds its author to key A", RULES, [{ author: X, height: K, tx: BINDING_TX }], [[X, 0]]],
  ["a record below K binds nothing", RULES, [rec(X, K - 1, CA)], []],
  ["a record below K uses no first place: a record at K binds", RULES, [rec(X, K - 1, CB), rec(X, K, CA)], [[X, 1]]],
  ["before H the first record wins: a second record of the address is ignored", RULES, [rec(X, K, CA), rec(X, H - 1, CB)], [[X, 0]]],
  ["before H in one block the earlier record wins", RULES, [rec(X, K + 5, CA), rec(X, K + 5, CB)], [[X, 0]]],
  ["from H a record replaces the binding", RULES, [rec(X, K, CA), rec(X, H, CB)], [[X, 1]]],
  ["from H in one block the later record replaces the earlier", RULES, [rec(X, H, CA), rec(X, H, CB)], [[X, 1]]],
  ["a record from H with no binding before binds", RULES, [rec(X, H + 1, CB)], [[X, 0]]],
  ["an expiry of 2^32 binds nothing and uses no first place; 2^32 - 1 binds", RULES,
    [rec(X, K, CA, { expiresEpoch: 2 ** 32 }), rec(X, K + 1, CB, { expiresEpoch: 2 ** 32 - 1 })], [[X, 1]]],
  ["a wrong topic binds nothing and uses no first place", RULES,
    [rec(X, K, CA, { domain: "csd.keys" }), rec(X, K, CA, { domain: "CSD.key" }), rec(X, K, CA, { domain: "csd.key " }), rec(X, K + 1, CB)], [[X, 3]]],
  ["a text that is not exactly the 17 bytes binds nothing and uses no first place", RULES,
    [...BAD_TEXTS.map((t) => rec(X, K, CA, { uri: textOf(t) })), rec(X, K + 1, CB)], [[X, BAD_TEXTS.length]]],
  ["two addresses with one key are both bound", RULES, [rec(X, K, CA), rec(Y, K, CA)], [[X, 0], [Y, 1]]],
  ["the author is the entry's, never another address's", RULES, [rec(Y, K, CA), rec(X, K + 1, CB)], [[X, 1], [Y, 0]]],
  ["a payment or an attestation binds nothing", RULES,
    [other(X, K, { type: "None" }), other(X, K, { type: "Attest", proposalId: CA, score: 1, confidence: 1 })], []],
  ["with K and H unnamed no record counts", { keyRecordsFrom: null, pqHeight: null }, [rec(X, K, CA)], []],
  ["with K named and H unnamed no record counts", { keyRecordsFrom: K, pqHeight: null }, [rec(X, K, CA), rec(X, H, CB)], []],
  ["K may equal H: from there a record replaces", { keyRecordsFrom: H, pqHeight: H }, [rec(X, H - 1, CA), rec(X, H, CA), rec(X, H, CB)], [[X, 2]]],
];

// Rules no node build can have: the reader refuses them before folding anything.
const REFUSED_RULES = [
  ["H named with K unnamed", { keyRecordsFrom: null, pqHeight: H }],
  ["H named with K at 0", { keyRecordsFrom: 0, pqHeight: H }],
  ["K above H", { keyRecordsFrom: H + 1, pqHeight: H }],
  ["K negative", { keyRecordsFrom: -1, pqHeight: null }],
  ["H not an integer", { keyRecordsFrom: K, pqHeight: 2000.5 }],
];

const cases = CASES.map(([name, rules, entries, wins]) => {
  const rows = entries.map((e) => ({ author: e.author, height: e.height, tx: e.tx, txid: txid(e.tx), appBytes: appBytes(e.tx.app) }));
  const expected = wins.map(([address, i]) => ({ address, entry: i, commitment: rows[i].tx.app.payloadHash, txid: rows[i].txid, height: rows[i].height }))
    .sort((a, b) => (a.address < b.address ? -1 : 1));
  return { name, rules, entries: rows, expected };
});

const body = `// Generated by conformance/gen-keyrecord-vectors.mjs; edit the cases there, never here.
// The reader's key-record fold (the node's src/state/keys.rs apply_key_record), case by case: entries in block order,
// each with its author and height, and the bindings the rule leaves (sorted by address); \`entry\` names the record each
// binding ends on. \`appBytes\` is the entry's app payload as the node encodes it.
import type { VTx } from "./index.js";

export interface KeyRecordFoldRules { keyRecordsFrom: number | null; pqHeight: number | null }
export interface KeyRecordFoldEntry { author: string; height: number; tx: VTx; txid: string; appBytes: string }
export interface KeyRecordFoldBinding { address: string; entry: number; commitment: string; txid: string; height: number }
export interface KeyRecordFoldCase { name: string; rules: KeyRecordFoldRules; entries: KeyRecordFoldEntry[]; expected: KeyRecordFoldBinding[] }

export const KEY_RECORD_FOLD_CASES: KeyRecordFoldCase[] = ${JSON.stringify(cases, null, 1)};

/** Rules no node build can have (K above H, or H named without a K above 0): a reader refuses them. */
export const KEY_RECORD_REFUSED_RULES: { name: string; rules: KeyRecordFoldRules }[] = ${JSON.stringify(REFUSED_RULES.map(([name, rules]) => ({ name, rules })), null, 1)};
`;

if (process.argv[2] === "--check") {
  const same = readFileSync(OUT, "utf8") === body;
  console.log(same ? "keyrecord-fold.ts is current" : "keyrecord-fold.ts differs from the generator: run it without --check");
  process.exit(same ? 0 : 1);
}
writeFileSync(OUT, body);
console.log(`wrote ${cases.length} fold cases and ${REFUSED_RULES.length} refused rule sets to packages/vectors/src/keyrecord-fold.ts`);
