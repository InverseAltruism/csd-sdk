// CONVENTION §42, a reader that has not read a fee (resolve()'s unreadFee "by-rule"). The lemma the option rests on,
// over the corpus and every vector stream: a record its rules refuse and the same record void give the same state,
// recaptures and fclaims, and with its fee unread the by-rule replay returns that state; a record that decides state,
// left without its fee, stops the replay naming it. Every refusal a stream can reach is checked here, or this file fails.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CONVENTION_MIN_FEE_ATTEST, CONVENTION_MIN_FEE_PROPOSE, DEPLOY_FEE, FeeUnknownError, REASON_CODES, REASON_CODE_OUTCOME, SCORE_FILL, TREASURY_ADDR, V29_HEIGHT,
  canonicalState, deploy, epochOf, fclaim, fclaimHoldEnd, feesThatDecide, mint, newReplayContext, offer, readDecidingFees, resolve,
  type AppliedEvent, type CairnXState, type ChainEvent, type ProposeEvent,
} from "../src/index.js";
import { REFUSALS_THAT_WRITE, decidesState } from "../src/codes.js";
import { UNREACHABLE_CODES } from "./support/unreachable-codes.js";

let pass = 0;
const ok = (name: string, cond: boolean) => { assert.ok(cond, name); pass++; };
const json = <T>(f: string): T => JSON.parse(readFileSync(new URL(`./vectors/${f}`, import.meta.url), "utf8")) as T;
const key = (x: unknown) => JSON.stringify(x);
const idOf = (e: ChainEvent) => (e.kind === "propose" ? e.id : e.txid);
const minimum = (e: ChainEvent) => String(e.kind === "propose" ? CONVENTION_MIN_FEE_PROPOSE : CONVENTION_MIN_FEE_ATTEST);
const unread = (e: ChainEvent): ChainEvent => { const { fee: _fee, ...rest } = e; return rest as ChainEvent; };
const same = (a: CairnXState, b: CairnXState) =>
  canonicalState(a) === canonicalState(b) && key(a.recaptures) === key(b.recaptures) && key(a.fclaims) === key(b.fclaims);
const outcome = <T>(f: () => T): T | Error => { try { return f(); } catch (e) { return e as Error; } };
const BY_RULE = { unreadFee: "by-rule" } as const;

// ── the streams: the corpus with its fees, and every vector stream with each event at its kind's minimum unless it gives
//    a fee; H at each stream's lowest height, so every event is at or above it ──
type Stream = { name: string; events: ChainEvent[]; tipHeight: number; onePerCode?: boolean };
const streams: Stream[] = [];
const corpus = json<{ events: ChainEvent[]; tipHeight: number }>("replay-corpus.json");
const { fees } = json<{ fees: Record<string, string> }>("replay-corpus-fees.json");
const corpusWithFees = corpus.events.map((e) => ({ ...e, fee: fees[idOf(e)] }));
// the corpus checks every refused record and, of the records that decide, one per code
streams.push({ name: "corpus", events: corpusWithFees, tipHeight: corpus.tipHeight, onePerCode: true });
const codes = json<{ resolve: Stream[]; records: { name: string; uri: string; payloadHash: string }[] }>("codes.json");
for (const c of codes.resolve) streams.push({ ...c, name: `codes.json:${c.name}` });
// (a case of cases-minfee.json whose fee is malformed decides nothing at any H, so it has no state to compare)
for (const f of ["cases.json", "cases-rules.json", "cases-v29.json", "cases-convention.json", "cases-minfee.json"])
  for (const c of json<{ cases: (Stream & { expect?: { error?: string } })[] }>(f).cases)
    if (c.expect?.error !== "malformed") streams.push({ ...c, name: `${f}:${c.name}` });
