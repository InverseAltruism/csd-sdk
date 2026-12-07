// Generator for the vectors of CONVENTION §42, the convention's minimum fee (packages/cairnx/test/vectors/cases-minfee.json).
// Each case is `{name, events, tipHeight, pqHeight, expect}`: `pqHeight` is H as the reader gives it (null while no node
// release names it) and `expect` is `{state}`, the canonical state, or `{error}`, the reason resolve() decides nothing
// ("absent" or "malformed"). The state is taken from the built dist; the property each case exists for is written by
// hand next to it and checked before the file is written, and every error is written by hand. The Python reference
// replays the same cases in minfee-crosslang.mjs. Rewrites the whole file, one case per line.
// Run: node conformance/gen-minfee-vectors.mjs (after building packages/cairnx).
import { writeFileSync } from "node:fs";
import * as R from "../packages/cairnx/dist/index.js";

const T = R.TREASURY_ADDR;
const A = "0x" + "a1".repeat(20), B = "0x" + "b2".repeat(20);
const MIN_P = R.CONVENTION_MIN_FEE_PROPOSE, MIN_A = R.CONVENTION_MIN_FEE_ATTEST;
let n = 0xfee00000;
const nid = () => "0x" + (n++).toString(16).padStart(64, "0");
// `fee` undefined leaves the field out: the reader read no fee.
const P = (built, height, who, fee, { paid = {}, pos = 1, id = nid(), ee = R.epochOf(height) + 1000 } = {}) => ({
  kind: "propose", id, proposer: who, uri: built.uri, payloadHash: built.payloadHash, expiresEpoch: ee, height, pos, paidTo: paid,
  ...(fee === undefined ? {} : { fee: typeof fee === "bigint" ? String(fee) : fee }),
});
const X = (target, height, who, score, fee, { paid = {}, pos = 2, txid = nid() } = {}) => ({
  kind: "attest", txid, proposalId: target, attester: who, score, confidence: 0, height, pos, paidTo: paid,
  ...(fee === undefined ? {} : { fee: typeof fee === "bigint" ? String(fee) : fee }),
});

const H = 160_000;           // the H these vectors give, above every gate of the convention
const built = [], fails = [];
const stateCase = (name, events, tipHeight, pqHeight, holds) => {
  let st;
  try { st = R.resolve(events, tipHeight, { pqHeight }); } catch (e) { fails.push(`${name}: resolve() threw ${e.message}`); return; }
  if (!holds(st)) fails.push(`${name}: the state does not hold the case's property`);
  built.push({ name, events, tipHeight, pqHeight, expect: { state: JSON.parse(R.canonicalState(st)) } });
};
const errorCase = (name, events, tipHeight, pqHeight, reason) => {
  try { R.resolve(events, tipHeight, { pqHeight }); fails.push(`${name}: resolve() gave a state, not the error ${reason}`); }
  catch (e) { if (!(e instanceof R.FeeUnknownError) || e.reason !== reason) fails.push(`${name}: expected FeeUnknownError ${reason}, got ${e.message}`); }
  built.push({ name, events, tipHeight, pqHeight, expect: { error: reason } });
};
const voided = (st, id) => st.events.some((e) => e.id === id && e.code === "FEE_BELOW_MINIMUM" && !e.ok);

// a token AAA of 1000 held by A, every record at the minimum
const issuer = (ticker) => R.deploy({ ticker, decimals: 0, supply: "1000", mint: "issuer" });
const roots = (h, fee) => [
  P(issuer("AAA"), h - 20, A, fee, { paid: { [T]: String(R.DEPLOY_FEE) } }),
  P(R.mint({ ticker: "AAA", amount: "1000" }), h - 19, A, fee),
];
const WANT = 100_000_000n;
const csdOffer = () => R.offer({ give: { ticker: "AAA", amount: "10" }, want: { value: String(WANT), payto: A }, taker: B });
const payFor = (events, offerId, h) => {
  const outs = R.requiredFillOutputs(R.resolve(events, h, { pqHeight: H }).offers[offerId], String(WANT));
  return Object.fromEntries(outs.map((x) => [x.to, String(x.value)]));
};

// ── a Propose: at the minimum and above it applies, under it the record is void ──
stateCase("minfee-deploy-at-minimum", [P(issuer("FEE"), H, A, MIN_P, { paid: { [T]: String(R.DEPLOY_FEE) } })], H + 5, H,
  (s) => s.tokens.FEE !== undefined && s.feesPaid === String(R.DEPLOY_FEE));
