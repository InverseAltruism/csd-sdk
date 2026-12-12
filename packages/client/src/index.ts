// @inversealtruism/csd-client: a typed HTTP client over the Compute Substrate node RPC. Pluggable base URL
// (a direct node, the Cairn proxy `…/api/rpc`, or, later, a csd:gateways-discovered endpoint)
// and a pluggable fetch (for tests / non-DOM runtimes). Read + broadcast; no trust assumptions
// (the light client in @inversealtruism/csd-light verifies what this returns).
import type { Tx, BlockHeader } from "@inversealtruism/csd-codec";
import { MAX_BLOCK_BYTES_PQ, txid as codecTxid } from "@inversealtruism/csd-codec";

export interface RpcHeaderJson { version: number; prev: string; merkle: string; time: number; bits: number; nonce: number }
export interface RpcTxJson {
  txid: string;
  version: number;
  inputs: { prev_txid: string; vout: number; script_sig: string; script_sig_text?: string | null }[];
  /** u64 fields arrive as bigint when above 2^53 (parseJsonExact). */
  outputs: { value: number | bigint; script_pubkey: string }[];
  locktime: number;
  app: { type: "None" } | { type: "Propose"; domain: string; payload_hash: string; uri: string; expires_epoch: number | bigint } | { type: "Attest"; proposal_id: string; score: number; confidence: number };
}
export interface RpcBlock { ok: boolean; hash: string; height?: number; chainwork?: string; header: RpcHeaderJson; txs: RpcTxJson[] }
export interface RpcTip { tip: string; height: number; chainwork: string }
export interface RpcUtxo { txid: string; vout: number; value: number; height: number; confirmations: number; coinbase: boolean }
export interface RpcUtxos { ok: boolean; addr20: string; count: number; confirmed_balance: number; utxos: RpcUtxo[] }
/** `/tx/submit`'s answer. `code`, on a refusal the node can name, says what kind it is, as the node sends it. The codes
 *  known here: `node_price` (under that node's own price, not judged further), `min_fee`, `min_output`, `duplicate`,
 *  `conflict` and `old_key` (an old-form signature spending a coin of an address bound to a new key). A node may send
 *  others; it sends none on a refusal it does not name and on a taken transaction. A caller acts on the codes it knows
 *  and reads any other as a refusal without one. */
export interface RpcSubmit { ok: boolean; txid: string; mempool_len?: number; err?: string | null; code?: string }

// The shapes below are the node's handlers (compute-substrate src/api/mod.rs): proposal_get, all_proposals_by_domain
// (RecentProposalsResp), domains_list (DomainsResp) and health (HealthResp).
export interface RpcProposalRecord {
  proposal_id: string; domain: string; payload_hash: string; uri: string; proposer: string;
  created_height: number; created_epoch: number; fee: number | bigint; expires_epoch: number | bigint;
}
/** `/proposal/:id`. An unknown id answers `{ ok: false, err }`, which `proposal()` throws. */
export interface RpcProposal { ok: boolean; proposal: RpcProposalRecord; err?: string }
/** One row of `/proposals/:domain/:limit`; the feed names no proposer. */
export interface RpcProposalItem {
  proposal_id: string; txid: string; block_hash: string; height: number; time: number;
  domain: string; payload_hash: string; uri: string; expires_epoch: number | bigint;
}
export interface RpcProposals { ok: boolean; tip: string; height: number; scanned_blocks: number; count: number; proposals: RpcProposalItem[] }
export interface RpcDomain { domain: string; proposals: number; attestations: number }
export interface RpcDomains { ok: boolean; tip: string; height: number; count: number; domains: RpcDomain[] }
export interface RpcTxInfo { ok: boolean; txid: string; block_hash?: string; height?: number; time?: number; tx?: RpcTxJson; err?: string }
/** `ok` is false while a node task has stopped. The last three are null until known and absent on nodes before
 *  overlay 0.1.7. */
export interface RpcHealth {
  ok: boolean; tip: string; height: number; chainwork: string; peer_count: number; known_peers: number;
  mempool_tx_count: number; mempool_spent_outpoints: number; mempool_bytes: number;
  mempool_min_feerate_ppm: number | bigint | null; mempool_max_feerate_ppm: number | bigint | null;
  best_peer_height?: number | null; blocks_behind?: number | null; secs_since_tip_activity?: number | null;
}
export interface WaitForTxResult { txid: string; height: number; confirmations: number }

