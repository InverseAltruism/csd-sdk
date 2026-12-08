// @inversealtruism/csd-client OFFLINE hostile-boundary tests (Plan 56 A.3 finding 4; Plan 57 B1).
// client.test.ts proves codec round-trips against a real node; THIS file proves the defensive
// seams with a scripted fetch, no network: retry classification (network/5xx only, never 4xx,
// never submit), the readCapped byte ceiling (content-length up-front, mid-stream abort, and the
// UTF-16-vs-bytes fallback subtlety), waitForTx's reorg/stale-sighting discipline, and
// verifyInputValues fail-closed behavior on forged/unreachable sources.
import { CsdClient, ERROR_BODY_MAX_BYTES, readCappedText, verifyInputValues, type RpcHealth } from "../src/index.js";

let pass = 0, fail = 0;
const ok = (n: string, c: boolean) => { c ? pass++ : fail++; console.log(`  ${c ? "✅" : "❌"} ${n}`); };
const json = (obj: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(obj), { status: 200, ...init });

// scripted fetch: call N gets handler N (last handler repeats); records call count
type Handler = () => Response | Promise<Response>;
const scripted = (...handlers: Handler[]) => {
  const f = Object.assign(
    async (_url: unknown, _init?: unknown): Promise<Response> => {
      f.calls++;
      return handlers[Math.min(f.calls - 1, handlers.length - 1)]!();
    },
    { calls: 0 },
  );
  return f;
};
const mk = (f: ReturnType<typeof scripted>, opts: Partial<ConstructorParameters<typeof CsdClient>[0]> = {}) =>
  new CsdClient({ baseUrl: "http://scripted", fetch: f as unknown as typeof fetch, ...opts });

console.log("retry classification (network/5xx only):");
{
  const f = scripted(() => { throw new Error("ECONNREFUSED"); }, () => json({ tip: "0x" + "0".repeat(64), height: 1, chainwork: "1" }));
  const t = await mk(f, { retries: 1 }).tip();
  ok("network failure is retried and then succeeds", t.height === 1 && f.calls === 2);
}
{
  const f = scripted(() => new Response("boom", { status: 500 }), () => new Response("boom", { status: 503 }), () => json({ tip: "0x" + "0".repeat(64), height: 2, chainwork: "1" }));
  const t = await mk(f, { retries: 2 }).tip();
  ok("5xx is retried within budget and then succeeds", t.height === 2 && f.calls === 3);
}
{
  const f = scripted(() => new Response("boom", { status: 500 }));
  const err = await mk(f).tip().then(() => null, (e: Error) => e);
  ok("default retries=0: a 5xx throws immediately", err !== null && f.calls === 1);
}
{
  const f = scripted(() => new Response("nope", { status: 404 }));
  const err = await mk(f, { retries: 3 }).tip().then(() => null, (e: Error) => e);
  ok("4xx is an answer, not an outage: no retry even with budget", err !== null && /404/.test(String(err)) && f.calls === 1);
}
{
  const f = scripted(() => { throw new Error("ECONNRESET"); });
  const err = await mk(f, { retries: 3 }).submit({}).then(() => null, (e: Error) => e);
  ok("submit NEVER retries (double-broadcast guard): 1 call despite retries=3", err !== null && f.calls === 1);
}
{
  const f = scripted(() => json({ ok: false, txid: "0x" + "d".repeat(64), err: "fee too low" }));
  const err = await mk(f, { retries: 3 }).submitOrThrow({}).then(() => null, (e: Error) => e);
  ok("submitOrThrow surfaces node rejection (txid-populated footgun)", err !== null && /fee too low/.test(String(err)) && f.calls === 1);
}
{
  // The node's refusal codes (src/api/mod.rs TxSubmitResp.code, refusal_code), passed through as sent.
  const id = "0x" + "d".repeat(64);
  const answers = ["node_price", "min_fee", "min_output", "duplicate", "conflict"].map((code) => ({ ok: false, txid: id, mempool_len: 3, err: "refused", code }));
  const got: (string | undefined)[] = [];
  for (const a of answers) got.push((await mk(scripted(() => json(a))).submit({})).code);
  ok("submit passes each of the node's five refusal codes through as sent", JSON.stringify(got) === JSON.stringify(answers.map((a) => a.code)));
  const taken = await mk(scripted(() => json({ ok: true, txid: id, mempool_len: 4, err: null }))).submit({});
  ok("paired: a taken transaction has no code", taken.ok === true && taken.code === undefined && !("code" in taken));
}
{
  const f = scripted(() => json({ ok: false, err: "not found" }));
  const err = await mk(f, { retries: 3 }).blockByHeight(99).then(() => null, (e: Error) => e);
  ok("app-level ok:false at HTTP 200 is not retried (getOk throws once)", err !== null && /not found/.test(String(err)) && f.calls === 1);
}