// the record cases of codes.json, each as a Propose, for the refusals made before any handler
streams.push({
  name: "codes.json records", tipHeight: 50_010,
  events: codes.records.map((r, i) => ({ kind: "propose", id: `0x${(i + 1).toString(16).padStart(64, "0")}`, proposer: "0x" + "a1".repeat(20),
    uri: r.uri, payloadHash: r.payloadHash, expiresEpoch: 9_999, height: 50_000, pos: i, paidTo: {} }) as ChainEvent),
});
// a partial offer under the buyer's live reservation: another address's reservation and its score-100 attests on the
// offer, the buyer's reservation and its own, for the open-lane refusals of the partial-fill path
const partialLane = (() => {
  const A = "0x" + "a1".repeat(20), B = "0x" + "b2".repeat(20), C = "0x" + "c3".repeat(20), h = V29_HEIGHT;
  const x = (n: number) => "0x" + n.toString(16).padStart(64, "0"), E = epochOf(h + 3) + 2, tip = fclaimHoldEnd(E) - 5;
  const P = (i: number, r: { uri: string; payloadHash: string }, height: number, who: string, ee = 9_999): ChainEvent =>
    ({ kind: "propose", id: x(i), proposer: who, uri: r.uri, payloadHash: r.payloadHash, expiresEpoch: ee, height, pos: 0, paidTo: i === 1 ? { [TREASURY_ADDR]: String(DEPLOY_FEE) } : {} });
  const fill = (i: number, target: number, height: number): ChainEvent =>
    ({ kind: "attest", txid: x(i), proposalId: x(target), attester: C, score: SCORE_FILL, confidence: 0, height, pos: 0, paidTo: { [A]: "500000000", [TREASURY_ADDR]: "7500000" } });
  const events = [P(1, deploy({ ticker: "AAA", decimals: 0, supply: "1000", mint: "issuer" }), h, A), P(2, mint({ ticker: "AAA", amount: "1000" }), h + 1, A),
    P(3, offer({ give: { ticker: "AAA", amount: "10" }, want: { value: "500000000", payto: A }, min: "100000000" }), h + 2, A),
    P(4, fclaim({ offer: x(3) }), h + 3, B, E), P(5, fclaim({ offer: x(3) }), tip - 2, C, epochOf(tip - 2) + 1),
    fill(6, 3, tip - 1), fill(7, 4, tip), fill(8, 5, tip - 1)];
  return { name: "partial offer under a live reservation", events, tipHeight: tip };
})();
ok("sanity: on the partial offer the rules refuse the other address's reservation and each of its attests",
  resolve(partialLane.events, partialLane.tipHeight, { pqHeight: null }).events.slice(-4).map((e) => e.code).join()
    === "CLAIM_HOLD_LIVE,FILL_WRONG_TARGET,FILL_FCLAIM_NOT_CURRENT,FILL_NO_LIVE_CLAIM");
streams.push(partialLane);

const reached = new Set<string>();
let refusedChecked = 0, decidingChecked = 0, quiet = 0;
for (const s of streams) {
  if (s.events.length === 0) continue;
  const evs = s.events.map((e) => (e.fee === undefined ? { ...e, fee: minimum(e) } : e));
  const opts = { pqHeight: Math.min(...evs.map((e) => e.height)) };
  const base = resolve(evs, s.tipHeight, opts);
  const entries = new Map<string, AppliedEvent[]>();
  for (const x of base.events) entries.set(x.id, [...(entries.get(x.id) ?? []), x]);
  const twin = (id: string, f: (e: ChainEvent) => ChainEvent) => evs.map((e) => (idOf(e) === id ? f(e) : e));
  const seenCodes = new Set<string>();
  const leftUnread: string[] = [];
  for (const id of new Set(evs.map(idOf))) {
    const ents = entries.get(id) ?? [];
    const what = ents.map((x) => x.code).join("+") || "no entry";
    const deciding = ents.find(decidesState);
    if (deciding) {
      if (s.onePerCode && seenCodes.has(deciding.code!)) continue;
      seenCodes.add(deciding.code!);
      const r = outcome(() => resolve(twin(id, unread), s.tipHeight, { ...opts, ...BY_RULE }));
      ok(`${s.name}: ${id} (${what}) with its fee unread stops the by-rule replay naming it`, r instanceof FeeUnknownError && r.reason === "absent" && r.id === id);
      decidingChecked++;
      continue;
    }
    for (const x of ents) reached.add(x.code!);
    const voided = resolve(twin(id, (e) => ({ ...e, fee: "0" })), s.tipHeight, opts);
    ok(`${s.name}: ${id} (${what}) refused and void give the same state, recaptures and fclaims`, same(voided, base));
    // a record void for its fee decides once its fee is unread: its other rules may apply it (exactness, below)
    if (ents.some((x) => x.code === "FEE_BELOW_MINIMUM")) continue;
    const r = outcome(() => resolve(twin(id, unread), s.tipHeight, { ...opts, ...BY_RULE }));
    ok(`${s.name}: ${id} (${what}) with its fee unread, the by-rule replay returns that state (${r instanceof Error ? r.message : "returned"})`,
      !(r instanceof Error) && same(r, base));
    leftUnread.push(id);
    refusedChecked++;
  }
  const stripped = evs.map((e) => (leftUnread.includes(idOf(e)) ? unread(e) : e));
  ok(`${s.name}: with all ${leftUnread.length} refused records' fees unread none decides, and the by-rule replay returns the state`,
    feesThatDecide(stripped, s.tipHeight, opts).length === 0 && same(resolve(stripped, s.tipHeight, { ...opts, ...BY_RULE }), base));
  quiet++;
}

