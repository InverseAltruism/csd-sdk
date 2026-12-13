// The source transactions a hosted source keeps across its block reads (block-read.ts keptSources): one store per
// hostedBlocks, bounded by count and bytes, holding only what a read verified under its txid. From H a record's fee
// reads the source of every input; a block with more distinct sources than one rate window serves binds over two
// windows, each source read once, and a kept source gives the fee a fresh read gives.
import { CAIRNX_EVENT_RULE, type EventsSoFar } from "@inversealtruism/cairnx-core";
import { SCRIPTSIG_NEW_TAG, SLH_SIG_BYTES, txid } from "@inversealtruism/csd-codec";
import { rpcTxToTx, type RpcTxJson } from "@inversealtruism/csd-client";
import { bindServed, headerOf, keptSources, memberPick } from "../src/block-read.js";
import { httpSessions } from "../src/http.js";
import { SourceError } from "../src/index.js";
import { done, ok } from "./check.js";
import { ORIGIN, all, callerHeaders, driveHosted, front, kinds } from "./hosted-harness.js";
import { cap, hashesOk, json, validAtH, type Answers, type Block } from "./node-harness.js";

/** A source transaction of its own txid, paying `value` from output `n` of a coin no test reads. */
const sourceOf = (n: number, value = 1_000): { id: string; json: RpcTxJson } => {
  const j = { app: { type: "None" }, inputs: [{ prev_txid: "0x" + "11".repeat(32), script_sig: "0x" + "ab".repeat(40), vout: n }], locktime: 0,
    outputs: [{ script_pubkey: "0x" + "22".repeat(20), value }], version: 1 } as unknown as RpcTxJson;
  const id = txid(rpcTxToTx(j));
  return { id, json: { ...j, txid: id } as RpcTxJson };
};
const asTx = (n: number) => rpcTxToTx(sourceOf(n).json);

console.log("the store's bounds:");
{
  const k = keptSources(3, 1_000_000), ids = [0, 1, 2, 3].map((n) => sourceOf(n).id);
  ids.slice(0, 3).forEach((id, n) => k.add(id, asTx(n)));
  k.get(ids[0]!);
  k.add(ids[3]!, asTx(3));
  ok("past its count the least recently used is dropped", k.size === 3 && k.get(ids[1]!) === undefined && k.get(ids[0]!) !== undefined && k.get(ids[3]!) !== undefined);
  const one = keptSources().bytes, b = keptSources(100, 400);
  for (let n = 0; n < 10; n++) b.add(sourceOf(n).id, asTx(n));
  ok(`past its bytes the oldest are dropped (${b.size} kept, ${b.bytes} of 400 bytes)`, one === 0 && b.size > 0 && b.size < 10 && b.bytes <= 400 && b.get(sourceOf(9).id) !== undefined);
  const small = keptSources(100, 10);
  small.add(sourceOf(0).id, asTx(0));
  ok("a transaction larger than the byte bound is not kept", small.size === 0 && small.bytes === 0);
}

// The block at EV made valid at H, its member 2 spending one more coin for each source of `extra`, with input 0 in the
// new form's shape so its author is the coin's owner; each extra source is served at /tx/<id>.
const EV = 30_228, area = "0x" + SCRIPTSIG_NEW_TAG.toString(16).padStart(2, "0") + "20".repeat(32) + "ab".repeat(SLH_SIG_BYTES);
const withSources = (extra: number) => {
  const srcs = Array.from({ length: extra }, (_, n) => sourceOf(n)), add: Answers = {};
  for (const s of srcs) add[`/tx/${s.id}`] = JSON.stringify({ ok: true, txid: s.id, tx: s.json, err: null });
  const h = validAtH(EV, (b: Block) => {
    const t = b.txs[2] as unknown as RpcTxJson;
    t.inputs[0]!.script_sig = area;
    for (const s of srcs) t.inputs.push({ prev_txid: s.id, vout: 0, script_sig: "0x" } as never);
  });
  return { answers: { ...cap.answers, ...h.answers, ...add }, member: h.ids[2]! };
};
// A front door whose /api/rpc/tx answers 1,500 a window and then 429 with Retry-After 60 until `next()` opens the
// next window; `served` counts the 200 answers by path.
const limited = (answers: Answers) => {
  const served = new Map<string, number>(), w = { n: 0, windows: 1 };
  const fr = front({ answers, tip: EV, fail: (path) => {
    if (!path.startsWith("/api/rpc/tx/")) return null;
    if (w.n >= 1_500) return json('{"ok":false}', 429, { "retry-after": "60" });
    w.n++;
    served.set(path, (served.get(path) ?? 0) + 1);
    return null;
  } });
  return { fr, served, w, next: () => { w.n = 0; w.windows++; } };
};
const empty = (): EventsSoFar => ({ eventIds: new Set<string>(), proposeIds: new Set<string>() });
// The block at EV bound as hostedBlocks binds it (its session over /api/rpc, memberPick), with H at EV.
const bind = async (answers: Answers, f: typeof fetch, kept?: ReturnType<typeof keptSources>) => {
  const s = httpSessions(ORIGIN, { fetch: f }, "/api/rpc")(new AbortController().signal), served = headerOf(JSON.parse(answers[`/block/height/${EV}`]!), EV, null);
  try { return { b: await bindServed(s, served, memberPick(EV, empty(), CAIRNX_EVENT_RULE), EV, kept), e: null }; }
  catch (e) { return { b: null, e }; }
};

