// One capacity for whole node blocks: csd-client's DEFAULT_MAX_RESPONSE_BYTES, read by its readCappedText. A block
// answer larger than 16 MiB and within that cap passes a direct csd-client read, the open server's relay and
// hostedBlocks' reads of our front door (one block and a page) alike; one over the cap is refused by each. A page over
// the cap, one a front door cuts by bytes, and one it fails for a reason other than a rate limit make hostedBlocks ask
// smaller pages. Our API's other answers keep their own cap (http.ts MAX_BYTES).
import { CAIRNX_EVENT_RULE } from "@inversealtruism/cairnx-core";
import { headerHash } from "@inversealtruism/csd-codec";
import { CsdClient, DEFAULT_MAX_RESPONSE_BYTES, rpcHeaderToHeader } from "@inversealtruism/csd-client";
import { hostedBlocks } from "../src/browser.js";
import type { HostedBlocksOptions } from "../src/hosted-blocks.js";
import { cappedJson, MAX_BYTES } from "../src/http.js";
import { SourceError, type Step } from "../src/index.js";
import { openServer } from "../src/server.js";
import { done, ok } from "./check.js";
import { ANCHOR, ORIGIN, all, callerHeaders, driveHosted, front, type Hosted } from "./hosted-harness.js";
import { blockAt, cap, ctx, edit, hashesOk, json, type Answers } from "./node-harness.js";

// A 200 answer of `chunks` chunks of 9 MiB, streamed.
const hugeOf = (chunks: number) => new Response(new ReadableStream({ pull(c) { if (chunks-- > 0) c.enqueue(new Uint8Array(9 * 1024 * 1024)); else c.close(); } }), { status: 200 });

const NODE = "http://127.0.0.1:8789", HASH = "0x" + "ab".repeat(32);
/** A node block answer of `bytes` bytes, a header and no transactions, padded in a field no reader takes. */
const blockOf = (bytes: number): string => {
  const head = JSON.stringify({ ok: true, hash: HASH, height: 1, header: { version: 1, prev: HASH, merkle: HASH, time: 1, bits: 1, nonce: 1 }, txs: [], pad: "" });
  return head.slice(0, -2) + "x".repeat(bytes - head.length) + '"}';
};
/** A node whose every answer is `body`, streamed in 1 MiB chunks without a Content-Length, as a chunked answer arrives. */
const nodeServing = (body: string): typeof fetch => async () => {
  const bytes = new TextEncoder().encode(body), step = 1 << 20;
  let at = 0;
  const stream = new ReadableStream<Uint8Array>({ pull(c) { if (at >= bytes.length) { c.close(); return; } c.enqueue(bytes.subarray(at, at + step)); at += step; } });
  return new Response(stream, { status: 200, headers: { "content-type": "application/json" } });
};
const direct = async (body: string) => {
  try { const b = await new CsdClient({ baseUrl: NODE, fetch: nodeServing(body) }).blockByHash(HASH); return b.hash === HASH ? "read" : "wrong"; }
  catch (e) { return (e as Error).message; }
};
const relayed = async (body: string) => {
  const srv = openServer({ node: NODE, reads: async () => null, fetch: nodeServing(body) });
  const a = await srv({ method: "GET", url: `/api/rpc/block/${HASH}`, headers: {}, body: null });
  return { status: a.status, same: a.body === body };
};