// ── the reach: every refusal a stream can produce was checked above ──
const refusals = REASON_CODES.filter((c) => REASON_CODE_OUTCOME[c] === "refused");
const missing = refusals.filter((c) => !reached.has(c) && !UNREACHABLE_CODES.has(c));
ok(`every refusal a stream can reach is checked as refused and void (${missing.join(", ") || "none missing"}; ${reached.size} reached)`, missing.length === 0);
ok("the refusals that write are refusals no stream reaches (a stream that reaches one needs its own case here)",
  REFUSALS_THAT_WRITE.every((c) => REASON_CODE_OUTCOME[c] === "refused" && UNREACHABLE_CODES.has(c) && !reached.has(c)));

// ── the predicate: applied entries and the refusals that write decide; every other refusal does not ──
ok("NAME_NOT_LAPSED decides: its nfinalize drops the recapture reservation before it refuses", decidesState({ ok: false, code: "NAME_NOT_LAPSED" }));
ok("an applied entry decides, a refusal that writes nothing does not",
  decidesState({ ok: true, code: "NAME_FINALIZED" }) && !decidesState({ ok: false, code: "NAME_NO_RESERVATION" }) && !decidesState({ ok: false }));

// ── the honest path: with every fee read, with H null and below H the option changes nothing, log included ──
{
  const H = corpus.events[0]!.height;
  ok("the corpus with every fee read, H at its first event: by-rule gives resolve()'s result, log included",
    key(resolve(corpusWithFees, corpus.tipHeight, { pqHeight: H, ...BY_RULE })) === key(resolve(corpusWithFees, corpus.tipHeight, { pqHeight: H })));
  ok("the corpus without fees, H null: by-rule gives resolve()'s result, log included",
    key(resolve(corpus.events, corpus.tipHeight, { pqHeight: null, ...BY_RULE })) === key(resolve(corpus.events, corpus.tipHeight, { pqHeight: null })));
  ok("the corpus without fees, H above its tip: by-rule gives resolve()'s result, log included",
    key(resolve(corpus.events, corpus.tipHeight, { pqHeight: corpus.tipHeight + 1, ...BY_RULE })) === key(resolve(corpus.events, corpus.tipHeight, { pqHeight: corpus.tipHeight + 1 })));
  ok("the corpus without fees, H at its first event: by-rule names the first record that applies",
    (() => { const r = outcome(() => resolve(corpus.events, corpus.tipHeight, { pqHeight: H, ...BY_RULE })); return r instanceof FeeUnknownError && r.id === feesThatDecide(corpus.events, corpus.tipHeight, { pqHeight: H })[0]; })());
  // A height outside the chain's domain leaves applyOrder inconsistent, so a second sort may move events: the option
  // folds in the one order the default sorts to.
  const d = deploy({ ticker: "AAA", decimals: 0, supply: "1000", mint: "issuer" });
  const nan = ([id, who, height, pos]: [string, string, number, number]): ChainEvent => ({ kind: "propose", id: "0x" + id.padStart(64, "0"),
    proposer: "0x" + who.repeat(20), uri: d.uri, payloadHash: d.payloadHash, expiresEpoch: 9_999, height, pos, paidTo: { [TREASURY_ADDR]: "100000000" } });
  const odd = ([["aa03b6", "01", NaN, 1], ["bdf62d", "02", 50_002, 2], ["4b1c26", "03", NaN, 2], ["37266c", "04", 50_001, 2], ["e0f384", "05", 50_000, 2]] as const)
    .map((e) => nan([...e]));
  ok("deploys at a NaN height, H null: by-rule gives resolve()'s result, log included",
    key(outcome(() => resolve(odd, 50_010, { pqHeight: null, ...BY_RULE }))) === key(outcome(() => resolve(odd, 50_010, { pqHeight: null }))));
  const bad = outcome(() => resolve(corpusWithFees.slice(0, 3).map((e, i) => (i === 2 ? { ...e, fee: "0x10" } : unread(e))), corpus.tipHeight, { pqHeight: H, ...BY_RULE }));
  ok("a malformed fee stops the by-rule replay as before", bad instanceof FeeUnknownError && bad.reason === "malformed");
  ok("an unreadFee other than the two is refused", (() => { const r = outcome(() => resolve([], 1, { unreadFee: "by rule" as never })); return r instanceof Error && !(r instanceof FeeUnknownError) && /unreadFee/.test(r.message); })());
  ok("the held replay context refuses the option at construction", (() => { const r = outcome(() => newReplayContext({ pqHeight: null, ...BY_RULE })); return r instanceof Error && /unreadFee/.test(r.message); })());
}

