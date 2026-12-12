// dryRun() with H named, as a release names it (csd-codec PQ_HEIGHT, here the block above the recorded node's tip, so
// every block the reader holds lies below H): a try without a fee is INPUT_INVALID with nothing shown, one paying the
// convention's minimum applies, one a unit under is void (CONVENTION section 42).
import type { CairnXState } from "@inversealtruism/cairnx-core";
import type { DryRunTx } from "../src/index.js";
import { done, ok } from "./check.js";
import { nameH } from "./named-h.js";

const H = 30_301;
nameH(H);
const { PQ_HEIGHT } = await import("@inversealtruism/csd-codec");
const { applyOrder, buildRecord, resolve } = await import("@inversealtruism/cairnx-core");
const { local } = await import("../src/browser.js");
const { open } = await import("../src/index.js");
const { corpus } = await import("./core-files.js");
const { cap, NODE, node } = await import("./node-harness.js");
const { timeAt } = await import("./reader-harness.js");

const TIP = cap.to, now = timeAt(TIP) * 1000 + 60_000;
ok("H is named for this process, the block above the recorded tip", PQ_HEIGHT === H && TIP + 1 === H, `PQ_HEIGHT ${String(PQ_HEIGHT)}, tip ${TIP}`);
const held = corpus.events.filter((e) => e.height <= TIP).sort(applyOrder);
const truth: CairnXState = resolve(held, TIP), HOLDER = Object.keys(truth.balances.CAIRN!)[0]!, OTHER = `0x${"b2".repeat(20)}`;
const b = buildRecord({ v: 1, t: "transfer", ticker: "CAIRN", to: OTHER, amount: "1" });
const send: DryRunTx = { app: { type: "Propose", domain: "cairnx:v1", uri: b.uri, payloadHash: b.payloadHash, expiresEpoch: 10_000n } as DryRunTx["app"], outputs: [] };

const r = await open({ ...local({ node: NODE, fetch: node({ answers: cap.answers }).f }), clock: () => now });
const s = await r.advance();
ok("the reader is verified at the recorded tip, below H", s.verified && s.cursor?.height === TIP, s.why.map((w) => w.code).join());
const [noFee, atMin, short] = [await r.dryRun(send, HOLDER), await r.dryRun(send, HOLDER, { fee: "25000000" }), await r.dryRun(send, HOLDER, { fee: "24999999" })];
ok("from H a try without a fee: INPUT_INVALID alone, nothing shown, not verified",
  noFee.why.map((w) => w.code).join() === "INPUT_INVALID" && !noFee.verified && noFee.shown === null, JSON.stringify(noFee));
ok("from H a try paying the minimum: verified, applied", atMin.verified && atMin.value.applied && atMin.value.code === "TOKEN_TRANSFERRED", JSON.stringify(atMin.verified ? atMin.value : atMin.why));
ok("from H a try a unit under the minimum: verified, not applied, FEE_BELOW_MINIMUM",
  short.verified && !short.value.applied && short.value.code === "FEE_BELOW_MINIMUM", JSON.stringify(short.verified ? short.value : short.why));
await r.close();
done("cairnx-replica dryRun with H named");
