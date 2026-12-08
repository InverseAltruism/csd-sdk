// The fee of a block read (block-read.ts, CONVENTION section 42): from H the value of the coin every input of each
// member spends, read from its source transaction once that hashes to the input's prevTxid, less the outputs
// (cairnx-core feeFromSources), carried into the member's event by eventsOf. Below H, and while H is null, no fee is read and
// the events are those of before. A source the node does not serve, or serves forged, leaves the block unread.
import { CAIRNX_EVENT_RULE, FeeUnknownError, feeFromSources, resolve, type ChainEvent, type EventsSoFar } from "@inversealtruism/cairnx-core";
import { SCRIPTSIG_NEW_TAG, SLH_SIG_BYTES, txid, type Tx } from "@inversealtruism/csd-codec";
import { rpcTxToTx, type RpcTxJson } from "@inversealtruism/csd-client";
import { eventsOf, memberPick, readBound } from "../src/block-read.js";
import { httpSessions } from "../src/http.js";
import { SourceError } from "../src/index.js";
import { done, ok } from "./check.js";
import { corpusFees } from "./core-files.js";
import { NODE, blockAt, cap, node, validAtH, type Answers, type Block } from "./node-harness.js";

const idOf = (e: ChainEvent) => (e.kind === "propose" ? e.id : e.txid);

console.log("feeFromSources over the recorded capture equals the corpus's recorded fees:");
{
  const known = new Map<string, Tx>();
  const blocks = Object.entries(cap.answers).filter(([p]) => p.startsWith("/block/height/")).map(([, t]) => JSON.parse(t) as { height: number; txs: RpcTxJson[] });
  for (const [p, t] of Object.entries(cap.answers)) if (p.startsWith("/tx/")) { const tx = rpcTxToTx((JSON.parse(t) as { tx: RpcTxJson }).tx); known.set(txid(tx), tx); }
  for (const b of blocks) for (const j of b.txs) { const tx = rpcTxToTx(j); known.set(txid(tx), tx); }
  let compared = 0, equal = 0, unsourced = 0;
  for (const b of blocks) for (const j of b.txs.slice(1)) {
    const tx = rpcTxToTx(j), id = txid(tx), want = corpusFees[id];
    if (want === undefined) continue;
    const sources = tx.inputs.map((i) => known.get(i.prevTxid.toLowerCase()));
    if (sources.some((v) => v === undefined)) { unsourced++; continue; }
    compared++;
    if (feeFromSources(tx, sources as Tx[]) === want) equal++;
  }
  ok(`every event of the capture whose sources it holds: ${compared} compared, ${equal} equal, ${unsourced} without a source`, compared === equal && compared >= 40);
}

