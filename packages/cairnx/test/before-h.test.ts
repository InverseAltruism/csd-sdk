// conformance/before-h.mjs, the one reading of cairnx-core before H that the tests, the generators and the seal share:
// a pinned case whose events carry no fee and sit above H resolves to its frozen state through resolve(), replay() and
// a held context; a caller that names H keeps it; a module without one of the three gets none, so a check such as
// the seal's `typeof NEW.newReplayContext === "function"` still reads the build.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeH } from "../../../conformance/before-h.mjs";
import * as core from "../src/index.js";
import { R, replay, resolve } from "./before-h.js";

let pass = 0;
const ok = (name: string, cond: boolean) => { assert.ok(cond, name); pass++; };
const feeUnknown = (f: () => unknown): boolean => { try { f(); return false; } catch (e) { return e instanceof core.FeeUnknownError; } };

type Case = { name: string; events: core.ChainEvent[]; tipHeight: number; expectedState: unknown };
const { cases } = JSON.parse(readFileSync(new URL("./vectors/cases.json", import.meta.url), "utf8")) as { cases: Case[] };
const c = cases.find((x) => x.name === "nameop-lapsed-premium-reclaim");
assert.ok(c, "cases.json holds nameop-lapsed-premium-reclaim");
const H = Math.min(...c.events.map((e) => e.height));
ok("the case has events without a fee", c.events.some((e) => !("fee" in e)));
const frozen = JSON.stringify(c.expectedState);

ok("resolve() gives the frozen state", core.canonicalState(resolve(c.events, c.tipHeight)) === frozen);
ok("R.resolve() gives the frozen state", core.canonicalState(R.resolve(c.events, c.tipHeight)) === frozen);
ok("replay() gives the frozen state", core.canonicalState(replay(c.events, c.tipHeight)) === frozen);
{
  const ctx = R.newReplayContext();
  ctx.advance(c.tipHeight, c.events);
  ok("a held context gives the frozen state", core.canonicalState(ctx.stateAt(c.tipHeight)) === frozen);
}

ok("an H passed as undefined reads as before H", core.canonicalState(resolve(c.events, c.tipHeight, { pqHeight: undefined })) === frozen);
ok("resolve() keeps the caller's H", feeUnknown(() => resolve(c.events, c.tipHeight, { pqHeight: H })));
ok("replay() keeps the caller's H", feeUnknown(() => replay(c.events, c.tipHeight, { pqHeight: H })));
ok("a held context keeps the caller's H", feeUnknown(() => R.newReplayContext({ pqHeight: H }).advance(c.tipHeight, c.events)));

{
  const resolveOnly = { resolve: core.resolve, canonicalState: core.canonicalState };
  const b = beforeH(resolveOnly);
  ok("a module without replay() or newReplayContext() gets neither", Object.keys(b).sort().join() === "canonicalState,resolve");
  ok("every other member is the module's own", b.canonicalState === core.canonicalState && R.EPOCH_LEN === core.EPOCH_LEN);
}

console.log(`before-h: ${pass} passed`);
