// One capacity for whole node blocks: csd-client's DEFAULT_MAX_RESPONSE_BYTES, read by its readCappedText. A block
// answer larger than 16 MiB and within that cap passes a direct csd-client read and the open server's relay alike; one
// over the cap is refused by both. Our API's other answers keep their own cap (http.ts MAX_BYTES).
import { CsdClient, DEFAULT_MAX_RESPONSE_BYTES } from "@inversealtruism/csd-client";
import { cappedJson, MAX_BYTES } from "../src/http.js";
import { SourceError } from "../src/index.js";
import { openServer } from "../src/server.js";
import { done, ok } from "./check.js";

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

done("block-cap");