console.log("a non-2xx answer: the thrown error carries the status and the capped body text:");
{
  type HttpErr = Error & { status?: number; body?: string };
  const errOf = (p: Promise<unknown>) => p.then(() => null, (e: HttpErr) => e);
  const refusal = JSON.stringify({ ok: false, err: "already present in mempool" });
  const f = scripted(() => new Response(refusal, { status: 400 }));
  const e400 = await errOf(mk(f, { retries: 3 }).submit({}));
  ok("a 400 with a body: status 400, body the text as sent, the message as before, no retry",
    e400?.status === 400 && e400.body === refusal && e400.message === "POST /tx/submit → HTTP 400" && f.calls === 1);
  const page = "<html><body>" + "502 Bad Gateway ".repeat(1000) + "</body></html>";
  const e502 = await errOf(mk(scripted(() => new Response(page, { status: 502 }))).tip());
  ok(`a 502 with an HTML page of ${page.length} bytes: status 502, body its first ERROR_BODY_MAX_BYTES (${ERROR_BODY_MAX_BYTES}) bytes`,
    e502?.status === 502 && e502.body === page.slice(0, ERROR_BODY_MAX_BYTES) && e502.message === "GET /tip → HTTP 502");
  const e5xxRetried = await errOf(mk(scripted(() => new Response("boom", { status: 500 }), () => new Response("down", { status: 503 })), { retries: 1 }).tip());
  ok("a 5xx retried within budget: the error carries the last answer's status and body", e5xxRetried?.status === 503 && e5xxRetried.body === "down");
  const notUtf8 = new Uint8Array([0x7b, 0xff, 0xfe, 0x41, 0xc3]);
  const eBytes = await errOf(mk(scripted(() => new Response(notUtf8, { status: 400 }))).tip());
  ok("a body that is not UTF-8: decoded with U+FFFD for each invalid byte, never parsed", eBytes?.status === 400 && eBytes.body === "{\uFFFD\uFFFDA\uFFFD");
  const broken = new ReadableStream<Uint8Array>({ start(c) { c.error(new Error("connection reset")); } });
  const eBroken = await errOf(mk(scripted(() => new Response(broken, { status: 502 }))).tip());
  ok("a body that cannot be read: status 502, no body, the same error", eBroken?.status === 502 && !("body" in eBroken) && eBroken.message === "GET /tip → HTTP 502");
  let pulls = 0, cancelled = false;
  const long = new ReadableStream<Uint8Array>({   // 1 MiB in 1 KiB chunks, one per pull
    pull(c) { if (++pulls > 1024) c.close(); else c.enqueue(new Uint8Array(1024).fill(0x61)); },
    cancel() { cancelled = true; },
  });
  const eLong = await errOf(mk(scripted(() => new Response(long, { status: 502 }))).tip());
  ok("a 1 MiB error body: read only to the cap, then the stream is cancelled",
    eLong?.body === "a".repeat(ERROR_BODY_MAX_BYTES) && cancelled && pulls <= ERROR_BODY_MAX_BYTES / 1024 + 2);
  const noStream = { ok: false, status: 429, headers: new Headers(), body: null, text: async () => "slow down" } as unknown as Response;
  const eNoStream = await errOf(mk(scripted(() => noStream)).tip());
  ok("a runtime without a streaming body: the text, capped the same way", eNoStream?.status === 429 && eNoStream.body === "slow down");
  // A refusal is not slower for its body: a body that has not arrived within 1 s (or the request's remaining time)
  // is not waited for. The error then carries what it carried before, its message and `terminal`, plus `status`.
  const stalled = () => new Response(new ReadableStream<Uint8Array>({ start() { /* never sends a byte */ } }), { status: 503 });
  const timed = async <T,>(p: Promise<T>) => { const t0 = Date.now(); const v = await p; return { v, ms: Date.now() - t0 }; };
  const s1 = await timed(errOf(mk(scripted(stalled), { timeoutMs: 10_000 }).tip()));
  ok(`a 503 whose body stalls, request timeout 10 s: thrown after ${s1.ms} ms (within the 1 s bound), message, terminal and status only`,
    s1.ms >= 900 && s1.ms < 2_000 && s1.v?.message === "GET /tip → HTTP 503" && JSON.stringify(Object.keys(s1.v ?? {})) === '["terminal","status"]' && s1.v?.status === 503);
  const s2 = await timed(errOf(mk(scripted(stalled), { timeoutMs: 300 }).tip()));
  ok(`a stalled body with 300 ms of the request left: thrown after ${s2.ms} ms, no body`, s2.ms < 800 && s2.v?.status === 503 && !("body" in (s2.v ?? {})));
  const slow = () => new Response(new ReadableStream<Uint8Array>({ start(c) { setTimeout(() => { c.enqueue(new TextEncoder().encode("busy")); c.close(); }, 200); } }), { status: 503 });
  const s3 = await timed(errOf(mk(scripted(slow)).tip()));
  ok(`a body that arrives after 200 ms is attached (${s3.ms} ms)`, s3.v?.body === "busy" && s3.ms < 900);
  const fRetry = scripted(stalled, () => json({ tip: "0x" + "0".repeat(64), height: 8, chainwork: "1" }));
  const s4 = await timed(mk(fRetry, { retries: 1 }).tip());
  ok(`a 5xx within the retry budget is retried without reading its body: 2 requests, ${s4.ms} ms`, s4.v.height === 8 && fRetry.calls === 2 && s4.ms < 900);
  const f200 = scripted(() => json({ tip: "0x" + "0".repeat(64), height: 7, chainwork: "1" }));
  const t = await timed(mk(f200).tip());
  ok(`paired: a 200 answer still resolves to its parsed body, one request, ${t.ms} ms`, t.v.height === 7 && f200.calls === 1 && t.ms < 500);
}