const MIB = 1 << 20, big = blockOf(17 * MIB), over = blockOf(DEFAULT_MAX_RESPONSE_BYTES + 1);
ok("the block cap is above our API's cap", DEFAULT_MAX_RESPONSE_BYTES > MAX_BYTES && big.length > MAX_BYTES && big.length < DEFAULT_MAX_RESPONSE_BYTES);
const r1 = await relayed(big);
ok("a block answer of 17 MiB: csd-client reads it", (await direct(big)) === "read");
ok("the same answer through the open server's relay: 200 with the node's bytes", r1.status === 200 && r1.same, JSON.stringify(r1));
const r2 = await relayed(over);
ok("one byte over the block cap: csd-client refuses it", /exceeded/.test(await direct(over)));
ok("and the relay answers 502, never part of it", r2.status === 502 && !r2.same, JSON.stringify(r2));
let refused: unknown = null;
try { await cappedJson(await nodeServing(big)(NODE), "an API answer"); } catch (e) { refused = e; }
ok("our API's other answers keep their 16 MiB cap: SOURCE_MALFORMED", refused instanceof SourceError && refused.code === "SOURCE_MALFORMED" && /over 16777216 bytes/.test(refused.message));

// hostedBlocks over the recorded blocks with those at `at` (default PAD) grown to `bytes` each in a field no reader
// takes (header and hash unchanged), under the caller's verified headers.
const PAD = 30_228, PAGE0 = PAD - (PAD % 64);
const padded = (bytes: number, at = [PAD]) => {
  const out: Answers = { ...all };
  for (const h of at) { const b = JSON.stringify(blockAt(all, h)); out[`/block/height/${h}`] = b.slice(0, -1) + ',"pad":"' + "x".repeat(bytes - b.length - 9) + '"}'; }
  return out;
};
const one = async (bytes: number) => {
  const fr = front({ answers: padded(bytes) }), src = hostedBlocks({ origin: ORIGIN, root: { kind: "caller", headers: callerHeaders({ answers: all, tip: cap.to }).headers }, fetch: fr.f });
  try { const b = await src.block(PAD, { authors: "members", rule: CAIRNX_EVENT_RULE, prev: null, signal: new AbortController().signal }); return b.hash === blockAt(all, PAD).hash ? "read" : "wrong"; }
  catch (e) { return e instanceof SourceError ? e.code : String(e); }
};
ok("hostedBlocks.block(): a block of 17 MiB from our front door is read", (await one(17 * MIB)) === "read");
ok("and one over the block cap is refused, SOURCE_MALFORMED", (await one(DEFAULT_MAX_RESPONSE_BYTES + 1)) === "SOURCE_MALFORMED");
const paged = async (s: Hosted) => {
  const d = driveHosted(s, { kind: "caller", headers: callerHeaders({ answers: all, tip: cap.to }).headers }), st = await d.run();
  const pages = d.fr.log.filter((l) => l.path.startsWith("/api/blocks/")).map((l) => ({ at: l.path.split("/").slice(3).map(Number) as [number, number], served: l.served!, fresh: l.fresh }));
  return { height: st.cursor?.height ?? null, code: st.lastError?.code ?? null, hashes: hashesOk(d.loop), pages, show: JSON.stringify({ height: st.cursor?.height, code: st.lastError?.code }) };
};
const page17 = await paged({ answers: padded(17 * MIB) });
ok("a page of 64 holding one 17 MiB block is read through to the tip, each page the route's aligned 64 or ending at the tip, read once",
  page17.height === cap.to && page17.code === null && page17.pages.every(({ at: [f, n] }) => (f % 64 === 0 && n === 64) || f + n - 1 === cap.to) &&
  new Set(page17.pages.map((x) => x.at.join())).size === page17.pages.length, page17.show);
const twoBig = await paged({ answers: padded(17 * MIB, [PAD, PAD + 1]) }), overAt = twoBig.pages.findIndex((x) => x.at.join() === `${PAGE0},64`);
ok("a page over the block cap whose blocks are each under it: read through to the tip by smaller pages, with the pinned hashes",
  twoBig.height === cap.to && twoBig.code === null && twoBig.hashes, twoBig.show);