stateCase("minfee-deploy-above-minimum", [P(issuer("FEE"), H, A, 100_000_000n, { paid: { [T]: String(R.DEPLOY_FEE) } })], H + 5, H,
  (s) => s.tokens.FEE !== undefined);
{
  const d = P(issuer("FEE"), H, A, MIN_P - 1n, { paid: { [T]: String(R.DEPLOY_FEE) } });
  stateCase("minfee-deploy-below-minimum", [d], H + 5, H, (s) => s.tokens.FEE === undefined && s.feesPaid === "0" && voided(s, d.id));
}
// the rule holds at every height: a fee under the minimum below H, and with H unnamed, voids the record too
{
  const d = P(issuer("FEE"), H - 100, A, 0n, { paid: { [T]: String(R.DEPLOY_FEE) } });
  stateCase("minfee-deploy-below-minimum-before-h", [d], H - 95, H, (s) => s.tokens.FEE === undefined && voided(s, d.id));
  stateCase("minfee-deploy-below-minimum-h-unnamed", [d], H - 95, null, (s) => s.tokens.FEE === undefined && voided(s, d.id));
}
// a bid that paid under the minimum is no bid
{
  const b = P(R.bid({ want: { ticker: "AAA", amount: "5" }, give: { value: "1000" } }), H, B, MIN_P - 1n);
  stateCase("minfee-bid-below-minimum", [...roots(H, MIN_P), b], H + 5, H, (s) => s.bids[b.id] === undefined && voided(s, b.id));
}
// a void offer locks nothing, and a fill paid on it delivers nothing
{
  const o = P(csdOffer(), H, A, MIN_P - 1n);
  const ev = [...roots(H, MIN_P), o];
  ev.push(X(o.id, H + 1, B, R.SCORE_FILL, MIN_A, { paid: { [A]: String(WANT), [T]: String(R.tradeFee(WANT, R.FEE_BPS_V16)) } }));
  stateCase("minfee-offer-below-minimum-fill-ignored", ev, H + 5, H,
    (s) => s.offers[o.id] === undefined && s.balances.AAA[A].available === "1000" && s.balances.AAA[B] === undefined && voided(s, o.id));
}

// ── an Attest: a fill and a cancel at the minimum apply, under it they are void ──
{
  const o = P(csdOffer(), H, A, MIN_P);
  const base = [...roots(H, MIN_P), o];
  const pay = payFor(base, o.id, H);
  stateCase("minfee-fill-at-minimum", [...base, X(o.id, H + 1, B, R.SCORE_FILL, MIN_A, { paid: pay })], H + 5, H,
    (s) => s.offers[o.id].status === "filled" && s.balances.AAA[B].available === "10");
  const f = X(o.id, H + 1, B, R.SCORE_FILL, MIN_A - 1n, { paid: pay });
  stateCase("minfee-fill-below-minimum", [...base, f], H + 5, H,
    (s) => s.offers[o.id].status === "open" && s.balances.AAA[B] === undefined && voided(s, f.txid));
}
// a cancel that paid under the minimum leaves the offer open, to be filled (an untaken offer: a taker-bound one is a firm quote)
{
  const o = P(R.offer({ give: { ticker: "AAA", amount: "10" }, want: { value: String(WANT), payto: A } }), H, A, MIN_P);
  const base = [...roots(H, MIN_P), o];
  const c = X(o.id, H + 1, A, R.SCORE_CANCEL, MIN_A - 1n);
  stateCase("minfee-cancel-below-minimum", [...base, c], H + 5, H, (s) => s.offers[o.id].status === "open" && voided(s, c.txid));
  stateCase("minfee-cancel-at-minimum", [...base, X(o.id, H + 1, A, R.SCORE_CANCEL, MIN_A)], H + 5, H, (s) => s.offers[o.id].status === "cancelled");
}
// a name finalize that paid under the minimum leaves the reservation to lapse; at the minimum it registers the name
{
  const salt = "ab".repeat(8), h = H;
  const flow = (finFee) => [
    P(R.nameCommitRecord({ commit: R.nameCommit("feename", salt, A) }), h, A, MIN_P),
    P(R.nameClaim({ name: "feename", salt }), h + 1, A, MIN_P),
    P(R.nameFinalize({ name: "feename", salt }), h + 11, A, finFee, { paid: { [T]: String(R.nameRegFee("feename", h + 11)) } }),
  ];
  stateCase("minfee-nfinalize-at-minimum", flow(MIN_P), h + 60, H, (s) => s.names.feename?.owner === A && s.names.feename.pending === undefined);
  const ev = flow(MIN_P - 1n);
  stateCase("minfee-nfinalize-below-minimum", ev, h + 60, H, (s) => s.names.feename === undefined && voided(s, ev[2].id));
}

