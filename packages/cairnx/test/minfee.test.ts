// CONVENTION §42, the convention's minimum fee at every height: the vectors of cases-minfee.json, the corpus with each
// event's fee folding exactly as without it, the replay context taking an unknown fee before it writes anything, and the
// constants and option forms.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MIN_FEE_ATTEST, MIN_FEE_PROPOSE } from "@inversealtruism/csd-codec";
import {
  CONVENTION_MIN_FEE_ATTEST, CONVENTION_MIN_FEE_PROPOSE, FeeUnknownError, canonicalState, newReplayContext, resolve, stateHash,
  type ChainEvent,
} from "../src/index.js";

let pass = 0;
const ok = (name: string, cond: boolean) => { assert.ok(cond, name); pass++; };
const json = <T>(f: string): T => JSON.parse(readFileSync(new URL(`./vectors/${f}`, import.meta.url), "utf8")) as T;
const key = (x: unknown) => JSON.stringify(x);
const reasonOf = (f: () => unknown): string | null => {
  try { f(); return null; } catch (e) { return e instanceof FeeUnknownError ? e.reason : `not a FeeUnknownError: ${(e as Error).message}`; }
};

// ── the constants: the node's floors below H, held by the convention for every height ──
ok("the Propose minimum is 0.25 CSD, the node's floor below H", CONVENTION_MIN_FEE_PROPOSE === 25_000_000n && CONVENTION_MIN_FEE_PROPOSE === BigInt(MIN_FEE_PROPOSE));
ok("the Attest minimum is 0.05 CSD, the node's floor below H", CONVENTION_MIN_FEE_ATTEST === 5_000_000n && CONVENTION_MIN_FEE_ATTEST === BigInt(MIN_FEE_ATTEST));

// ── the vectors ──
type Case = { name: string; events: ChainEvent[]; tipHeight: number; pqHeight: number | null; expect: { state?: unknown; error?: string } };
const { format, cases } = json<{ format: number; cases: Case[] }>("cases-minfee.json");
ok("cases-minfee.json is format 1", format === 1);
for (const c of cases) {
  const r = reasonOf(() => resolve(c.events, c.tipHeight, { pqHeight: c.pqHeight }));
  if (c.expect.error !== undefined) ok(`${c.name}: resolve() decides nothing (${c.expect.error})`, r === c.expect.error);
  else ok(`${c.name}: the canonical state`, r === null && canonicalState(resolve(c.events, c.tipHeight, { pqHeight: c.pqHeight })) === key(c.expect.state));
}
ok("the vectors hold both kinds of record void, both errors and an honest record at the minimum",
  ["minfee-deploy-below-minimum", "minfee-fill-below-minimum", "minfee-absent-propose-at-h", "minfee-malformed-number", "minfee-fill-at-minimum"]
    .every((n) => cases.some((c) => c.name === n)));

// ── the honest path, production's call shape: the corpus with each event's fee folds exactly as without it ──
const corpus = json<{ events: ChainEvent[]; tipHeight: number }>("replay-corpus.json");
const { fees } = json<{ fees: Record<string, string> }>("replay-corpus-fees.json");
const idOf = (e: ChainEvent) => (e.kind === "propose" ? e.id : e.txid);
const withFees = corpus.events.map((e) => ({ ...e, fee: fees[idOf(e)] }));
ok("every corpus event has its fee", withFees.every((e) => typeof e.fee === "string"));
ok("every corpus fee is at or above its kind's minimum", withFees.every((e) => BigInt(e.fee!) >= (e.kind === "propose" ? CONVENTION_MIN_FEE_PROPOSE : CONVENTION_MIN_FEE_ATTEST)));
const pins = json<{ hashes: Record<string, string> }>("replay-hashes.json").hashes;
for (const h of Object.keys(pins).map(Number)) {
  const st = resolve(withFees.filter((e) => e.height <= h), h);
  ok(`corpus with fees @${h}: the pinned state hash, and the result (log included) equal to the one without fees`,
    stateHash(st) === `0x${pins[String(h)]}` && key(st) === key(resolve(corpus.events.filter((e) => e.height <= h), h)));
}
// with H named below the corpus's events, a fee-less event is not decided, and the same events with their fees fold as before
const H = corpus.events[0]!.height;
ok("H named at the corpus's first event: the corpus without fees is not decided", reasonOf(() => resolve(corpus.events, corpus.tipHeight, { pqHeight: H })) === "absent");
ok("H named at the corpus's first event: the corpus with fees folds as without H",
  key(resolve(withFees, corpus.tipHeight, { pqHeight: H })) === key(resolve(corpus.events, corpus.tipHeight)));