console.log("readCapped byte ceiling:");
{
  // readCappedText, the primitive every reader of whole node blocks shares: the caller's error, and the body released
  let cancelled = 0;
  const body = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array(8)); }, cancel() { cancelled++; } });
  const declared = new Response(body, { status: 200, headers: { "content-length": "2000" } });
  const err = await readCappedText(declared, 1000, (seen, streamed) => new RangeError(`mine ${seen} ${streamed}`)).then(() => null, (e: Error) => e);
  ok("readCappedText: a declared length over the cap throws the caller's error and cancels the body unread",
    err instanceof RangeError && err.message === "mine 2000 false" && cancelled === 1);
  const fits = await readCappedText(new Response("{\"a\":1}", { status: 200 }), 7, () => new Error("over"));
  ok("paired: a body of exactly the cap is read whole", fits === "{\"a\":1}");
  // a cap that is no count of bytes is the caller's error: NaN would compare false everywhere and read any body whole
  for (const max of [Number.NaN, 0, -1, 1.5, Number.POSITIVE_INFINITY]) {
    const e = await readCappedText(new Response("x".repeat(64), { status: 200 }), max, () => new Error("over")).then(() => null, (x: Error) => x);
    ok(`readCappedText refuses the cap ${max}: RangeError`, e instanceof RangeError && /not a safe integer >= 1/.test(e.message));
  }
}
{
  const f = scripted(() => new Response("{}", { status: 200, headers: { "content-length": "999999999" } }));
  const err = await mk(f, { maxResponseBytes: 1000 }).tip().then(() => null, (e: Error) => e);
  ok("oversized content-length is rejected up front", err !== null && /too large/.test(String(err)));
}
{
  const stream = new ReadableStream<Uint8Array>({
    start(c) { c.enqueue(new Uint8Array(1024).fill(32)); c.enqueue(new Uint8Array(1024).fill(32)); c.close(); },
  });
  const f = scripted(() => new Response(stream, { status: 200 }));
  const err = await mk(f, { maxResponseBytes: 1500 }).tip().then(() => null, (e: Error) => e);
  ok("streaming body is aborted the moment it exceeds the cap", err !== null && /exceeded 1500 bytes/.test(String(err)));
}
{
  // no-stream runtime fallback (older MV3/Node): cap must count BYTES, not UTF-16 code units.
  // 8 euro signs = 10 JSON chars (String.length) but 26 bytes; a length check would pass a 16-byte cap.
  const fake = { status: 200, ok: true, headers: { get: () => null }, body: null, text: async () => JSON.stringify("€".repeat(8)) };
  const f = scripted(() => fake as unknown as Response);
  const err = await mk(f, { maxResponseBytes: 16 }).tip().then(() => null, (e: Error) => e);
  ok("text() fallback caps on bytes, not string length (UTF-16 subtlety)", err !== null && /too large/.test(String(err)));
}
{
  const fake = { status: 200, ok: true, headers: { get: () => null }, body: null, text: async () => JSON.stringify({ tip: "0x" + "0".repeat(64), height: 7, chainwork: "1" }) };
  const f = scripted(() => fake as unknown as Response);
  const t = await mk(f).tip();
  ok("text() fallback under the cap still parses", t.height === 7);
}