// ── no fee: taken below H and with H unnamed, not decided from H ──
{
  const ev = roots(H, undefined);                                  // fee-less, at H - 20 and H - 19
  const xfer = (h) => P(R.transfer({ ticker: "AAA", to: B, amount: "1" }), h, A, undefined);
  stateCase("minfee-absent-below-h", [...ev, xfer(H - 1)], H + 5, H, (s) => s.balances.AAA[B].available === "1");
  stateCase("minfee-absent-h-unnamed", [...ev, xfer(H + 1)], H + 5, null, (s) => s.balances.AAA[B].available === "1");
  errorCase("minfee-absent-propose-at-h", [...ev, xfer(H)], H + 5, H, "absent");
  const o = P(R.offer({ give: { ticker: "AAA", amount: "10" }, want: { value: String(WANT), payto: A } }), H - 5, A, undefined);
  stateCase("minfee-absent-attest-below-h", [...ev, o, X(o.id, H - 1, A, R.SCORE_CANCEL, undefined)], H + 5, H, (s) => s.offers[o.id].status === "cancelled");
  errorCase("minfee-absent-attest-at-h", [...ev, o, X(o.id, H, A, R.SCORE_CANCEL, undefined)], H + 5, H, "absent");
  errorCase("minfee-absent-attest-above-h", [...ev, o, X(o.id, H + 3, A, R.SCORE_CANCEL, undefined)], H + 5, H, "absent");
  // nothing below activation is read, its fee neither
  stateCase("minfee-absent-below-activation-not-read", [P(issuer("OLD"), R.ACTIVATION_HEIGHT - 1, A, undefined)], R.ACTIVATION_HEIGHT + 5, 1,
    (s) => Object.keys(s.tokens).length === 0);
}

// ── a fee that is not a decimal u64 is not taken, at any height ──
for (const [label, fee] of [["leading-zero", "025000000"], ["negative", "-1"], ["empty", ""], ["exponent", "2.5e7"], ["hex", "0x17d7840"],
  ["number", 25_000_000], ["null", null], ["two-to-the-64", "18446744073709551616"], ["4301-digits", "1".repeat(4301)]]) {
  errorCase(`minfee-malformed-${label}`, [P(issuer("BAD"), H - 100, A, fee, { paid: { [T]: String(R.DEPLOY_FEE) } })], H, null, "malformed");
}
stateCase("minfee-largest-u64", [P(issuer("BIG"), H, A, "18446744073709551615", { paid: { [T]: String(R.DEPLOY_FEE) } })], H + 5, H, (s) => s.tokens.BIG !== undefined);
// a repeat at V29 or above is dropped before its fee is read
{
  const d = P(issuer("DUP"), H, A, MIN_P, { paid: { [T]: String(R.DEPLOY_FEE) } });
  stateCase("minfee-repeat-dropped-before-its-fee", [d, { ...d, fee: "not a fee" }], H + 5, H, (s) => s.tokens.DUP !== undefined);
}

// A case named for a missing fee holds an event without one, and one named for below H holds one at H - 1 that applies.
for (const c of built) {
  const feeless = c.events.filter((e) => !("fee" in e));
  if (c.name.includes("absent") && feeless.length === 0) fails.push(`${c.name}: no event without a fee`);
  if (c.name.endsWith("-below-h") && !(c.expect.state && feeless.some((e) => e.height === H - 1))) fails.push(`${c.name}: no fee-less event at H - 1 taken`);
}
if (fails.length) { for (const f of fails) console.error(`  EXPECTATION FAILED ${f}`); console.error(`\n${fails.length} failed: cases-minfee.json not written`); process.exit(1); }
const path = new URL("../packages/cairnx/test/vectors/cases-minfee.json", import.meta.url);
writeFileSync(path, `{"format":1,"generatedFrom":"conformance/gen-minfee-vectors.mjs; states from the shipping JS resolver, properties and errors by hand",\n"cases":[\n${built.map((c) => JSON.stringify(c)).join(",\n")}\n]}\n`);
console.log(`wrote ${built.length} vectors (${built.filter((c) => c.expect.error).length} errors) -> cases-minfee.json`);