ok("the page over the cap is asked once and never past caches; the next request asks its first block alone",
  overAt >= 0 && twoBig.pages.filter((x) => x.at.join() === `${PAGE0},64`).length === 1 && twoBig.pages.every((x) => !x.fresh) &&
  twoBig.pages[overAt + 1]?.at.join() === `${PAGE0},1`, JSON.stringify(twoBig.pages.slice(overAt, overAt + 3).map((x) => x.at)));
const pageOver = await paged({ answers: padded(DEFAULT_MAX_RESPONSE_BYTES + 1) });
ok("a block over the block cap stops the replica just below it, every block before it bound, SOURCE_MALFORMED",
  pageOver.code === "SOURCE_MALFORMED" && pageOver.height === PAD - 1, pageOver.show);

// A front door that pages by bytes: each page holds the blocks from its start that fit in PAGE_BYTES (about 16 of the
// capture's median block, one for its largest), at least one.
const PAGE_BYTES = 16_000, short = await paged({ answers: all, pageBytes: PAGE_BYTES });
const cut = short.pages.filter((x) => x.served < x.at[1]), asked = short.pages.reduce((n, x) => n + x.at[1], 0), read = short.pages.reduce((n, x) => n + x.served, 0);
ok(`short pages (${cut.length} of ${short.pages.length}) are read through to the tip, with the pinned hashes`, cut.length > 10 && short.height === cap.to && short.code === null && short.hashes, short.show);
ok("after a short answer the next request asks no more blocks than it served, from the first block not read",
  short.pages.every((x, i) => { const b = short.pages[i - 1]; return b === undefined || b.served === b.at[1] ||
    (x.at[1] <= b.served && x.at[0] === Math.max(b.at[0] + b.served, CAIRNX_EVENT_RULE.activationHeight)); }));
ok(`the heights asked stay under twice the heights served (${asked} asked, ${read} served)`, asked < 2 * read);

const offsets01 = await paged({ answers: padded(17 * MIB, [PAGE0, PAGE0 + 1]) });
ok("over-cap blocks at offsets 0 and 1 of a page: the page is asked whole once in the instance, and the reader reaches the tip",
  offsets01.height === cap.to && offsets01.code === null && offsets01.pages.filter((x) => x.at.join() === `${PAGE0},64`).length === 1,
  JSON.stringify(offsets01.pages.filter((x) => x.at[0] >= PAGE0 && x.at[0] < PAGE0 + 64).map((x) => x.at.join("/"))));
const moreBlocks = await (async () => {
  const fr = front({ answers: all, fail: (path) => (path === `/api/blocks/${PAD}/1` ? json(`{"ok":true,"blocks":[${all[`/block/height/${PAD}`]},${all[`/block/height/${PAD + 1}`]}]}`) : null) });
  const src = hostedBlocks({ origin: ORIGIN, root: { kind: "caller", headers: callerHeaders({ answers: all, tip: cap.to }).headers }, fetch: fr.f });
  try { await src.block(PAD, { authors: "none", rule: CAIRNX_EVENT_RULE, prev: null, signal: new AbortController().signal }); return "read"; }
  catch (e) { return e instanceof SourceError ? `${e.code} ${e.message}` : String(e); }
})();
ok("an answer of more blocks than asked is SOURCE_MALFORMED", /^SOURCE_MALFORMED .*not 1 to 1 blocks/.test(moreBlocks), moreBlocks);