// ── readDecidingFees over the corpus: one read of exactly the records that decide, and the state with every fee ──
{
  const H = corpus.events[0]!.height;
  const bare = corpusWithFees.map(unread);
  const asked: string[][] = [];
  const read = async (need: readonly ChainEvent[]) => { asked.push(need.map(idOf)); return need.map((e) => fees[idOf(e)]); };
  const got = await readDecidingFees(bare, corpus.tipHeight, read, { pqHeight: H });
  const full = resolve(corpusWithFees, corpus.tipHeight, { pqHeight: H });
  const decides = new Set(full.events.filter(decidesState).map((x) => x.id));
  ok(`one read, of the ${decides.size} records that decide and no other (${asked.map((a) => a.length).join(", ")} asked)`,
    asked.length === 1 && asked[0]!.length === decides.size && asked[0]!.every((id) => decides.has(id)));
  ok("the events it returns give the state with every fee read", same(resolve(got, corpus.tipHeight, { pqHeight: H, ...BY_RULE }), full));
  ok(`it leaves the ${corpusWithFees.length - decides.size} other fees unread`, got.filter((e) => e.fee === undefined).length === corpusWithFees.length - decides.size);
}

// ── a record that decides and pays under the minimum is void, which can make another record apply: a second round ──
{
  const A = "0x" + "a1".repeat(20), B = "0x" + "b2".repeat(20);
  const d = deploy({ ticker: "AAA", decimals: 0, supply: "1000", mint: "issuer" });
  const P = (id: string, who: string, pos: number): ProposeEvent =>
    ({ kind: "propose", id, proposer: who, uri: d.uri, payloadHash: d.payloadHash, expiresEpoch: 9_999, height: 50_000, pos, paidTo: { [TREASURY_ADDR]: "100000000" } });
  const first = P("0x" + "01".repeat(32), A, 0), second = P("0x" + "02".repeat(32), B, 1);
  const H = 50_000;
  const evs = [first, second];
  ok("sanity: the second deploy of the ticker is refused while the first applies", resolve(evs.map((e) => ({ ...e, fee: minimum(e) })), H, { pqHeight: H }).events.map((x) => x.code).join() === "TOKEN_DEPLOYED,TOKEN_TICKER_TAKEN");
  const paid: Record<string, string> = { [first.id]: "24999999", [second.id]: "25000000" };
  const asked: string[][] = [];
  const got = await readDecidingFees(evs, H, async (need) => { asked.push(need.map(idOf)); return need.map((e) => paid[idOf(e)]); }, { pqHeight: H });
  ok(`the first deploy read under the minimum is void, so the second applies and is read next (${key(asked)})`,
    key(asked) === key([[first.id], [second.id]]) && resolve(got, H, { pqHeight: H }).tokens.AAA?.deployer === B);
  const thrown = async (read: (need: readonly ChainEvent[]) => Promise<readonly (string | undefined)[]>) => {
    try { await readDecidingFees(evs, H, read, { pqHeight: H }); return null; } catch (e) { return e as Error; }
  };
  const fromRead = await thrown(async () => { throw new Error("source unavailable"); });
  ok("a throw from read propagates", fromRead?.message === "source unavailable");
  const none = await thrown(async (need) => need.map(() => undefined));
  ok("a fee read as undefined throws FeeUnknownError absent naming the record", none instanceof FeeUnknownError && none.reason === "absent" && none.id === first.id);
  const short = await thrown(async () => []);
  ok("an answer of another length throws", short instanceof Error && /0 fees read for 1 events/.test(short.message));
}