// ── the replay context takes an unknown fee before it writes anything ──
{
  const byHeight = [...withFees].sort((a, b) => a.height - b.height);
  const first = byHeight[0]!.height, cut = byHeight[40]!.height;
  const ctx = newReplayContext();
  ctx.advance(first, byHeight.filter((e) => e.height <= first));
  const next = byHeight.filter((e) => e.height > first && e.height <= cut);
  const broken = next.map((e, i) => (i === next.length - 1 ? { ...e, fee: "0x17d7840" } : e));
  ok("an advance holding a fee that is not a decimal u64 throws FeeUnknownError malformed", reasonOf(() => ctx.advance(cut, broken)) === "malformed");
  ok("the context stays at its height", ctx.height === first);
  ctx.advance(cut, next);
  ok("the same blocks given again with the fee read fold as resolve() does", key(ctx.stateAt(cut)) === key(resolve(byHeight.filter((e) => e.height <= cut), cut)));

  const named = newReplayContext({ pqHeight: cut });
  const below = byHeight.filter((e) => e.height < cut).map(({ fee: _f, ...e }) => e as ChainEvent);
  named.advance(cut - 1, below);
  const at = byHeight.filter((e) => e.height === cut);
  ok("a context with H: a fee-less event at H is not decided, and the context keeps its height",
    reasonOf(() => named.advance(cut, at.map(({ fee: _f, ...e }) => e as ChainEvent))) === "absent" && named.height === cut - 1);
  named.advance(cut, at);
  ok("a context with H: fee-less events below H and fees from H fold as resolve()", key(named.stateAt(cut)) === key(resolve(byHeight.filter((e) => e.height <= cut), cut)));

  // a repeat at V29 or above inside one block is dropped before its fee is read, in the context as in resolve()
  const late = byHeight.find((e) => e.height >= 88_000)!;
  const dupCtx = newReplayContext();
  const upto = byHeight.filter((e) => e.height <= late.height);
  dupCtx.advance(late.height, [...upto, { ...late, fee: "not a fee" }]);
  ok("a repeated event's fee is not read, in the context and in resolve()",
    key(dupCtx.stateAt(late.height)) === key(resolve([...upto, { ...late, fee: "not a fee" }], late.height)));
}

// ── the option's form, and the error's fields ──
for (const bad of [0, -1, 1.5, "160000", Number.NaN]) ok(`pqHeight ${String(bad)} is refused`, (() => {
  try { resolve([], 1, { pqHeight: bad as unknown as number }); return false; } catch (e) { return !(e instanceof FeeUnknownError) && /pqHeight/.test((e as Error).message); }
})());
{
  const ev = { ...corpus.events[0]!, fee: "-1" } as ChainEvent;
  try { resolve([ev], ev.height); assert.fail("resolve() decided an event whose fee is -1"); }
  catch (e) { ok("FeeUnknownError names the reason, the event and its height", e instanceof FeeUnknownError && e.reason === "malformed" && e.id === idOf(ev) && e.height === ev.height && e.name === "FeeUnknownError"); }
}

console.log(`minimum fee (CONVENTION §42): ${pass} passed (${cases.length} vectors, the corpus with ${withFees.length} fees at ${Object.keys(pins).length} pinned heights)`);
