// pinned with H named, as a release names it (csd-codec PQ_HEIGHT, here a height inside the pin's range): the pin's log
// resolves with the fee each event from H carries, recorded in its fixture (CONVENTION section 42). A log that lacks
// one of those fees, its sha256 recomputed so that only the fee can refuse it, is PIN_MISMATCH with nothing committed,
// and derivePin refuses a fixture without them.
import type { BlocksSource } from "../src/index.js";
import type { BlockFixture } from "../src/testing.js";
import type { ChainEvent } from "@inversealtruism/cairnx-core";
import { done, ok } from "./check.js";
import { nameH } from "./named-h.js";

// The first block of the fixture, after its first, that holds two events: events lie below H and two share a block from H.
const H = 29_873, P = 30_000;
nameH(H);
const { PQ_HEIGHT, payloadHash } = await import("@inversealtruism/csd-codec");
const { canonicalJson } = await import("@inversealtruism/cairnx-core");
const { derivePin } = await import("../src/server.js");
const { memoryStore, pinned, replicaLoop } = await import("../src/index.js");
const { corpusFees, fx } = await import("./core-files.js");
const { NODE } = await import("./node-harness.js");
const { hashAt } = await import("./reader-harness.js");

const fxP: BlockFixture = { ...fx, to: P, toHash: hashAt(P), blocks: fx.blocks.filter((b) => b.height <= P) };
const paid = (b: BlockFixture["blocks"][number]) => b.txs.filter((t) => corpusFees[t.txid] !== undefined).length;
ok("H is named for this process, at the fixture's first block after its first that holds two events",
  PQ_HEIGHT === H && fxP.blocks.find((b, i) => i > 0 && paid(b) >= 2)?.height === H, `PQ_HEIGHT ${String(PQ_HEIGHT)}`);

// Each fee from H distinct (the corpus's plus the transaction's index, so at least the minimum).
let nth = 0;
const fxFees: BlockFixture = { ...fxP, blocks: fxP.blocks.map((b) => (b.height < H ? b : { ...b, txs: b.txs.map((t) =>
  (corpusFees[t.txid] === undefined ? t : { ...t, fee: String(BigInt(corpusFees[t.txid]!) + BigInt(nth++)) })) })) };
const d = await derivePin(fxFees), logged = JSON.parse(new TextDecoder().decode(d.log)) as ChainEvent[];
const fromH = logged.filter((e) => e.height >= H);
ok("derivePin over the fixture with its fees: a log whose events from H all carry one", fromH.length > 1 && fromH.length < logged.length && fromH.every((e) => e.fee !== undefined));
const bare = await derivePin(fxP).then(() => null, (e: unknown) => e);
ok("derivePin over the same fixture without fees refuses: resolve() decides nothing on its events from H", bare instanceof Error && /absent at or above H/.test(bare.message), String(bare));

const tip = { height: P, hash: hashAt(P), time: 0 };
const idle: BlocksSource = { basis: { kind: "blocks", root: { kind: "own-node", node: NODE }, bodies: NODE }, floor: null, tip: async () => tip,
  next: async () => ({ kind: "idle", tip }), block: async () => { throw new Error("no block is read"); } };
const first = async (log: Uint8Array, logSha256: string) => {
  const loop = replicaLoop({ source: pinned({ pin: { ...d.pin, logSha256, log: async () => log }, then: idle }), store: memoryStore() });
  const s = await loop.advance(), rows = loop.rows(0).flatMap((r) => r.events);
  await loop.close();
  return { s, rows };
};
const honest = await first(d.log, d.pin.logSha256);
ok("pinned: the log loads to the pin, its events from H held with their fees", honest.s.lastError === null && honest.s.cursor?.height === P &&
  canonicalJson(honest.rows) === canonicalJson(logged), `${honest.s.lastError?.code} ${honest.s.lastError?.reason}`);
const i = logged.findIndex((e) => e.height >= H), { fee: _dropped, ...without } = logged[i]!;
const short = [...logged.slice(0, i), without as ChainEvent, ...logged.slice(i + 1)], shortLog = new TextEncoder().encode(canonicalJson(short));
const refused = await first(shortLog, payloadHash(short));
ok("pinned: the same log without one fee from H, its sha256 recomputed, is PIN_MISMATCH as a log that does not resolve, nothing committed",
  refused.s.lastError?.code === "PIN_MISMATCH" && /the log does not resolve/.test(refused.s.lastError.reason) && refused.s.cursor === null && refused.rows.length === 0,
  `${refused.s.lastError?.code} ${refused.s.lastError?.reason}`);
done("cairnx-replica pinned with H named");
