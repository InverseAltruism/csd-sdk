// B6 rider (REBIND): executable pins on the pieces of the public export surface that downstream
// re-vendors depend on. The wallet re-vendor consumes dist/index.d.ts; a symbol silently dropped from
// the surface (an index.ts refactor, a tsup config change) would ship a vendor bundle whose .d.ts no
// longer carries it, and the miss would surface only at the consumer's compile - far from the cause.
//
// CONF_TOKEN_FILL is the one this rider was opened for: the 1_000_000 token-fill confidence sentinel
// (`applyTokenFill` in src/resolve/attest.ts requires ev.confidence === CONF_TOKEN_FILL for a token-debiting fill). Verified already
// exported at authoring time (types.ts `export *`); this test PINS it so it cannot regress unnoticed.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as root from "../src/index.js";

import {
  CAIRNX_EVENT_RULE, CAP_CODES, CONF_TOKEN_FILL, EVENTS_HASH_START, FCLAIM_MAX_HOLD_SPAN, FINAL_DEPTH, REASON_CODES, REASON_CODE_OUTCOME, RecordError,
  applyOrder, blockEvents, blockMembers, eventId, eventOfTx, eventsHash, eventsHashStep, explainRecord, fillEndorsement, nameView, offerFillTooLate,
  resolveNameIn, stateHash, CAIRNX_CORE_VERSION, GATE_HEIGHTS,
} from "../src/index.js";

assert.equal(CONF_TOKEN_FILL, 1_000_000, "CONF_TOKEN_FILL must be the 1_000_000 sentinel (a different value forks token-fill acceptance)");

// The built artifact the re-vendor actually consumes must carry it too (dist freshness is separately
// enforced by check-lockstep; this reads the artifact, not the source).
const dts = readFileSync(new URL("../dist/index.d.ts", import.meta.url), "utf8");
assert.ok(/\bCONF_TOKEN_FILL\b/.test(dts), "dist/index.d.ts must export CONF_TOKEN_FILL (the wallet re-vendor picks the surface up from the built .d.ts)");
assert.ok(/CONF_TOKEN_FILL = 1000000/.test(dts), "dist/index.d.ts must pin CONF_TOKEN_FILL's literal value");

// cairn-sdk's preverifyOffer runs these two over the served offer for a caller's address and tip (one home, no SDK copy
// of the taker, routing, delivery or expiry rules).
assert.equal(typeof fillEndorsement, "function", "fillEndorsement is a root export");
assert.equal(typeof offerFillTooLate, "function", "offerFillTooLate is a root export");
// The site's refusal before the reservation fee reads which listed fills may lie below the fill check's window with it.
assert.equal(FCLAIM_MAX_HOLD_SPAN, 89, "FCLAIM_MAX_HOLD_SPAN is a root export (89)");
// The rule from a block to events (CONVENTION §33): the scanner, the wallet, the site and the replica's sources call it.
for (const [name, fn] of [["eventOfTx", eventOfTx], ["blockMembers", blockMembers], ["blockEvents", blockEvents]] as const)
  assert.equal(typeof fn, "function", `${name} is a root export`);
// The apply order of section 33.3 that resolve() sorts with: the replica re-exports it.
for (const [name, fn] of [["applyOrder", applyOrder], ["eventId", eventId]] as const) assert.equal(typeof fn, "function", `${name} is a root export`);
assert.deepEqual(CAIRNX_EVENT_RULE, { domain: "cairnx:v1", activationHeight: 29_860 }, "CAIRNX_EVENT_RULE is cairnx:v1 from 29,860");
// The hashes two replicas compare (CONVENTION §34): the service, the replica and the comparator call them.
for (const [name, fn] of [["stateHash", stateHash], ["eventsHashStep", eventsHashStep], ["eventsHash", eventsHash]] as const)
  assert.equal(typeof fn, "function", `${name} is a root export`);