const EV = 30_228;
const empty = (): EventsSoFar => ({ eventIds: new Set<string>(), proposeIds: new Set<string>() });
const session = (a: Answers) => { const n = node({ answers: { ...cap.answers, ...a } }); return { n, s: httpSessions(NODE, { fetch: n.f })(new AbortController().signal) }; };
/** The block at EV read as nodeBlocks reads it (memberPick, readBound, eventsOf), with H `pqHeight`. */
async function read(a: Answers, pqHeight: number | null) {
  const { n, s } = session(a), sofar = empty();
  try {
    const b = await readBound(s, EV, memberPick(EV, sofar, CAIRNX_EVENT_RULE), null, pqHeight);
    return { b, events: eventsOf(b, sofar, CAIRNX_EVENT_RULE), code: null, reads: n.reads(/^\/tx\//) };
  } catch (e) {
    return { b: null, events: [] as ChainEvent[], code: e instanceof SourceError ? e.code : String(e), reads: n.reads(/^\/tx\//) };
  }
}
const area = "0x" + SCRIPTSIG_NEW_TAG.toString(16).padStart(2, "0") + "20".repeat(32) + "ab".repeat(SLH_SIG_BYTES);
// member 2 of the block, its input 0 in the new form's shape, so its author is the coin's owner from H whatever else
// changes in the transaction
const member2 = (f: (t: RpcTxJson) => void) => (b: Block) => { const t = b.txs[2] as unknown as RpcTxJson; t.inputs[0]!.script_sig = area; f(t); };
const voided = (events: ChainEvent[], id: string) =>
  resolve(events, EV + 1, { pqHeight: EV }).events.some((e) => e.id === id && e.code === "FEE_BELOW_MINIMUM");

console.log("from H:");
{
  const h = validAtH(EV), r = await read(h.answers, EV);
  const members = r.events.map(idOf);
  ok("each member of the block made valid at H carries the fee the corpus recorded for it",
    r.code === null && members.length === 7 && r.events.every((e) => e.fee !== undefined && e.fee === corpusFees[idOf(e)]), JSON.stringify(r.events.map((e) => e.fee)));
  ok("BoundBlock.fees holds the same fees by txid", members.every((id) => r.b?.fees.get(id) === corpusFees[id]));
  ok("resolve() at H voids none of them", !r.events.some((e) => voided(r.events, idOf(e))));
}
{
  const coin = rpcTxToTx((JSON.parse(cap.answers["/tx/0x36d5dc08f99ee05e37d709352e4a4511563f9c15e04f7f0edaaf399dc5b867f9"]!) as { tx: RpcTxJson }).tx);
  const second = { prev_txid: "0x36d5dc08f99ee05e37d709352e4a4511563f9c15e04f7f0edaaf399dc5b867f9", vout: 0, script_sig: "0x" };
  const two = validAtH(EV, member2((t) => { t.inputs.push(second); })), id = two.ids[2]!;
  const r = await read(two.answers, EV);
  const want = String(BigInt(corpusFees[blockAt(cap.answers, EV).txs[2]!.txid as string]!) + BigInt(coin.outputs[0]!.value));
  ok("a member that spends two coins carries the fee of both", r.code === null && r.b?.fees.get(id) === want, `${r.code} ${r.b?.fees.get(id)} ${want}`);
  const gone = await read({ ...two.answers, [`/tx/${second.prev_txid}`]: "{}" }, EV);
  ok("the node does not serve the second coin's source: the block is not read, no event is given", gone.code !== null && gone.code === "SOURCE_UNAVAILABLE" && gone.events.length === 0, String(gone.code));
  const forged = await read({ ...two.answers, [`/tx/${second.prev_txid}`]: cap.answers["/tx/0x3e1a1d3213061f10e34718b2d9347c4927a922742ba1ac6daca3225a8fc4f340"]! }, EV);
  ok("the node serves another transaction for it: AUTHOR_UNBOUND, the code of a source read apart from the block", forged.code === "AUTHOR_UNBOUND", String(forged.code));
  const twice = validAtH(EV, member2((t) => { t.inputs.push({ ...t.inputs[0]! }); }));
  ok("a member whose two inputs spend one outpoint: SOURCE_MALFORMED, its coin summed once at most", (await read(twice.answers, EV)).code === "SOURCE_MALFORMED");
  const out = validAtH(EV, member2((t) => { t.inputs.push({ ...second, vout: 7 }); }));
  ok("a member that spends an output its source does not hold: SOURCE_MALFORMED", (await read(out.answers, EV)).code === "SOURCE_MALFORMED");
}
{
  const short = validAtH(EV, member2((t) => { t.outputs[0]!.value = Number(t.outputs[0]!.value) + 1; })), id = short.ids[2]!;
  const r = await read(short.answers, EV);
  ok("a member that paid one base unit under the minimum carries that fee, and resolve() voids it",
    r.events.find((e) => idOf(e) === id)?.fee === "24999999" && voided(r.events, id));
}

console.log("below H, and with H unnamed:");
{
  for (const pqHeight of [null, EV + 1]) {
    const r = await read({}, pqHeight);
    ok(`H ${pqHeight}: no fee is read or carried, and only input 0's source is read`,
      r.code === null && r.events.length === 7 && r.events.every((e) => !("fee" in e)) && r.b?.fees.size === 0 && r.reads === 1, `${r.code} ${r.reads}`);
    ok(`H ${pqHeight}: the events resolve as before`, resolve(r.events, EV + 1, { pqHeight }).events.length === 7);
  }
  const atHNoFee = (await read({}, null)).events.map((e) => ({ ...e, height: EV }));
  let thrown: unknown = null;
  try { resolve(atHNoFee, EV + 1, { pqHeight: EV }); } catch (e) { thrown = e; }
  ok("events without a fee from H are not decided (FeeUnknownError absent)", thrown instanceof FeeUnknownError && thrown.reason === "absent");
}

done("block-fee");