console.log("from H, a block whose records spend more distinct coins than one window serves:");
{
  const base = withSources(0), l0 = limited(base.answers);
  await bind(base.answers, l0.fr.f);
  const d0 = l0.served.size, x = withSources(2_049 - d0), l = limited(x.answers), kept = keptSources();
  const first = await bind(x.answers, l.fr.f, kept);
  ok("the first window: SOURCE_RATE_LIMITED with the wait its Retry-After asks, 1,500 sources kept",
    first.e instanceof SourceError && first.e.code === "SOURCE_RATE_LIMITED" && first.e.retryAfterMs === 60_000 && kept.size === 1_500, `${String(first.e)} ${kept.size}`);
  l.next();
  const second = await bind(x.answers, l.fr.f, kept), reads = [...l.served.values()];
  ok(`the second window binds the block, each of the ${l.served.size} distinct sources read once (${reads.reduce((a, b) => a + b, 0)} reads)`,
    second.b !== null && l.w.windows === 2 && l.served.size === 2_049 && reads.every((n) => n === 1), String(second.e));
  const fresh = await bind(x.answers, front({ answers: x.answers, tip: EV }).f);
  ok("the fees and authors bound with kept sources are those a fresh read of every source binds",
    fresh.b !== null && second.b !== null && JSON.stringify([...second.b.fees]) === JSON.stringify([...fresh.b.fees]) &&
    JSON.stringify([...second.b.authors]) === JSON.stringify([...fresh.b.authors]) && second.b.fees.get(x.member) !== undefined);
  const k = keptSources(), forged = await bind(x.answers, front({ answers: { ...x.answers, [`/tx/${sourceOf(7).id}`]: JSON.stringify({ ok: true, tx: sourceOf(7, 2_000).json }) }, tip: EV }).f, k);
  ok("a source served under another txid is refused and not kept: AUTHOR_UNBOUND", forged.e instanceof SourceError && forged.e.code === "AUTHOR_UNBOUND" && k.get(sourceOf(7).id) === undefined);
}

console.log("hostedBlocks keeps the sources it read across blocks and steps:");
{
  // One 429 on the first read of a source of the capture.
  const once = { done: false }, later = Object.keys(cap.answers).filter((p) => p.startsWith("/tx/"));
  const d = driveHosted({ answers: all, fail: (path) => {
    if (once.done || !later.some((p) => path === `/api/rpc${p}`)) return null;
    once.done = true;
    return json('{"ok":false}', 429, { "retry-after": "1" });
  } }, { kind: "caller", headers: callerHeaders({ answers: all, tip: cap.to }).headers });
  let st = await d.run();
  for (let n = 0; n < 5 && st.cursor?.height !== cap.to; n++) st = await d.run();
  const per = new Map<string, number>();
  for (const x of d.fr.log) if (x.path.startsWith("/api/rpc/tx/")) per.set(x.path, (per.get(x.path) ?? 0) + 1);
  const refusedPath = [...per].find(([, n]) => n === 2)?.[0];
  ok("a 429 on a source read ends its step before that block; the steps after it read through to the tip with the pinned hashes",
    once.done && st.cursor?.height === cap.to && st.lastError === null && hashesOk(d.loop), JSON.stringify({ at: st.cursor?.height, err: st.lastError, kinds: kinds(d.steps) }));
  ok(`each source of the capture is answered once (${per.size} sources), the one refused read once more`,
    [...per].every(([p, n]) => n === (p === refusedPath ? 2 : 1)) && [...per.values()].filter((n) => n === 2).length === 1, JSON.stringify([...per.values()]));
}

done("kept sources");