assert.equal(EVENTS_HASH_START, "0x" + "00".repeat(32), "EVENTS_HASH_START is 32 zero bytes");
assert.equal(FINAL_DEPTH, 12, "FINAL_DEPTH is the depth CONVENTION section 38 names");
// The reason codes (CONVENTION §40): the service's record feed and alarms, cairn-sdk and the wallet read them.
assert.ok(Array.isArray(REASON_CODES) && REASON_CODES.includes("TOKEN_DEPLOYED"), "REASON_CODES is a root export");
assert.equal(REASON_CODE_OUTCOME.TOKEN_DEPLOYED, "applied", "REASON_CODE_OUTCOME is a root export");
assert.deepEqual([...CAP_CODES], ["CAP_PENDING_RESERVATIONS", "CAP_PENDING_RECAPTURES", "CAP_LIVE_HOLDS"], "CAP_CODES is a root export");
assert.equal(typeof explainRecord, "function", "explainRecord is a root export");
assert.ok(new RecordError("RECORD_BAD_TICKER") instanceof Error, "RecordError is a root export");
// Forward resolution (CONVENTION §35.4): the service re-exports resolveNameIn, the replica's name() reads nameView.
for (const [name, fn] of [["resolveNameIn", resolveNameIn], ["nameView", nameView]] as const) assert.equal(typeof fn, "function", `${name} is a root export`);
// The core's version and its gate table: the resolver hands the version to cairnx-api, the replica compares tables.
assert.equal(typeof CAIRNX_CORE_VERSION, "string", "CAIRNX_CORE_VERSION is a root export");
assert.ok(Object.isFrozen(GATE_HEIGHTS), "GATE_HEIGHTS is a root export");
// The fee of §42 a reader binds: cairnx-replica and the admission check's callers read them from the root.
for (const name of ["feeOfTx", "feeFromSources", "isFee"] as const) assert.equal(typeof root[name], "function", `${name} is a root export`);
// §42 by kind and height: cairn's Uplink fold applies the minimum to records outside a CairnX domain. A consumer imports
// the built entry, so the answers are read from dist/index.js.
const entry = (await import(new URL("../dist/index.js", import.meta.url).href)) as { feeVerdict?: typeof root.feeVerdict };
assert.equal(typeof entry.feeVerdict, "function", "feeVerdict is exported from the package entry (dist/index.js)");
const verdict = entry.feeVerdict!;
const H = 1_000;
const answers: [string, ReturnType<typeof verdict>, ReturnType<typeof verdict>][] = [
  ["no fee, H null", verdict(undefined, "propose", 5_000, null), null],
  ["no fee below H", verdict(undefined, "attest", H - 1, H), null],
  ["no fee at H", verdict(undefined, "propose", H, H), "absent"],
  ["no fee above H", verdict(undefined, "attest", H + 1, H), "absent"],
  ["a number", verdict(25_000_000, "propose", 1, null), "malformed"],
  ["a leading zero", verdict("025000000", "propose", 1, null), "malformed"],
  ["a sign", verdict("-1", "attest", H, H), "malformed"],
  ["2^64", verdict("18446744073709551616", "attest", 1, null), "malformed"],
  ["Propose one unit under its minimum, H null", verdict("24999999", "propose", 1, null), "below"],
  ["Propose one unit under its minimum, from H", verdict("24999999", "propose", H, H), "below"],
  ["Propose at its minimum", verdict("25000000", "propose", H, H), null],
  ["Attest one unit under its minimum, H null", verdict("4999999", "attest", 1, null), "below"],
  ["Attest one unit under its minimum, from H", verdict("4999999", "attest", H, H), "below"],
  ["Attest at its minimum", verdict("5000000", "attest", H, H), null],
  ["Attest paying 24999999, over its own minimum", verdict("24999999", "attest", H, H), null],
];
for (const [what, got, want] of answers) assert.equal(got, want, `feeVerdict: ${what} is ${String(want)}`);
// H as resolve() takes it (pqHeightOf): null or a safe integer above 0; anything else throws, fee or not.
const refused: [string, unknown][] = [["NaN", NaN], ["0", 0], ["-1", -1], ["1.5", 1.5], ["2^53", 2 ** 53], ["undefined", undefined], ["a string", "100"]];
for (const [what, h] of refused)
  assert.throws(() => verdict(undefined, "propose", 100, h as number | null), /pqHeight/, `feeVerdict refuses H ${what}`);
assert.throws(() => verdict("25000000", "attest", 100, NaN), /pqHeight/, "feeVerdict refuses H NaN with a fee given");
const names = ["fillEndorsement", "offerFillTooLate", "FCLAIM_MAX_HOLD_SPAN", "eventOfTx", "blockMembers", "blockEvents", "CAIRNX_EVENT_RULE", "applyOrder", "eventId",
  "stateHash", "eventsHashStep", "eventsHash", "EVENTS_HASH_START", "FINAL_DEPTH", "REASON_CODES", "REASON_CODE_OUTCOME", "CAP_CODES", "ReasonCode", "AppliedCode",
  "RefusalCode", "RecordCode", "explainRecord", "RecordError", "resolveNameIn", "nameView", "ResolvedName", "NameView", "NameViewState",
  "CAIRNX_CORE_VERSION", "GATE_HEIGHTS", "GateName", "feeOfTx", "feeFromSources", "isFee", "feeVerdict", "feesThatDecide", "readDecidingFees"];
for (const name of names) assert.ok(new RegExp(`\\b${name}\\b`).test(dts), `dist/index.d.ts must export ${name}`);

// §42, a reader that has not read a fee: the wallet's and the site's fill checks read the fees that decide with these.
for (const name of ["feesThatDecide", "readDecidingFees"] as const) assert.equal(typeof root[name], "function", `${name} is a root export`);
assert.ok(/unreadFee\?: "undecided" \| "by-rule"/.test(dts), "dist/index.d.ts carries ResolveOptions.unreadFee");

// The replay's private store and its check mode stay internal: resolve() is the root export's only resolver.
assert.ok(/declare function resolve\b/.test(dts), "the declaration pattern finds resolve");
for (const name of ["replay", "replayUnread", "createStore", "createContext"]) {
  assert.ok(!(name in root), `${name} is not a root export`);
  assert.ok(!new RegExp(`declare (function|const) ${name}\\b`).test(dts), `dist/index.d.ts declares no ${name}`);
}

console.log(`cairnx-core export surface: ${10 + 4 + 2 + 5 + 2 + 2 + 3 + 1 + answers.length + refused.length + 1 + names.length + 3 + 9} passed (CONF_TOKEN_FILL, fillEndorsement, offerFillTooLate, FCLAIM_MAX_HOLD_SPAN, the §33 rule's four names and its applyOrder and eventId, the §34 hashes' four, the §40 codes' nine, the §35.4 forward resolution's five, the version and the gate table, the §42 fee's three, feeVerdict and its ${answers.length} answers and ${refused.length + 1} refused heights from dist/index.js, feesThatDecide, readDecidingFees and the unreadFee option, all pinned in dist .d.ts; replay, replayUnread, createStore and createContext absent)`);