// A front door that fails a page of more than one block holding PAD (a 502, as a route answers a page it cannot join,
// or a body slower than the request's timeout) and serves every single block.
const holdsPad = (path: string) => {
  const m = /^\/api\/blocks\/([0-9]+)\/([0-9]+)$/.exec(path), from = Number(m?.[1]), n = Number(m?.[2]);
  return m !== null && n > 1 && from <= PAD && PAD < from + n;
};
const asks = (log: { path: string }[]) => log.filter((l) => l.path.startsWith("/api/blocks/")).map((l) => l.path.slice("/api/blocks/".length));
{
  const d = driveHosted({ answers: all, fail: (path) => (holdsPad(path) ? json('{"ok":false,"error":"blocks unavailable"}', 502) : null) },
    { kind: "caller", headers: callerHeaders({ answers: all, tip: cap.to }).headers });
  let st = await d.run();
  for (let i = 0; i < 8 && st.cursor?.height !== cap.to; i++) st = await d.run();
  const got = asks(d.fr.log), at = got.indexOf(`${PAGE0}/64`);
  ok("a page of more than one block answered 502: the next request asks its first block alone, and the reader reaches the tip with the pinned hashes",
    st.cursor?.height === cap.to && st.lastError === null && hashesOk(d.loop) && d.bad.length === 0 && at >= 0 &&
    got.filter((x) => x === `${PAGE0}/64`).length === 1 && got[at + 1] === `${PAGE0}/1`, JSON.stringify({ at: st.cursor?.height, err: st.lastError, asked: got.slice(at, at + 6) }));
}
{
  // The body of a page holding PAD drips 1 KiB every 20 ms and never ends; the request's timeout ends its read, as fetch
  // ends a body read with it.
  const fr = front({ answers: all }), slow: typeof fetch = async (input, init) => {
    if (!holdsPad(new URL(String(input)).pathname)) return fr.f(input, init);
    fr.log.push({ path: new URL(String(input)).pathname, fresh: false, init });
    const signal = init!.signal!;
    return new Response(new ReadableStream({ start(c) {
      const drip = setInterval(() => c.enqueue(new Uint8Array(1024).fill(32)), 20);
      signal.addEventListener("abort", () => { clearInterval(drip); c.error(signal.reason); }, { once: true });
    } }), { status: 200 });
  };
  const src = hostedBlocks({ origin: ORIGIN, root: { kind: "caller", headers: callerHeaders({ answers: all, tip: cap.to }).headers }, fetch: slow, timeoutMs: 200 });
  const ctxAt = (h: number) => ctx({}, { cursor: { height: h, hash: blockAt(all, h).hash } });
  const s1 = await src.next(ctxAt(PAD - 1)), s2 = await src.next(ctxAt(PAD - 1)), got = asks(fr.log);
  ok("a page whose body is slower than the timeout: that step fails, and the next one asks one block and binds from it",
    s1.kind === "cannot" && s1.code === "SOURCE_UNAVAILABLE" && /timeout/i.test(s1.reason) && s2.kind === "blocks" && s2.blocks[0]?.height === PAD &&
    got[0] === `${PAGE0}/64` && got[1] === `${PAD}/1`, JSON.stringify({ s1, s2: s2.kind, got }));
}
for (const [what, answer] of [["429 with a Retry-After", () => json('{"ok":false}', 429, { "retry-after": "60" })],
  ["503 with a Retry-After", () => json('{"ok":false}', 503, { "retry-after": "60" })]] as const) {
  // A rate limit on the first page: the step asks the wait, and the next asks the same whole page.
  const once = { done: false }, fr = front({ answers: all, fail: (path) => (path === "/api/blocks/29824/64" && !once.done ? (once.done = true, answer()) : null) });
  const src = hostedBlocks({ origin: ORIGIN, root: { kind: "caller", headers: callerHeaders({ answers: all, tip: cap.to }).headers }, fetch: fr.f });
  const s1 = await src.next(ctx({})), s2 = await src.next(ctx({}));
  ok(`a ${what} on a page: the step asks its wait, and the next step asks the whole page again`,
    s1.kind === "cannot" && s1.retryAfterMs === 60_000 && s2.kind === "blocks" && s2.cursor.height === 29_887 && asks(fr.log).join() === "29824/64,29824/64", JSON.stringify([s1, asks(fr.log)]));
}
{
  // A 429 is a rate limit with or without a Retry-After: the next step asks the whole page again.
  const once = { done: false }, fr = front({ answers: all, fail: (path) => (path === "/api/blocks/29824/64" && !once.done ? (once.done = true, json('{"ok":false}', 429)) : null) });
  const src = hostedBlocks({ origin: ORIGIN, root: { kind: "caller", headers: callerHeaders({ answers: all, tip: cap.to }).headers }, fetch: fr.f });
  const s1 = await src.next(ctx({})), s2 = await src.next(ctx({}));
  ok("a 429 without a Retry-After on a page: the step is a rate limit, and the next step asks the whole page again",
    s1.kind === "cannot" && s1.code === "SOURCE_RATE_LIMITED" && s1.retryAfterMs === null && s2.kind === "blocks" && s2.cursor.height === 29_887 && asks(fr.log).join() === "29824/64,29824/64", JSON.stringify([s1, asks(fr.log)]));
}
{
  // The honest door, the loop over it: every page is asked once, each the route's aligned 64 or ending at the tip.
  const d = driveHosted({ answers: all }, { kind: "caller", headers: callerHeaders({ answers: all, tip: cap.to }).headers }), st = await d.run(), got = asks(d.fr.log);
  ok("a door that answers every page is asked whole pages, each once", st.cursor?.height === cap.to && hashesOk(d.loop) && new Set(got).size === got.length &&
    got.every((x) => { const [f, n] = x.split("/").map(Number) as [number, number]; return (f % 64 === 0 && n === 64) || f + n - 1 === cap.to; }), got.join(" "));
}
{
  // A step that has bound a page ends at its deadline: with maxBlocks 128 a step from 29,859 spans two pages (to 29,887,
  // then 29,888 to 29,951); with the deadline passed it returns the first only, and its first pass runs.
  const src = () => hostedBlocks({ origin: ORIGIN, root: { kind: "caller", headers: callerHeaders({ answers: all, tip: cap.to }).headers }, fetch: front({ answers: all }).f });
  const late = await src().next(ctx({ maxBlocks: 128, deadlineAt: 0 })), intime = await src().next(ctx({ maxBlocks: 128 }));
  ok("a step past its deadline returns the page it bound and reads no further", late.kind === "blocks" && late.cursor.height === 29_887, JSON.stringify(late.kind === "blocks" ? late.cursor.height : late));
  ok("the same step within its deadline reads both pages", intime.kind === "blocks" && intime.cursor.height === 29_951, JSON.stringify(intime.kind === "blocks" ? intime.cursor.height : intime));
}