console.log("waitForTx reorg/stale-sighting discipline:");
{
  const tx = (h: number | null) => (h == null ? { ok: false, txid: "0x" + "a".repeat(64) } : { ok: true, txid: "0x" + "a".repeat(64), height: h });
  const tip = (h: number) => ({ tip: "0x" + "0".repeat(64), height: h, chainwork: "1" });
  // want 3 confirmations. Sighting at h=100 (conf 1, keep polling), then the tx REORGS OUT
  // (ok:false, no tip call), then re-confirms at h=105 with tip 107 (conf 3) -> resolve.
  const f = scripted(
    () => json(tx(100)), () => json(tip(100)),
    () => json(tx(null)),
    () => json(tx(105)), () => json(tip(107)),
  );
  const r = await mk(f).waitForTx("0x" + "a".repeat(64), { confirmations: 3, pollMs: 1, timeoutMs: 30_000 });
  ok("a stale pre-reorg sighting never resolves; resolves on re-confirmation", r.height === 105 && r.confirmations === 3 && f.calls === 5);
}
{
  const f = scripted(() => json({ ok: false, txid: "0x" + "a".repeat(64) }));
  const err = await mk(f).waitForTx("0x" + "a".repeat(64), { confirmations: 1, pollMs: 1, timeoutMs: 600 }).then(() => null, (e: Error) => e);
  ok("waitForTx times out (rejects) instead of hanging", err !== null && /not at 1 confirmation/.test(String(err)));
}

console.log("verifyInputValues fail-closed:");
{
  // 20-byte spk so the body round-trips the codec cleanly: the recomputed txid is then a REAL
  // txid that mismatches the requested one, exercising the forgery comparison itself (a wrong
  // spk length would throw earlier and only cover the try/catch fail-closed path).
  const forged = {
    ok: true, txid: "0x" + "1".repeat(64),
    tx: { txid: "0x" + "1".repeat(64), version: 1, inputs: [], outputs: [{ value: 5_000_000, script_pubkey: "00".repeat(20) }], locktime: 0, app: { type: "None" } },
  };
  const r = await verifyInputValues({ tx: async () => forged as never }, [{ txid: "0x" + "1".repeat(64), vout: 0 }]);
  ok("forged source body (recomputed txid mismatch) -> ok:false", r.ok === false && r.total === 0);
}
{
  const r = await verifyInputValues({ tx: async () => { throw new Error("down"); } }, [{ txid: "0x" + "1".repeat(64), vout: 0 }]);
  ok("unreachable source -> ok:false (never a guessed total)", r.ok === false && r.total === 0);
}