export interface ClientOptions {
  baseUrl: string; fetch?: typeof fetch; timeoutMs?: number;
  /** retry NETWORK failures (timeouts, refused, 5xx) this many times with jittered backoff.
   *  NEVER retries an application result (`ok:false`) or 4xx: those are answers, not outages. */
  retries?: number;
  /**
   * Hard ceiling (bytes) on a response body before it is parsed. A lying/malicious node can
   * otherwise stream a multi-hundred-MB body that the verifier buffers (`await r.json()`) and
   * OOM-crashes BEFORE any PoW/merkle/LWMA check runs: a remote DoS of the trusted light-client
   * path (audit M2). Default DEFAULT_MAX_RESPONSE_BYTES, which holds the node's JSON of the largest valid block.
   */
  maxResponseBytes?: number;
  /** JSON body parser; default `parseJsonExact`, so a u64 above 2^53 survives to the txid recompute. */
  parseJson?: (text: string) => unknown;
}

// A node body writes u64 fields as bare integer literals, and a Propose's `expires_epoch` is unbounded on-chain:
// JSON.parse rounds one above 2^53, and the codec then refuses it, so the block cannot be bound at all. Only
// integer literals become bigint: a float literal (0.5, 1e20) passing through BigInt() would throw and fail every
// read of a body that carries one. Where the runtime gives no source text the value is JSON.parse's.
const exactIntReviver = (_key: string, value: unknown, context?: { source?: string }): unknown =>
  typeof value === "number" && !Number.isSafeInteger(value) && typeof context?.source === "string" && /^-?\d+$/.test(context.source)
    ? BigInt(context.source)
    : value;

/** JSON.parse, except that an integer literal outside the safe JS range is returned as an exact bigint. */
export function parseJsonExact(text: string): unknown {
  return JSON.parse(text, exactIntReviver as (this: unknown, key: string, value: unknown) => unknown);
}

/** The default response cap: 4 x csd-codec MAX_BLOCK_BYTES_PQ, 32 MiB. The node serves a block as JSON with every
 *  signature area in hex (2 bytes each) and the rest, at most 2 MiB of the block, at most about 6 bytes each (an escaped
 *  control character), plus well under 1 MB per block of txids and field names: at most about 25 MiB. */
export const DEFAULT_MAX_RESPONSE_BYTES = 4 * MAX_BLOCK_BYTES_PQ;
/** The most bytes of a non-2xx body an HTTP error carries. The node's refusal texts run to a few hundred bytes (its
 *  longest error format, with 66-character arguments, is under 200 characters); a proxy's short HTML page fits too. */
export const ERROR_BODY_MAX_BYTES = 4096;
/** What the error a request throws for a non-2xx answer carries besides its message: the HTTP status, and the first
 *  ERROR_BODY_MAX_BYTES bytes of the body, decoded as UTF-8 (an invalid byte reads as U+FFFD), never parsed, when the
 *  body arrives within ERROR_BODY_WAIT_MS (or the request's remaining time, if less); else no `body`. */
export interface HttpErrorFields { status: number; body?: string }
/** The longest a non-2xx answer's body is waited for, so that a refusal is thrown at most this much later than the
 *  status arrived (test/hostile.test.ts). */
const ERROR_BODY_WAIT_MS = 1_000;
const LATE = Symbol("late");
const DEFAULT_RETRIES = 0;
// A non-finite option (NaN, Infinity) disables the bound it sets (`x > NaN` and `attempt >= NaN` are false),
// so it falls back to the option's default.
const finiteOr = (v: number | undefined, dflt: number): number => (v !== undefined && Number.isFinite(v) ? v : dflt);

/** HttpErrorFields.body: at most ERROR_BODY_MAX_BYTES of `r`'s body, the stream cancelled there, or undefined when it
 *  has not arrived within `ms` or cannot be read. */
