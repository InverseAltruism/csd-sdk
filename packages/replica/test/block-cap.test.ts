// One capacity for whole node blocks: csd-client's DEFAULT_MAX_RESPONSE_BYTES, read by its readCappedText. A block
// answer larger than 16 MiB and within that cap passes a direct csd-client read, the open server's relay and
// hostedBlocks' reads of our front door (one block and a page) alike; one over the cap is refused by each. A page over
// the cap, or one a front door cuts by bytes, makes hostedBlocks ask smaller pages. Our API's other answers keep their
// own cap (http.ts MAX_BYTES).
import { CAIRNX_EVENT_RULE } from "@inversealtruism/cairnx-core";
import { CsdClient, DEFAULT_MAX_RESPONSE_BYTES } from "@inversealtruism/csd-client";
import { hostedBlocks } from "../src/browser.js";
import { cappedJson, MAX_BYTES } from "../src/http.js";
import { SourceError } from "../src/index.js";
import { openServer } from "../src/server.js";
import { done, ok } from "./check.js";
import { ORIGIN, all, callerHeaders, driveHosted, front, type Hosted } from "./hosted-harness.js";
import { blockAt, cap, hashesOk, type Answers } from "./node-harness.js";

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

done("block-cap");