// M1: every failure branch NAMES the offending input (badInput) so buildSendVerified can exclude
// exactly that coin and retry. Exercise all seven branches + the happy path.
console.log("verifyInputValues badInput naming (M1):");
{
  const { txid: codecTxid } = await import("@inversealtruism/csd-codec");
  const { rpcTxToTx } = await import("../src/index.js");
  const mkBody = (value: number | bigint) => ({ version: 1, inputs: [], outputs: [{ value, script_pubkey: "00".repeat(20) }], locktime: 0, app: { type: "None" } });
  const idOf = (body: any) => "0x" + codecTxid(rpcTxToTx(body)).replace(/^0x/, "");
  const goodBody = mkBody(5_000_000);
  const goodId = idOf(goodBody);
  const A = { txid: goodId, vout: 0 };                       // the honest coin
  const BAD = { txid: "0x" + "9".repeat(64), vout: 0 };      // the coin that fails
  const names = (r: any, want: { txid: string; vout: number }) =>
    r.ok === false && r.badInput?.txid?.toLowerCase() === want.txid.toLowerCase() && r.badInput?.vout === want.vout;

  // happy path anchor: two good coins verify, total sums, NO badInput
  const happy = await verifyInputValues({ tx: async () => ({ ok: true, tx: goodBody }) as never }, [A, { txid: goodId, vout: 0 }]);
  ok("happy path: ok + summed total + no badInput", happy.ok === true && happy.total === 10_000_000 && happy.badInput === undefined);
  ok("happy path: the owner of each coin, in input order, from the authenticated source", JSON.stringify(happy.owners) === JSON.stringify(["0x" + "00".repeat(20), "0x" + "00".repeat(20)]));
  {
    const otherBody = { version: 1, inputs: [], outputs: [{ value: 7, script_pubkey: "0x" + "AB".repeat(20) }], locktime: 0, app: { type: "None" } };
    const two = await verifyInputValues({ tx: async (id: string) => ({ ok: true, tx: id === goodId ? goodBody : otherBody }) as never }, [A, { txid: idOf(otherBody), vout: 0 }]);
    ok("two owners: each coin's own, lower case with 0x", two.ok === true && JSON.stringify(two.owners) === JSON.stringify(["0x" + "00".repeat(20), "0x" + "ab".repeat(20)]));
  }
  // 1. unreachable (client.tx throws)
  ok("branch: tx() throws → names the coin", names(await verifyInputValues({ tx: async () => { throw new Error("down"); } }, [BAD]), BAD));
  // 2. no usable body (the {ok:false} not-in-a-block state)
  ok("branch: empty body → names the coin", names(await verifyInputValues({ tx: async () => ({ ok: false }) as never }, [BAD]), BAD));
  // 3. codec throw (a wrong-length scriptPubkey throws inside rpcTxToTx)
  const badSpkBody = { version: 1, inputs: [], outputs: [{ value: 100, script_pubkey: "00" }], locktime: 0, app: { type: "None" } };
  ok("branch: hostile body (codec throws) → names the coin", names(await verifyInputValues({ tx: async () => ({ ok: true, tx: badSpkBody }) as never }, [BAD]), BAD));
  // 4. forged txid (recomputed ≠ requested)
  ok("branch: forged source body → names the coin", names(await verifyInputValues({ tx: async () => ({ ok: true, tx: goodBody }) as never }, [BAD]), BAD));
  // 5. missing vout
  ok("branch: vout past the outputs → names the coin", names(await verifyInputValues({ tx: async () => ({ ok: true, tx: goodBody }) as never }, [{ txid: goodId, vout: 7 }]), { txid: goodId, vout: 7 }));
  // 6. bad value: a ZERO output round-trips the codec (u64 accepts 0) then fails the v > 0 check
  {
    const zeroBody = mkBody(0);
    const zeroId = idOf(zeroBody);
    ok("branch: non-positive value → names the coin", names(await verifyInputValues({ tx: async () => ({ ok: true, tx: zeroBody }) as never }, [{ txid: zeroId, vout: 0 }]), { txid: zeroId, vout: 0 }));
  }
  // 7. total overflow: two DISTINCT coins each near 2^53; the SECOND coin overflows the running
  //    total and must be the one named (two distinct outpoints: a real selection never holds one outpoint
  //    twice, and with one the named coin could not be told apart).
  {
    const bigBodyA = mkBody(Number.MAX_SAFE_INTEGER - 10);
    const bigBodyB = mkBody(Number.MAX_SAFE_INTEGER - 20);
    const idA = idOf(bigBodyA), idB = idOf(bigBodyB);
    const r = await verifyInputValues(
      { tx: async (id: string) => ({ ok: true, tx: id.toLowerCase() === idA.toLowerCase() ? bigBodyA : bigBodyB }) as never },
      [{ txid: idA, vout: 0 }, { txid: idB, vout: 0 }],
    );
    ok("branch: total overflow → names the offending (second) coin", names(r, { txid: idB, vout: 0 }));
  }
}

