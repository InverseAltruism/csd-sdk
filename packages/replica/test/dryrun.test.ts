// local() and dryRun() over the recorded node (node-harness.ts). local() must give a verified replica of one's own
// node in memory; dryRun() must answer what cairnx-core's resolve() answers for the same transaction in the block above
// the cursor, change nothing the replica holds, and refuse a transaction the event rule does not take.
import { applyOrder, buildRecord, nameRegFee, resolve, stateHash, TREASURY_ADDR, eventOfTx, CAIRNX_EVENT_RULE, FeeUnknownError, type CairnXState } from "@inversealtruism/cairnx-core";
import { local } from "../src/browser.js";
import { local as serverLocal } from "../src/server.js";
import { open, ReplicaConfigError, type DryRunTx } from "../src/index.js";
import { tryAbove } from "../src/reader.js";
import { done, ok, thrown } from "./check.js";
import { corpus } from "./core-files.js";
import { cap, NODE, node } from "./node-harness.js";
import { timeAt } from "./reader-harness.js";

const TIP = cap.to, now = timeAt(TIP) * 1000 + 60_000, clock = () => now;
const held = corpus.events.filter((e) => e.height <= TIP).sort(applyOrder);
const truth: CairnXState = resolve(held, TIP), HOLDER = Object.keys(truth.balances.CAIRN!)[0]!, OTHER = `0x${"b2".repeat(20)}`;

console.log("local():");
const r = await open({ ...local({ node: NODE, fetch: node({ answers: cap.answers }).f }), clock });
const s = await r.advance();
ok("local({ node }) over one's own node: a memory store, verified at 30,300 with no witness", s.verified && s.cursor?.height === TIP && s.level === 3 && s.vouch.kind === "blocks");
ok("its state at the deep height is resolve()'s", stateHash(((await r.state()) as { value: CairnXState }).value) === stateHash(resolve(held.filter((e) => e.height <= TIP - 12), TIP - 12)));
ok("each entry keeps its address rule: a public address throws in ./browser and in ./server", thrown(() => local({ node: "http://203.0.113.9:8789" })) instanceof ReplicaConfigError &&
  thrown(() => serverLocal({ node: "http://203.0.113.9:8789" })) instanceof ReplicaConfigError && thrown(() => serverLocal({ node: "http://10.0.0.5:8789" })) === null);

console.log("dryRun():");
const app = (record: Parameters<typeof buildRecord>[0]): DryRunTx["app"] => {
  const b = buildRecord(record);
  return { type: "Propose", domain: "cairnx:v1", uri: b.uri, payloadHash: b.payloadHash, expiresEpoch: 10_000n } as DryRunTx["app"];
};
// What resolve() itself gives for the same transaction one block above the replica's cursor.
const direct = (tx: DryRunTx, author: string, fee?: string, pqHeight?: number | null) => {
  const ev = eventOfTx({ pos: 1, txid: `0x${"f".repeat(64)}`, tx }, TIP + 1, author, CAIRNX_EVENT_RULE, fee)!;
  const e = resolve([...held, ev], TIP + 1, pqHeight === undefined ? {} : { pqHeight }).events.find((x) => x.id === `0x${"f".repeat(64)}`)!;
  return { applied: e.ok, code: e.code ?? null, note: e.note ?? null };
};
const have = BigInt(truth.balances.CAIRN![HOLDER]!.available);
const send = (amount: bigint): DryRunTx => ({ app: app({ v: 1, t: "transfer", ticker: "CAIRN", to: OTHER, amount: String(amount) }), outputs: [] });
const okSend = await r.dryRun(send(1n), HOLDER), tooMuch = await r.dryRun(send(have + 1n), HOLDER);
ok("a transfer of 1 CAIRN by a holder: verified, applied, the answer resolve() gives", okSend.verified && okSend.value.applied &&
  JSON.stringify(okSend.value) === JSON.stringify(direct(send(1n), HOLDER)));
ok("its at is the tip it was tried above, at depth 0", okSend.at?.height === TIP && okSend.at.deepHeight === TIP && okSend.at.depth === 0 && okSend.at.tipHeight === TIP);
ok("one above the holder's balance: verified, not applied, resolve()'s code", tooMuch.verified && !tooMuch.value.applied && tooMuch.value.code !== null &&
  JSON.stringify(tooMuch.value) === JSON.stringify(direct(send(have + 1n), HOLDER)));
const name = (paid: boolean): DryRunTx => ({ app: app({ v: 1, t: "name", name: "zzdryrun" }),
  outputs: paid ? [{ scriptPubkey: TREASURY_ADDR, value: nameRegFee("zzdryrun", TIP + 1) }] : [] });