async function errorBody(r: Response, ms: number): Promise<string | undefined> {
  if (!(ms > 0)) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<typeof LATE>((res) => { timer = setTimeout(() => res(LATE), ms); });
  // a read the wait leaves behind settles later: its rejection is handled here
  const within = <T>(p: Promise<T>): Promise<T | typeof LATE> => { p.catch(() => undefined); return Promise.race([p, late]); };
  const cut = (b: Uint8Array): string => new TextDecoder().decode(b.subarray(0, ERROR_BODY_MAX_BYTES));
  try {
    const body = (r as { body?: ReadableStream<Uint8Array> | null }).body;
    if (!body || typeof body.getReader !== "function") {
      const t = await within(r.text());
      return t === LATE ? undefined : cut(new TextEncoder().encode(t));
    }
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (total < ERROR_BODY_MAX_BYTES) {
      const step = await within(reader.read());
      if (step === LATE) { reader.cancel().catch(() => undefined); return undefined; }
      if (step.done) break;
      if (step.value) { chunks.push(step.value); total += step.value.length; }
    }
    if (total >= ERROR_BODY_MAX_BYTES) reader.cancel().catch(() => undefined); // the rest is not read
    const buf = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) { buf.set(c, off); off += c.length; }
    return cut(buf);
  } catch {
    return undefined; // the body could not be read: the status alone is the answer
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A response body as UTF-8 text, at most `max` bytes, so that a lying or malicious node cannot make a reader buffer a
 * giant body and run out of memory before anything is checked (audit M2). A declared Content-Length over `max` is
 * refused before the body is read; otherwise the body is streamed and refused the moment it passes `max`; a runtime
 * without a streaming body (older MV3, Node) reads it as text and checks its bytes, not its UTF-16 length (audit L5).
 * A refusal cancels the body, which lets its connection go, and throws `tooLarge(seen, streamed)`: `seen` is the
 * declared length or the bytes counted, `streamed` whether the stream passed the cap. Each caller names its own error;
 * every reader of whole node blocks passes DEFAULT_MAX_RESPONSE_BYTES. A `max` that is not a safe integer >= 1 throws
 * RangeError before the body is touched, since NaN would compare false and lift the cap.
 */
export async function readCappedText(r: Response, max: number, tooLarge: (seen: string, streamed: boolean) => Error): Promise<string> {
  if (!Number.isSafeInteger(max) || max < 1) throw new RangeError(`readCappedText: max ${String(max)} is not a safe integer >= 1`);
  const cl = r.headers.get("content-length");
  if (cl && Number(cl) > max) { await r.body?.cancel().catch(() => undefined); throw tooLarge(cl, false); }
  const body = (r as { body?: ReadableStream<Uint8Array> | null }).body;
  if (!body || typeof body.getReader !== "function") {
    const t = await r.text();
    const byteLen = new TextEncoder().encode(t).length;
    if (byteLen > max) throw tooLarge(String(byteLen), false);
    return t;
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (value) {
      total += value.length;
      if (total > max) { await reader.cancel().catch(() => undefined); throw tooLarge(String(total), true); }
      chunks.push(value);
    }
  }
  const buf = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { buf.set(c, off); off += c.length; }
  return new TextDecoder().decode(buf);
}

export class CsdClient {
  private readonly base: string;
  private readonly f: typeof fetch;
  private readonly timeoutMs: number;
  private readonly retries: number;
  private readonly maxBytes: number;
  private readonly parseJson: (text: string) => unknown;
  constructor(opts: ClientOptions) {
    this.base = opts.baseUrl.replace(/\/+$/, "");
    // a whole count of bytes from 1 to 2^53 - 1, as readCappedText takes it: no body is longer, none is a fraction long
    this.maxBytes = Math.min(Number.MAX_SAFE_INTEGER, Math.max(1, Math.floor(finiteOr(opts.maxResponseBytes, DEFAULT_MAX_RESPONSE_BYTES))));
    this.parseJson = opts.parseJson ?? parseJsonExact;
    // BIND the default global fetch to the global. In browsers `fetch` is branded: calling it as a
    // method of another object (`this.f(url)`) throws `TypeError: Illegal invocation`. Storing the bare
    // `globalThis.fetch` and invoking it via `this.f` did exactly that, so any browser consumer that
    // didn't pass `opts.fetch` (e.g. cairn-sdk dApps) broke. A caller-supplied fetch is used as-is.
    const gf = globalThis.fetch;
    this.f = opts.fetch ?? (gf ? gf.bind(globalThis) : gf);
    this.timeoutMs = opts.timeoutMs ?? 10_000;
    this.retries = Math.max(0, Math.floor(finiteOr(opts.retries, DEFAULT_RETRIES)));
    if (!this.f) throw new Error("no fetch available — pass opts.fetch");
  }

  private async req<T>(path: string, init?: RequestInit, opts?: { noRetry?: boolean }): Promise<T> {
    // L13: a NON-idempotent broadcast (submit) must NOT be auto-resent on a 5xx/timeout: a re-send
    // can double-broadcast. Only idempotent GETs (and the pure template POSTs) use the retry budget.
    const maxRetries = opts?.noRetry ? 0 : this.retries;
    let lastErr: unknown;
    for (let attempt = 0; ; attempt++) {
      try {
        const sent = Date.now();
        const r = await this.f(`${this.base}${path}`, { ...init, signal: AbortSignal.timeout(this.timeoutMs) });
        if (r.status >= 500 && attempt < maxRetries) { lastErr = new Error(`HTTP ${r.status}`); }
        // 4xx is an answer, not an outage: mark it terminal so the catch below cannot spend the
        // retry budget on it (pre-fix, the thrown 4xx landed in the same catch as network errors
        // and WAS retried, violating the documented `retries` contract; found by hostile.test.ts).
        else if (!r.ok) {
          const body = await errorBody(r, Math.min(ERROR_BODY_WAIT_MS, this.timeoutMs - (Date.now() - sent)));
          const fields: HttpErrorFields = body === undefined ? { status: r.status } : { status: r.status, body };
          throw Object.assign(new Error(`${init?.method ?? "GET"} ${path} → HTTP ${r.status}`), { terminal: r.status < 500 }, fields);
        }
        else return (await this.readCapped(r, path)) as T;
      } catch (e) {
        if (attempt >= maxRetries || (e as { terminal?: boolean } | null)?.terminal) throw e;
        lastErr = e;
      }
      // full-jitter backoff: 250ms·2^attempt, capped at 5s
      const cap = Math.min(5_000, 250 * 2 ** attempt);
      await new Promise((res) => setTimeout(res, Math.floor(Math.random() * cap)));
      void lastErr;
    }
  }
  /** The response body as JSON under the byte ceiling `maxResponseBytes` (readCappedText), parsed with `parseJson`. */
  private async readCapped(r: Response, path: string): Promise<unknown> {
    const max = this.maxBytes;
    return this.parseJson(await readCappedText(r, max, (seen, streamed) =>
      new Error(streamed ? `GET ${path} → response exceeded ${max} bytes` : `GET ${path} → response too large (${seen} > ${max} bytes)`)));
  }

  private get<T>(path: string): Promise<T> { return this.req<T>(path); }
  private post<T>(path: string, body: unknown, opts?: { noRetry?: boolean }): Promise<T> {
    return this.req<T>(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, opts);
  }

  // The node returns application errors as `{ok:false, err}` with HTTP **200**, so a bare `get()`
  // can't see them. For endpoints whose `{ok:false}` result is useless to the caller (a missing
  // block), surface it as a thrown error: otherwise a beyond-tip/not-found block flows downstream
  // as a malformed object and crashes opaquely (e.g. the light client reading `header.prev`).
  private async getOk<T extends { ok?: boolean; err?: string | null }>(path: string): Promise<T> {
    const j = await this.get<T>(path);
    if (j && j.ok === false) throw new Error(`GET ${path} → node error: ${j.err ?? "ok:false"}`);
    return j;
  }

  tip(): Promise<RpcTip> { return this.get("/tip"); }
  health(): Promise<RpcHealth> { return this.get("/health"); }
  blockByHeight(h: number): Promise<RpcBlock> { return this.getOk(`/block/height/${h}`); }
  blockByHash(hash: string): Promise<RpcBlock> { return this.getOk(`/block/${hash}`); }
  tx(id: string): Promise<RpcTxInfo> { return this.get(`/tx/${id}`); }
  // Default available=true: the node drops only outpoints already spent by a tx in its mempool, so a builder
  // does not pick a pending-spent input; coinbase outputs are not filtered. {available:false} returns every
  // unspent output, pending-spent ones included (e.g. a balance display).
  utxos(addr: string, opts: { available?: boolean } = {}): Promise<RpcUtxos> {
    return this.get(`/utxos/${addr}${opts.available === false ? "" : "?available=true"}`);
  }
  // getOk: a not-found proposal returns {ok:false}@200; without this the caller reads .domain/.uri off a
  // malformed object instead of seeing the error (audit M6). (tx() deliberately keeps its bare get: its
  // {ok:false} is a documented VALID "not yet in a block" state that waitForTx/verifyInputValues handle.)
  proposal(id: string): Promise<RpcProposal> { return this.getOk(`/proposal/${id}`); }
  proposals(domain: string, limit = 40): Promise<RpcProposals> { return this.get(`/proposals/${encodeURIComponent(domain)}/${limit}`); }
  topDomain(domain: string, epoch?: number): Promise<unknown> { return this.get(epoch == null ? `/top/${encodeURIComponent(domain)}` : `/top/${encodeURIComponent(domain)}/${epoch}`); }
  domains(): Promise<RpcDomains> { return this.get("/domains"); }
  mempool(): Promise<unknown> { return this.get("/mempool"); }

  /**
   * Await a txid reaching `confirmations` (default 1): the submit-then-confirm flow every
   * consumer was hand-rolling. Polls /tx + /tip; resolves {txid, height, confirmations};
   * rejects on timeout (default 10 min: CSD blocks are ~2 min but the live miner is lumpy).
   * A tx that drops OUT of the chain mid-wait (reorg) keeps polling until it re-confirms or
   * times out: never resolves on a stale sighting.
   * The count is `tip.height - tx.height + 1` from the RPC's own /tx and /tip answers, with no PoW
   * or inclusion check, so a lying RPC can over-state it. Gate funds on csd-light, not on this.
   */
  async waitForTx(txid: string, opts: { confirmations?: number; timeoutMs?: number; pollMs?: number } = {}): Promise<WaitForTxResult> {
    const want = Math.max(1, opts.confirmations ?? 1);
    const deadline = Date.now() + (opts.timeoutMs ?? 600_000);
    const poll = Math.max(500, opts.pollMs ?? 5_000);
    for (;;) {
      try {
        const t = await this.tx(txid);
        if (t.ok && t.height != null) {
          const tip = await this.tip();
          const conf = tip.height - t.height + 1;
          if (conf >= want) return { txid, height: t.height, confirmations: conf };
        }
      } catch { /* transient read failure: keep waiting */ }
      if (Date.now() > deadline) throw new Error(`waitForTx ${txid}: not at ${want} confirmation(s) within ${opts.timeoutMs ?? 600_000}ms`);
      await new Promise((res) => setTimeout(res, poll));
    }
  }

  /**
   * Broadcast a node-JSON tx (from @inversealtruism/csd-tx `txToNodeJson`).
   * ⚠ The node returns `{ok:false, err}` with HTTP 200 on REJECTION, and **`txid` is populated even
   * then** (it's the computed id of the rejected tx). Callers MUST check `.ok`; reading `.txid`
   * alone mistakes a rejected tx for a broadcast one. Use `submitOrThrow` if you want a hard failure.
   */
  submit(nodeJsonTx: unknown): Promise<RpcSubmit> { return this.post("/tx/submit", { tx: nodeJsonTx }, { noRetry: true }); }
  /** As `submit`, but throws on node rejection (`ok:false`) instead of returning a misleading txid. */
  async submitOrThrow(nodeJsonTx: unknown): Promise<RpcSubmit> {
    const r = await this.submit(nodeJsonTx);
    if (!r.ok) throw new Error(`tx rejected by node: ${r.err ?? "unknown error"}`);
    return r;
  }
  templatePropose(body: unknown): Promise<unknown> { return this.post("/tx/template/propose", body); }
  templateAttest(body: unknown): Promise<unknown> { return this.post("/tx/template/attest", body); }
}

/** Convert a node /tx or /block tx JSON back into the codec's Tx struct (for re-verification). */
export function rpcTxToTx(j: RpcTxJson): Tx {
  const app = j.app.type === "None"
    ? { type: "None" as const }
    : j.app.type === "Propose"
      ? { type: "Propose" as const, domain: j.app.domain, payloadHash: j.app.payload_hash, uri: j.app.uri, expiresEpoch: j.app.expires_epoch }
      : { type: "Attest" as const, proposalId: j.app.proposal_id, score: j.app.score, confidence: j.app.confidence };
  return {
    version: j.version, locktime: j.locktime, app,
    inputs: j.inputs.map((i) => ({ prevTxid: i.prev_txid, vout: i.vout, scriptSig: i.script_sig })),
    outputs: j.outputs.map((o) => ({ value: o.value, scriptPubkey: o.script_pubkey })),
  };
}

/** UTXO-VALUE-1 cure (audit). A CSD fee is implicit (Σin − Σout) and uncapped by consensus, so a
 *  builder that trusts a hostile RPC's /utxos `value` can compute too-small a change and silently
 *  BURN the difference as fee. This confirms each selected input's REAL value by fetching its source
 *  tx and RECOMPUTING its txid with the consensus codec: the txid commits to the output values, so
 *  a forged body whose recomputed txid still matches the prevout is impossible. Fail-CLOSED: any
 *  unreachable/forged/missing source aborts. Returns the verified input total (use it to compute
 *  change from REAL values, not the reported ones). RPC-facing builders (wallet, cairn-sdk) should
 *  call this before assembling a spend; csd-tx itself is pure and cannot fetch. On success `owners` names the address
 *  each input's coin pays, in input order (0x and lower case), read from the same authenticated source: csd-tx's
 *  Verified builders refuse a signer's coin that pays another address. */
export async function verifyInputValues(
  client: { tx(id: string): Promise<RpcTxInfo> },
  inputs: { txid: string; vout: number }[],
): Promise<{ ok: boolean; total: number; badInput?: { txid: string; vout: number }; owners?: string[] }> {
  const norm = (s: string) => String(s).toLowerCase().replace(/^0x/, "");
  let total = 0;
  const owners: string[] = [];
  for (const i of inputs) {
    // M1: every failure names the offending input (`badInput`) so the caller (buildSendVerified) can
    // exclude exactly that coin and retry, instead of the whole selection being bricked by one
    // unreachable/forged/unrepresentable source.
    let info: RpcTxInfo; try { info = await client.tx(i.txid); } catch { return { ok: false, total: 0, badInput: i }; }
    // accept both the {ok, tx:{…}} envelope and a bare tx body (two node response shapes)
    const body = (info?.tx ?? info) as RpcTxJson | undefined;
    if (!body || !Array.isArray(body.outputs) || !Array.isArray(body.inputs)) return { ok: false, total: 0, badInput: i };
    // codecTxid() must be INSIDE the try: a hostile source body (e.g. a wrong-length scriptPubkey) makes
    // it throw, and an uncaught throw here would crash the caller instead of failing closed (audit M2).
    let tx: Tx, idHex: string;
    try { tx = rpcTxToTx(body); idHex = codecTxid(tx); } catch { return { ok: false, total: 0, badInput: i }; }
    if (norm(idHex) !== norm(i.txid)) return { ok: false, total: 0, badInput: i }; // forged source body
    const out = tx.outputs[i.vout];
    if (!out) return { ok: false, total: 0, badInput: i };
    const v = Number(out.value);
    if (!Number.isSafeInteger(v) || v <= 0) return { ok: false, total: 0, badInput: i };
    total += v;
    if (!Number.isSafeInteger(total)) return { ok: false, total: 0, badInput: i };
    owners.push("0x" + norm(out.scriptPubkey));
  }
  return { ok: true, total, owners };
}

/** Convert a node /block header JSON into the codec's BlockHeader. */
export function rpcHeaderToHeader(h: RpcHeaderJson): BlockHeader {
  return { version: h.version, prev: h.prev, merkle: h.merkle, time: h.time, bits: h.bits, nonce: h.nonce };
}