// One next() of a new hostedBlocks with a budget of 5 requests; the front door aborts the step past 40 requests, so a
// step that does not keep its budget fails here rather than running on.
async function oneStep(s: Hosted, root: HostedBlocksOptions["root"]) {
  const ac = new AbortController(), counted = { n: 0 };
  const fr = front({ ...s, fail: (path, fresh) => { if (++counted.n > 40) ac.abort(); return s.fail?.(path, fresh) ?? null; } });
  const src = hostedBlocks({ origin: ORIGIN, root, fetch: fr.f });
  let step: Step | null = null;
  try { step = await src.next(ctx({ maxRequests: 5 }, { signal: ac.signal })); } catch { /* the abort past 40 requests: step stays null */ }
  const show = JSON.stringify({ requests: counted.n, step: step?.kind === "cannot" ? `${step.code} ${step.reason}` : step?.kind ?? "aborted", asked: fr.log.map((l) => l.path + (l.fresh ? "?fresh" : "")).slice(0, 12) });
  return { step, requests: counted.n, show };
}
// An honest origin with 17 MiB blocks at 29,860 and 29,861 behind an edge that holds 29,860 on another nonce.
const stale = edit(all, 29_860, (b) => { b.header.nonce += 1; b.hash = headerHash(rpcHeaderToHeader(b.header as never)); });
const edged = await oneStep({ answers: padded(17 * MIB, [29_860, 29_861]), edge: stale }, { kind: "caller", headers: callerHeaders({ answers: all, tip: cap.to }).headers });
ok("a stale edge over an origin whose page is over the cap: one next() binds 29,860 from the origin within its 5 requests",
  edged.requests <= 5 && edged.step?.kind === "blocks" && edged.step.cursor.height === 29_860, edged.show);