const paid = await r.dryRun(name(true), OTHER), unpaid = await r.dryRun(name(false), OTHER);
ok("a name registration with its fee paid to the treasury applies; without it, it does not (the outputs are read)", paid.verified && paid.value.applied &&
  unpaid.verified && !unpaid.value.applied && JSON.stringify(unpaid.value) === JSON.stringify(direct(name(false), OTHER)));
ok("nothing the replica holds changed", stateHash(((await r.state({ minDepth: 0 })) as { value: CairnXState }).value) === stateHash(truth) && r.status().cursor?.height === TIP);
const foreign = await r.dryRun({ app: { ...send(1n).app, domain: "other:v1" } as DryRunTx["app"], outputs: [] }, HOLDER);
const badAuthor = await r.dryRun(send(1n), "0x12");
ok("another domain's Propose and an author out of form: INPUT_INVALID alone", foreign.why.map((w) => w.code).join() === "INPUT_INVALID" &&
  badAuthor.why.map((w) => w.code).join() === "INPUT_INVALID" && !foreign.verified);

console.log("dryRun() with the tried transaction's fee (CONVENTION section 42):");
const MIN_P = "25000000";
const [atMin, oneShort, noFee] = [await r.dryRun(send(1n), HOLDER, { fee: MIN_P }), await r.dryRun(send(1n), HOLDER, { fee: "24999999" }), await r.dryRun(send(1n), HOLDER)];
ok("with H null a fee at the minimum answers as the call without one, byte for byte", JSON.stringify(atMin) === JSON.stringify(noFee) && atMin.verified && atMin.value.applied);
ok("one base unit under the minimum: verified, not applied, FEE_BELOW_MINIMUM, the answer resolve() gives with that fee",
  oneShort.verified && !oneShort.value.applied && oneShort.value.code === "FEE_BELOW_MINIMUM" &&
  JSON.stringify(oneShort.value) === JSON.stringify(direct(send(1n), HOLDER, "24999999")), JSON.stringify(oneShort.value));
const badFee = await r.dryRun(send(1n), HOLDER, { fee: "025000000" });
ok("a fee that is not a decimal u64: INPUT_INVALID alone", badFee.why.map((w) => w.code).join() === "INPUT_INVALID" && !badFee.verified);
// From H, which the reader takes from csd-codec PQ_HEIGHT: the try as dryRun builds it, against the events held.
const tried = (fee?: string) => eventOfTx({ pos: 1, txid: `0x${"f".repeat(64)}`, tx: send(1n) }, Number.MAX_SAFE_INTEGER - 1, HOLDER, CAIRNX_EVENT_RULE, fee)!;
const undecided = tryAbove(held, tried(), TIP, TIP + 1);
ok("from H a try without a fee is not decided: INPUT_INVALID, nothing shown", JSON.stringify(undecided) === JSON.stringify({ value: null, shown: null, why: ["INPUT_INVALID"] }),
  JSON.stringify(undecided));
ok("from H a try with its fee is decided as resolve() decides it at H: applied at the minimum, void one unit under",
  JSON.stringify(tryAbove(held, tried(MIN_P), TIP, TIP + 1).value) === JSON.stringify(direct(send(1n), HOLDER, MIN_P, TIP + 1)) &&
  tryAbove(held, tried(MIN_P), TIP, TIP + 1).value?.applied === true && tryAbove(held, tried("24999999"), TIP, TIP + 1).value?.code === "FEE_BELOW_MINIMUM");
for (const pqHeight of [null, TIP + 2]) {
  ok(`with H ${pqHeight} a try without a fee answers what the reader answers`, JSON.stringify(tryAbove(held, tried(), TIP, pqHeight).value) === JSON.stringify(noFee.value));
}
// H at or below a held event without a fee: that event's unknown fee is the replica's, thrown, never the caller's INPUT_INVALID.
const heldUnknown = thrown(() => tryAbove(held, tried(MIN_P), TIP, held.at(-1)!.height));
ok("an unknown fee of a held event is thrown (FeeUnknownError naming that event), not answered", heldUnknown instanceof FeeUnknownError &&
  heldUnknown.id !== `0x${"f".repeat(64)}` && heldUnknown.reason === "absent", String(heldUnknown));
const fresh = await open({ ...local({ node: NODE, fetch: node({ answers: cap.answers }).f }), clock }), early = await fresh.dryRun(send(1n), HOLDER);
ok("before any step: NOT_SYNCED, nothing shown", early.why.map((w) => w.code).join() === "NOT_SYNCED" && !early.verified && early.shown === null);

await fresh.close();
await r.close();
done("cairnx-replica dryRun");