console.log("the node's answer shapes (compute-substrate src/api/mod.rs; captured from a node 2026-10-24):");
{
  // /proposal/:id nests the record under `proposal`; a flat type made every consumer cast around it
  const body = '{"ok":true,"proposal":{"created_epoch":3432,"created_height":102965,"domain":"cairnx:v1","expires_epoch":8432,"fee":25000000,"payload_hash":"0x2d66d8389fb07a331557aae1c80498f3db61d2f9b1267760c68e177488e9c626","proposal_id":"0xe4d15365d6e8e1aba6ee21c6abf9621336c17f9a220b80a8934c2778da323cb4","proposer":"0x3328969eecc36971148ef319d17d466b1289ed19","uri":"{\\"decimals\\":8,\\"mint\\":\\"issuer\\",\\"name\\":\\"Bitcoin Cash\\",\\"supply\\":\\"2100000000000000\\",\\"t\\":\\"deploy\\",\\"ticker\\":\\"BCH\\",\\"v\\":1}"}}';
  const p = await mk(scripted(() => new Response(body))).proposal("0x" + "e4".repeat(32));
  ok("proposal() types the nested record the node sends", p.proposal.domain === "cairnx:v1" && p.proposal.proposer === "0x3328969eecc36971148ef319d17d466b1289ed19"
    && p.proposal.expires_epoch === 8432 && p.proposal.created_height === 102965);
  const h = await mk(scripted(() => json({ ok: true, tip: "0x" + "0".repeat(64), height: 9, chainwork: "1", peer_count: 22, known_peers: 128,
    mempool_tx_count: 2, mempool_spent_outpoints: 6, mempool_bytes: 1026, mempool_min_feerate_ppm: null, mempool_max_feerate_ppm: null,
    best_peer_height: null, blocks_behind: null, secs_since_tip_activity: 1 }))).health();
  ok("health() types peer_count and mempool_tx_count, the fields the node sends", h.peer_count + h.mempool_tx_count === 24 && h.best_peer_height === null);
  // the node's feerate fields are Option<u64>; the default parser keeps an integer above 2^53 exact as a bigint
  const raw = (min: string, max: string) => `{"ok":true,"tip":"0x${"0".repeat(64)}","height":9,"chainwork":"1","peer_count":1,"known_peers":1,"mempool_tx_count":1,"mempool_spent_outpoints":1,"mempool_bytes":1,"mempool_min_feerate_ppm":${min},"mempool_max_feerate_ppm":${max}}`;
  const big: RpcHealth["mempool_max_feerate_ppm"] = (await mk(scripted(() => new Response(raw("1", "10000000000000000")))).health()).mempool_max_feerate_ppm;
  const small = await mk(scripted(() => new Response(raw("1", "250")))).health();
  const none = await mk(scripted(() => new Response(raw("null", "null")))).health();
  ok("health() keeps a feerate above 2^53 as an exact bigint, a normal one as a number, an unknown one as null",
    big === 10000000000000000n && small.mempool_min_feerate_ppm === 1 && small.mempool_max_feerate_ppm === 250 && none.mempool_min_feerate_ppm === null && none.mempool_max_feerate_ppm === null);
  const d = await mk(scripted(() => json({ ok: true, tip: "0x" + "0".repeat(64), height: 9, count: 1, domains: [{ domain: "cairnx:v1", proposals: 3, attestations: 4 }] }))).domains();
  ok("domains() types the object the node sends", d.domains[0]?.domain === "cairnx:v1" && d.count === 1);
}

console.log(`\n${fail === 0 ? "ALL PASS" : "FAILURES"}: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