// The anchor root: 29,860 does not link to the anchor, so the root reads the server's headers, and they come over 16 MiB.
const unlinked = { answers: { ...all, ...edit(all, 29_860, (b) => { b.header.prev = `0x${"00".repeat(32)}`; b.hash = headerHash(rpcHeaderToHeader(b.header as never)); }) },
  fail: (() => { let headers = 0; return (path: string) => (path.startsWith("/api/headers/") && ++headers > 1 ? hugeOf(2) : null); })() };
const anchored = await oneStep(unlinked, { kind: "anchor", anchor: ANCHOR, window: 8 });
// The step's one pass costs 6 requests here (tip, seed, the page and its read past caches, the headers and theirs);
// no pass follows it.
ok("the anchor root's headers over their cap: one next() ends after its one pass, SOURCE_MALFORMED naming /api/headers",
  anchored.requests === 6 && anchored.step?.kind === "cannot" && anchored.step.code === "SOURCE_MALFORMED" && /\/api\/headers\/.*over 16777216 bytes/.test(anchored.step.reason), anchored.show);

{
  // A budget of 2 requests: the tip and a page over the cap. The fallback to one block is a second pass, which the
  // budget does not allow; the next step of the same source starts from that one block.
  const fr = front({ answers: padded(17 * MIB, [29_860, 29_861]) }), src = hostedBlocks({ origin: ORIGIN, root: { kind: "caller", headers: callerHeaders({ answers: all, tip: cap.to }).headers }, fetch: fr.f });
  const [s1, s2] = [await src.next(ctx({ maxRequests: 2 })), await src.next(ctx({ maxRequests: 2 }))];
  ok("a pass that binds nothing keeps the budget: SOURCE_UNAVAILABLE after the page over the cap, then the next step binds 29,860 alone",
    s1.kind === "cannot" && s1.code === "SOURCE_UNAVAILABLE" && /within the step's budget/.test(s1.reason) && s2.kind === "blocks" && s2.cursor.height === 29_860 &&
    fr.log.filter((l) => l.path.startsWith("/api/blocks/")).map((l) => l.path).join() === "/api/blocks/29824/64,/api/blocks/29860/1", JSON.stringify([s1, s2.kind]));
  ok("a step its request budget ended is not marked as ended by its deadline", s1.kind === "cannot" && s1.deadline !== true, JSON.stringify(s1));
}
{
  // The same page over the cap with the step's deadline passed from the start (its first pass runs, as for any step): the
  // step ends as SOURCE_UNAVAILABLE marked as ended by its deadline, which the loop takes as a stop without a backoff;
  // the next step binds 29,860 alone.
  const fr = front({ answers: padded(17 * MIB, [29_860, 29_861]) }), src = hostedBlocks({ origin: ORIGIN, root: { kind: "caller", headers: callerHeaders({ answers: all, tip: cap.to }).headers }, fetch: fr.f });
  const s1 = await src.next(ctx({ deadlineAt: 0 })), s2 = await src.next(ctx({ maxRequests: 2 }));
  ok("a pass that binds nothing past the step's deadline: SOURCE_UNAVAILABLE marked as ended by its deadline, then the next step binds 29,860 alone",
    s1.kind === "cannot" && s1.code === "SOURCE_UNAVAILABLE" && s1.deadline === true && s2.kind === "blocks" && s2.cursor.height === 29_860 &&
    fr.log.filter((l) => l.path.startsWith("/api/blocks/")).map((l) => l.path).join() === "/api/blocks/29824/64,/api/blocks/29860/1", JSON.stringify([s1, s2.kind]));
}

done("block-cap");
