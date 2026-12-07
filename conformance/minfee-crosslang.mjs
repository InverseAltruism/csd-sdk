// CONVENTION §42, the convention's minimum fee, across the two implementations:
//   1. every case of packages/cairnx/test/vectors/cases-minfee.json through the shipping JS resolver and the independent
//      Python reference, each equal to the case's `expect` (the canonical state, or the reason no state is given);
//   2. the committed on-chain corpus with each event's fee (replay-corpus-fees.json) at every pinned height: the JS state
//      hash equals the pin, Python equals JS, and the JS result with the fees, applied log included, equals the result
//      without them. Every record the rule voids is listed with its fee; on the corpus the list must be empty.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { FeeUnknownError, canonicalState, resolve, stateHash } from "../packages/cairnx/dist/index.js";

const vec = (f) => JSON.parse(readFileSync(new URL(`../packages/cairnx/test/vectors/${f}`, import.meta.url), "utf8"));
const python = (job) => {
  const py = spawnSync("python3", [new URL("./cairnx_ref.py", import.meta.url).pathname], { input: JSON.stringify(job), encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (py.status !== 0) { console.error("python ref failed:\n", py.stderr); process.exit(1); }
  return JSON.parse(py.stdout);
};
const key = (x) => JSON.stringify(x);
let fail = 0;

// ── 1. the vectors ──
const { cases } = vec("cases-minfee.json");
const js = cases.map((c) => {
  try { return key(JSON.parse(canonicalState(resolve(c.events, c.tipHeight, { pqHeight: c.pqHeight })))); }
  catch (e) { if (e instanceof FeeUnknownError) return key({ error: e.reason }); throw e; }
});
const py = python({ resolveFee: cases.map((c) => ({ events: c.events, tipHeight: c.tipHeight, pqHeight: c.pqHeight })) }).resolveFee
  .map((r) => (typeof r === "string" ? key(JSON.parse(r)) : key(r)));
console.log(`=== §42 minimum fee vectors (${cases.length} cases, JS ⇄ Python ⇄ expect) ===`);
cases.forEach((c, i) => {
  const want = key(c.expect.state ?? { error: c.expect.error });
  if (js[i] === want && py[i] === want) { console.log(`  ✓ ${c.name}`); return; }
  fail++;
  console.error(`  ✗ ${c.name}  js==expect:${js[i] === want}  py==expect:${py[i] === want}`);
});

// ── 2. the corpus with its fees ──
const corpus = vec("replay-corpus.json"), { fees } = vec("replay-corpus-fees.json"), pinned = vec("replay-hashes.json");
const idOf = (e) => (e.kind === "propose" ? e.id : e.txid);
const missing = corpus.events.filter((e) => typeof fees[idOf(e)] !== "string");
if (missing.length || Object.keys(fees).length !== corpus.events.length) {
  console.error(`the fee file must give exactly the corpus's ${corpus.events.length} events (${missing.length} missing, ${Object.keys(fees).length} given)`);
  process.exit(1);
}
const withFees = corpus.events.map((e) => ({ ...e, fee: fees[idOf(e)] }));
const heights = Object.keys(pinned.hashes).map(Number).sort((a, b) => a - b);
const jobs = heights.map((h) => ({ events: withFees.filter((e) => e.height <= h), tipHeight: h }));
const pyStates = python({ resolve: jobs }).resolve;
console.log(`\n=== replay corpus with fees (${withFees.length} events, ${heights.length} pinned heights) ===`);
heights.forEach((h, i) => {
  const st = resolve(jobs[i].events, h), bare = resolve(corpus.events.filter((e) => e.height <= h), h);
  const hashOk = stateHash(st) === `0x${pinned.hashes[String(h)]}`, pyOk = pyStates[i] === canonicalState(st), same = key(st) === key(bare);
  if (hashOk && pyOk && same) { console.log(`  ✓ @${h}`); return; }
  fail++;
  console.error(`  ✗ @${h}  js==pin:${hashOk}  py==js:${pyOk}  log and state equal without fees:${same}`);
});
const tip = resolve(withFees, corpus.tipHeight);
const voided = tip.events.filter((e) => e.code === "FEE_BELOW_MINIMUM").map((e) => `${e.id} ${e.kind} at ${e.height}: fee ${fees[e.id]}`);
console.log(`  records voided by the minimum at tip ${corpus.tipHeight}: ${voided.length}${voided.length ? `\n    ${voided.join("\n    ")}` : ""}`);
if (voided.length) fail++;

console.log(`\nminimum fee cross-impl: ${fail ? `${fail} failed` : "all agree"}`);
process.exit(fail ? 1 : 0);