// ── a repeat of an id at V29 or above, which the fold drops before its fee: it decides nothing and is read once ──
{
  const d = deploy({ ticker: "AAA", decimals: 0, supply: "1000", mint: "issuer" }), H = V29_HEIGHT;
  const copy: ChainEvent = { kind: "propose", id: "0x" + "03".repeat(32), proposer: "0x" + "a1".repeat(20), uri: d.uri, payloadHash: d.payloadHash,
    expiresEpoch: 9_999, height: H, pos: 0, paidTo: { [TREASURY_ADDR]: "100000000" } };
  const read = { ...copy, fee: "25000000" };
  ok("a repeat without its fee after the copy read: by-rule gives resolve()'s result, log included",
    key(outcome(() => resolve([read, copy], H, { pqHeight: H, ...BY_RULE }))) === key(resolve([read, copy], H, { pqHeight: H })));
  const asked: string[][] = [];
  ok(`both copies without their fee: the id is named once (${key(feesThatDecide([copy, copy], H, { pqHeight: H }))})`, key(feesThatDecide([copy, copy], H, { pqHeight: H })) === key([copy.id]));
  const got = await readDecidingFees([copy, { ...copy }], H, async (need) => { asked.push(need.map(idOf)); return need.map(() => "25000000"); }, { pqHeight: H });
  ok(`both copies without their fee: one read of one event, and both carry it (${key(asked)})`,
    key(asked) === key([[copy.id]]) && got.every((e) => e.fee === "25000000") && key(resolve(got, H, { pqHeight: H })) === key(resolve([read, read], H, { pqHeight: H })));
}

// ── the events given later first: the ids are named, and the repeats dropped, in apply order ──
{
  const H = V29_HEIGHT;
  const P = (id: string, ticker: string, height: number, fee?: string): ChainEvent => {
    const d = deploy({ ticker, decimals: 0, supply: "1000", mint: "issuer" });
    return { kind: "propose", id: "0x" + id.repeat(32), proposer: "0x" + "a1".repeat(20), uri: d.uri, payloadHash: d.payloadHash, expiresEpoch: 9_999,
      height, pos: 0, paidTo: { [TREASURY_ADDR]: "100000000" }, ...(fee ? { fee } : {}) };
  };
  const later = P("05", "BBB", H + 1), earlier = P("04", "AAA", H);
  const named = feesThatDecide([later, earlier], H + 1, { pqHeight: H });
  ok(`two records that apply, given later first: feesThatDecide names them in apply order (${key(named)})`, key(named) === key([idOf(earlier), idOf(later)]));
  const thrown = outcome(() => resolve([later, earlier], H + 1, { pqHeight: H, ...BY_RULE }));
  ok("the same, by-rule: the error names the earlier record", thrown instanceof FeeUnknownError && thrown.id === idOf(earlier));
  const read = P("06", "CCC", H, "25000000"), repeat = P("06", "CCC", H + 1);
  ok("a later repeat without its fee given before the copy read: by-rule gives resolve()'s result, log included",
    key(outcome(() => resolve([repeat, read], H + 1, { pqHeight: H, ...BY_RULE }))) === key(resolve([repeat, read], H + 1, { pqHeight: H })));
}

console.log(`unread fees (CONVENTION §42): ${pass} passed (${streams.length} streams, ${quiet} with every refused fee unread; ${refusedChecked} refused records checked as void and unread, ${decidingChecked} deciding records named)`);
