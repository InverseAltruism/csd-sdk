// @inversealtruism/csd-light: Compute Substrate light client.
//
// Trust model: the PoW header chain is the root of trust. We verify, for every header:
//   1. it links to its parent (prev == headerHash(parent))
//   2. its time follows the node's rules (min spacing, median time past, future drift)
//   3. its `bits` is exactly what the LWMA mandates (re-derived locally from the window)
//   4. its PoW is valid (sha256d(header) ≤ target(bits), within the pow limit)
// and of the branches we are given we follow the one with the most chainwork (tryReorg). That a branch is the heaviest
// that exists is not shown by one source's headers: the LWMA lowers the difficulty of a branch timed at its solvetime
// clamp, so a sole header source can serve a valid branch with less work (README.md, "What the client checks").
// What we CANNOT prove from headers alone: that an output is still UNSPENT (no UTXO commitment in the
// header), so balances are `rpc-trusted` unless backed by a block scan. Every read carries a
// `trustLevel`.
//
// Two start modes:
//   • sync(to):                full verification from GENESIS (chainwork is absolute).
//   • syncFromCheckpoint(...): seed a TRUSTED header window ending at a checkpoint, then verify
//                                forward (practical: no 27k-block genesis fetch). chainwork is
//                                relative to the checkpoint; the seed is trusted, not re-verified, and
//                                its top is pinned only when `checkpoints` also lists it.
import {
  type BlockHeader, headerHashBytes, hx, hb, sha256d, serializeHeader, deserializeHeader, HEADER_BYTES,
  GENESIS_HASH, INITIAL_BITS, LWMA_WINDOW, MAX_U128,
  MTP_WINDOW, MIN_BLOCK_SPACING_SECS, MAX_FUTURE_DRIFT_SECS, MAX_FUTURE_DRIFT_SECS_PQ, HEADER_VERSION_PQ, PQ_HEIGHT,
} from "@inversealtruism/csd-codec";
import { CsdClient, rpcHeaderToHeader, type RpcTxJson } from "@inversealtruism/csd-client";
import { expectedBitsFromWindow, powOkMemo, workForBitsMemo } from "./lwma.js";

export { expectedBits, expectedBitsFromWindow, powOkMemo, workForBitsMemo } from "./lwma.js";
export { tipHeaderPowOk, contenderPlausible, type ContenderPlausibleOpts } from "./route.js";
export { bindBlockBody, bindBlockTxs, type BlockBind, type BoundTx, type BoundTxBody, type UnprovenScriptSig } from "./bind.js";
export { applyKeyRecords, emptyKeyRecordState, keyRecordCommitment, keyRecordShapeCommitment, type KeyBinding, type KeyRecordEntry, type KeyRecordPosition, type KeyRecordRules, type KeyRecordState } from "./keyrecords.js";
import { bindBlockTxs, checkPqHeight } from "./bind.js";

/** Cumulative chainwork add, saturating at u128: matches the node's `chainwork.saturating_add` (A-S4). */
const satAddWork = (a: bigint, bits: number): bigint => { const s = a + workForBitsMemo(bits); return s > MAX_U128 ? MAX_U128 : s; };

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => {
  if (a.length !== b.length) return false;
  for (let k = 0; k < a.length; k++) if (a[k] !== b[k]) return false;
  return true;
};
const hash32 = (hex: string, what: string): Uint8Array => {
  const b = hb(hex);
  if (b.length !== 32) throw new Error(`${what} must be a 32-byte hash`);
  return b;
};
const recordCount = (records: Uint8Array): number => {
  if (!records.length || records.length % HEADER_BYTES !== 0) throw new Error(`records: ${records.length} bytes is not a whole number of ${HEADER_BYTES}-byte records`);
  return records.length / HEADER_BYTES;
};

export interface LinkedRecordsEnds {
  /** Height of the first record; used to name heights in errors. */
  firstHeight: number;
  /** Expected hash of the first record. */
  firstHash?: string;
  /** Expected `prev` of the first record (the hash of the block below the run). */
  prevHash?: string;
  /** Expected hash of the last record. */
  lastHash: string;
  /** Height of the last record; when given, the record count must be lastHeight - firstHeight + 1. */
  lastHeight?: number;
}

/**
 * Authenticates a run of serialized headers by hash links alone: sha256d of each record, each `prev`
 * byte-compared to the record below, and both ends compared to the given hashes. At least one of
 * `firstHash` or `prevHash` is required, so a run missing records at its start is refused rather than
 * read at shifted heights (test/records.test.ts). Checks no PoW, time or LWMA rule. Throws with the failing height.
 */
export function verifyLinkedRecords(records: Uint8Array, ends: LinkedRecordsEnds): void {
  const { firstHeight } = ends;
  if (!Number.isSafeInteger(firstHeight) || firstHeight < 0) throw new Error(`records: bad firstHeight ${firstHeight}`);
  const n = recordCount(records);
  if (ends.lastHeight !== undefined && ends.lastHeight - firstHeight + 1 !== n) throw new Error(`records: ${n} records from ${firstHeight} do not end at lastHeight ${ends.lastHeight}`);
  if (ends.firstHash === undefined && ends.prevHash === undefined) throw new Error("records: firstHash or prevHash is required to bind the first record");
  const firstHash = ends.firstHash === undefined ? undefined : hash32(ends.firstHash, "firstHash");
  const lastHash = hash32(ends.lastHash, "lastHash");
  let prev = ends.prevHash === undefined ? undefined : hash32(ends.prevHash, "prevHash");
  for (let i = 0; i < n; i++) {
    const rec = records.subarray(i * HEADER_BYTES, (i + 1) * HEADER_BYTES);
    if (prev && !sameBytes(rec.subarray(4, 36), prev)) throw new Error(`records: prev link broken at ${firstHeight + i}`);
    prev = sha256d(rec);
    if (i === 0 && firstHash && !sameBytes(prev, firstHash)) throw new Error(`records: first record at ${firstHeight} does not match firstHash`);
  }
  if (!sameBytes(prev!, lastHash)) throw new Error(`records: last record at ${firstHeight + n - 1} does not match lastHash`);
}

/** Result of `LightClient.fromRecords`: the client holds every record up to the last good one. */
export interface RecordsRestore { client: LightClient; failed?: { height: number; reason: string } }

/**
 * A yield that queues a plain task behind the ones already pending (scheduler.yield runs ahead of them
 * and starves the popup's message tasks). One channel per call, so concurrent callers do not share a
 * wake slot; `close` releases the port, which otherwise keeps a Node process alive.
 */
function taskYielder(): { yieldTask: () => Promise<void>; close: () => void } {
  const mc = new MessageChannel();
  let wake: (() => void) | undefined;
  mc.port1.onmessage = () => { const w = wake; wake = undefined; w?.(); };
  return {
    yieldTask: () => new Promise<void>((r) => { wake = r; mc.port2.postMessage(0); }),
    close: () => { mc.port1.close(); mc.port2.close(); },
  };
}

export type TrustLevel = "verified-inclusion" | "scanned" | "rpc-trusted";

export interface VerifiedHeader { height: number; hash: string; header: BlockHeader; chainwork: bigint; trusted?: boolean }
export interface InclusionResult {
  trustLevel: TrustLevel; included: boolean; blockHeight?: number; confirmations?: number; reason?: string;
  /** SG-CONTENT-BIND-1: on a `verified-inclusion` result, the MERKLE-PROVEN tx body (its re-derived
   *  txid IS the merkle leaf we folded to the PoW-verified root), so a caller can re-derive
   *  `txid(tx)` and bind an offer record to the ON-CHAIN commitment, not a resolver-served /proposal. */
  tx?: RpcTxJson;
  /** SG-CONTENT-BIND-1: the proven tx's committed `app.payload_hash` when it is a Propose (else undefined).
   *  This is the on-chain commitment an offer record must hash to, never the served `p.payload_hash`. */
  appPayloadHash?: string;
}
export interface ReorgResult { adopted: boolean; rolledBack?: number; newTip?: number; reason?: string }

export type HeaderProvider = (height: number) => Promise<{ header: BlockHeader; hash: string; txids: string[] }>;

export type HeadersBatchProvider = (from: number, count: number) => Promise<{ header: BlockHeader; hash: string }[]>;

export interface LightClientOptions {
  client?: CsdClient;
  baseUrl?: string;
  headerProvider?: HeaderProvider;
  /** Optional BATCH header source (e.g. an indexer /headers/{from}/{count} endpoint): sync()
   *  AND syncFromCheckpoint prefer it, collapsing per-height full-block fetches into a few
   *  header-only requests. Carries zero trust either way (every row is PoW/LWMA-verified).
   *  Failure policy differs by call: syncFromCheckpoint DEGRADES to the per-height source when
   *  the batch source throws or returns an empty page (one-shot cold start, no self-heal), while
   *  sync() still hard-fails (incremental callers re-poll, so a failed tick heals itself). */
  headersBatchProvider?: HeadersBatchProvider;
  /** Pin checkpoints {height: expectedHash}: any header at a pinned height (whether synced forward,
   *  seeded, offered to tryReorg, or restored from a snapshot) must match, else it's rejected (optional trust
   *  anchor). A seed's top (seedTrusted, syncFromCheckpoint) is pinned only when it is also listed here. */
  checkpoints?: Record<number, string>;
  /** H, the fork height; csd-codec PQ_HEIGHT when omitted (the H the node's release names), and null keeps today's rules
   *  at every height. From H a header's
   *  version must be HEADER_VERSION_PQ; a fresh header's time may be at most the clock plus MAX_FUTURE_DRIFT_SECS_PQ,
   *  or exactly its parent's time plus MIN_BLOCK_SPACING_SECS; and verifyTxInclusion binds a block body only if its
   *  coinbase carries the block's signature root (bind.ts). A height above 0, else the constructor throws. */
  pqHeight?: number | null;
}

export class LightClient {
  private readonly client?: CsdClient;
  private readonly provider: HeaderProvider;
  private readonly checkpoints: Record<number, string>;
  /** Verified header chain. chain[i].height = baseHeight + i. */
  readonly chain: VerifiedHeader[] = [];
  /** Height of chain[0]: 0 for genesis-start, the seed start for checkpoint-start. */
  baseHeight = 0;
  /** H as given to the constructor, null while unnamed. */
  readonly pqHeight: number | null;

  private readonly batch?: HeadersBatchProvider;
  /** Whether a real per-height source exists (vs the default provider that can only throw). */
  private readonly hasHeaderSource: boolean;

  constructor(opts: LightClientOptions = {}) {
    this.client = opts.client ?? (opts.baseUrl ? new CsdClient({ baseUrl: opts.baseUrl }) : undefined);
    this.batch = opts.headersBatchProvider;
    this.hasHeaderSource = !!(opts.headerProvider ?? this.client);
    this.checkpoints = opts.checkpoints ?? {};
    const h = opts.pqHeight === undefined ? PQ_HEIGHT : opts.pqHeight;
    checkPqHeight(h, "LightClient");
    this.pqHeight = h;
    this.provider = opts.headerProvider ?? (async (h: number) => {
      if (!this.client) throw new Error("LightClient needs a client/baseUrl or a headerProvider");
      const b = await this.client.blockByHeight(h);
      return { header: rpcHeaderToHeader(b.header), hash: b.hash, txids: b.txs.map((t) => t.txid) };
    });
  }

  get tip(): VerifiedHeader | undefined { return this.chain[this.chain.length - 1]; }
  get chainwork(): bigint { return this.tip?.chainwork ?? 0n; }
  /** Whether every header back to genesis was verified (vs trusted from a checkpoint). */
  get fullyVerified(): boolean { return this.baseHeight === 0; }
  private at(height: number): VerifiedHeader | undefined { return this.chain[height - this.baseHeight]; }
  /** The chronological LWMA window (≤ LWMA_WINDOW headers) immediately preceding `height`. */
  private windowBefore(height: number): BlockHeader[] {
    const startIdx = Math.max(0, height - this.baseHeight - LWMA_WINDOW);
    const endIdx = height - this.baseHeight; // exclusive
    return this.chain.slice(startIdx, endIdx).map((c) => c.header);
  }
  /** Enforce a pinned checkpoint hash, if one is configured for this height (the only trust anchor). */
  private pinCheckpoint(height: number, hash: string): void {
    const cp = this.checkpoints[height];
    if (cp && cp.toLowerCase() !== hash.toLowerCase()) throw new Error(`checkpoint mismatch at ${height}`);
  }

  /** Sync + VERIFY headers [from..to] from genesis (or contiguous to the current tip). */
  async sync(to: number, from = this.baseHeight + this.chain.length): Promise<VerifiedHeader> {
    if (from !== this.baseHeight + this.chain.length) throw new Error(`non-contiguous sync: tip ${this.baseHeight + this.chain.length - 1}, asked from ${from}`);
    if (this.batch) {
      for (let h = from; h <= to; ) {
        const want = Math.min(512, to - h + 1);
        const rows = await this.batch(h, want);
        if (!rows.length) throw new Error(`batch provider returned no headers at ${h}`);
        for (const r of rows.slice(0, want)) { this.ingest(h, r.header, r.hash); h++; }
      }
    } else {
      for (let h = from; h <= to; h++) { const { header, hash } = await this.provider(h); this.ingest(h, header, hash); }
    }
    if (!this.tip) throw new Error("sync produced no tip");
    return this.tip;
  }

  /** Verify a single header at `height` and append it (full consensus checks). */
  ingest(height: number, header: BlockHeader, claimedHash?: string): VerifiedHeader {
    return this.append(height, header, claimedHash, false);
  }

  /** ingest, with `stored` choosing the clock bound of a stored header (checkTimeRules). */
  private append(height: number, header: BlockHeader, claimedHash: string | undefined, stored: boolean): VerifiedHeader {
    if (height !== this.baseHeight + this.chain.length) throw new Error(`out-of-order ingest at ${height} (tip ${this.baseHeight + this.chain.length - 1})`);
    const vh = this.verifyOne(height, header, this.windowBefore(height), this.at(height - 1), claimedHash, stored);
    this.chain.push(vh);
    return vh;
  }

  /** Whether `height` is under the rules of H. */
  private pqAt(height: number): boolean { return this.pqHeight !== null && height >= this.pqHeight; }

  /** From H a header's version is exactly HEADER_VERSION_PQ; before H it is not checked. */
  private checkVersion(height: number, header: BlockHeader): void {
    if (this.pqAt(height) && header.version !== HEADER_VERSION_PQ)
      throw new Error(`header version at ${height} is ${header.version}, and from the fork height ${this.pqHeight} it must be ${HEADER_VERSION_PQ}`);
  }

  /** Pure verification of one header against a window + parent (no mutation). */
  private verifyOne(height: number, header: BlockHeader, window: BlockHeader[], parent: VerifiedHeader | undefined, claimedHash?: string, stored = false): VerifiedHeader {
    const hashBytes = headerHashBytes(header);
    const hash = hx(hashBytes);
    if (claimedHash && claimedHash.toLowerCase() !== hash.toLowerCase()) throw new Error(`header hash mismatch at ${height}`);
    if (height === 0) {
      if (hash.toLowerCase() !== GENESIS_HASH.toLowerCase()) throw new Error(`foreign genesis: ${hash}`);
      if (header.bits !== INITIAL_BITS) throw new Error("genesis bits != INITIAL_BITS");
    } else {
      if (!parent) throw new Error(`no parent context for height ${height}`);
      if (header.prev.toLowerCase() !== parent.hash.toLowerCase()) throw new Error(`broken prev link at ${height}`);
      this.checkVersion(height, header);
      // Timestamp consensus rules: mirror chain/index.rs (min-spacing, MTP, future-drift). A branch timed slowly to steer
      // the LWMA difficulty down must then fork far enough back (README.md). Judged before bits and PoW; the node judges
      // the clock bound last, which names another first error for a header wrong in both but gives the same verdict.
      this.checkTimeRules(height, header, window, parent, stored);
      const exp = expectedBitsFromWindow(window, height);
      if (header.bits !== exp) throw new Error(`bad bits at ${height}: header ${header.bits.toString(16)} != LWMA ${exp.toString(16)}`);
    }
    if (!powOkMemo(hashBytes, header.bits)) throw new Error(`invalid PoW at ${height}`);
    this.pinCheckpoint(height, hash);
    return { height, hash, header, chainwork: satAddWork(parent?.chainwork ?? 0n, header.bits) };
  }

  /**
   * Timestamp consensus rules (H3), a faithful port of chain/index.rs + chain/time.rs:
   *   • min spacing:  time ≥ parent.time + MIN_BLOCK_SPACING_SECS
   *   • MTP:          time > median of the last MTP_WINDOW header times ending at parent (inclusive)
   *   • future drift: time ≤ now() + MAX_FUTURE_DRIFT_SECS   (wall-clock, as the node does); from H the bound is
   *                   MAX_FUTURE_DRIFT_SECS_PQ, and a time of exactly parent.time + MIN_BLOCK_SPACING_SECS passes
   *                   whatever the clock says. A `stored` header, checked when it was fresh, keeps MAX_FUTURE_DRIFT_SECS
   *                   at every height, with that exception from H, so a clock set back ten minutes does not fail a
   *                   restore.
   * `window` is the chronological run preceding `height`; its last element IS the parent, so its
   * tail of MTP_WINDOW headers is exactly the node's MTP walk. Without these, a branch's times could run ahead of the
   * clock; with them a branch timed at the LWMA's solvetime clamp, which lowers its difficulty, must fork far enough
   * back to stay within MAX_FUTURE_DRIFT_SECS (README.md).
   *
   * Edge (safe-direction): right after a checkpoint seed shorter than MTP_WINDOW, the available window
   * can be shorter than the node's full MTP walk (which would reach below baseHeight). A truncated
   * median over ascending times is ≥ the node's, so the `time > mtp` gate is only ever STRICTER here:
   * it can reject a header the node accepts, never accept one the node rejects. The standard API
   * (`syncFromCheckpoint`, context = LWMA_WINDOW = 45 ≥ MTP_WINDOW) always supplies a full window.
   */
  private checkTimeRules(height: number, header: BlockHeader, window: BlockHeader[], parent: VerifiedHeader, stored: boolean): void {
    const time = Number(header.time);
    const minAllowed = Number(parent.header.time) + MIN_BLOCK_SPACING_SECS;
    if (time < minAllowed) throw new Error(`time too early at ${height}: ${time} < parent+${MIN_BLOCK_SPACING_SECS} (${minAllowed})`);
    const recent = window.slice(Math.max(0, window.length - MTP_WINDOW)).map((h) => Number(h.time)).sort((a, b) => a - b);
    const mtp = recent.length ? recent[Math.floor(recent.length / 2)]! : 0;
    if (time <= mtp) throw new Error(`time <= MTP at ${height}: ${time} <= ${mtp}`);
    const pq = this.pqAt(height);
    const drift = pq && !stored ? MAX_FUTURE_DRIFT_SECS_PQ : MAX_FUTURE_DRIFT_SECS;
    const maxAllowed = Math.floor(Date.now() / 1000) + drift;
    if (time > maxAllowed && !(pq && time === minAllowed)) throw new Error(`time too far in future at ${height}: ${time} > now+${drift}`);
  }

  /**
   * Seed a TRUSTED, contiguous header run ending at a pinned checkpoint, so forward sync needs
   * only a small window, not a 27k-block genesis fetch. The seed is the trust anchor (PoW links
   * are still spot-checked, but seed bits aren't LWMA-re-derived; that's the explicit trade for
   * not syncing from genesis). chainwork becomes RELATIVE to the seed. `checkpointHash` MUST match
   * the last seeded header. That match is checked once, here: the seeded top is not pinned unless
   * `checkpoints` lists its height, so without that entry `tryReorg` replaces it with a branch forking
   * below it that carries more work than the chain it replaces.
   */
  seedTrusted(seed: { height: number; header: BlockHeader; hash?: string }[], checkpointHash: string): void {
    if (this.chain.length) throw new Error("seedTrusted must be called on a fresh client");
    if (!seed.length) throw new Error("empty seed");
    this.baseHeight = seed[0]!.height;
    let prevHash: string | null = null;
    for (let i = 0; i < seed.length; i++) {
      const s = seed[i]!;
      if (s.height !== this.baseHeight + i) throw new Error("seed not contiguous");
      const hashBytes = headerHashBytes(s.header);
      const hash = hx(hashBytes);
      if (s.hash && s.hash.toLowerCase() !== hash.toLowerCase()) throw new Error(`seed header hash mismatch at ${s.height}`);
      if (prevHash && s.header.prev.toLowerCase() !== prevHash.toLowerCase()) throw new Error(`seed prev link broken at ${s.height}`);
      this.checkVersion(s.height, s.header);
      // seed bits are trusted, but PoW must still hold (cheap, catches a garbage seed)
      if (!powOkMemo(hashBytes, s.header.bits)) throw new Error(`seed PoW invalid at ${s.height}`);
      this.pinCheckpoint(s.height, hash); // honour any pinned hash inside the seed window
      this.chain.push({ height: s.height, hash, header: s.header, chainwork: satAddWork(this.chain[i - 1]?.chainwork ?? 0n, s.header.bits), trusted: true });
      prevHash = hash;
    }
    if (this.tip!.hash.toLowerCase() !== checkpointHash.toLowerCase()) throw new Error(`checkpoint hash mismatch: seeded tip ${this.tip!.hash} != ${checkpointHash}`);
  }

  /** Fetch + seed the LWMA window ending at `checkpointHeight`, asserting its hash, then ready to sync forward. */
  async syncFromCheckpoint(checkpointHeight: number, checkpointHash: string, context = LWMA_WINDOW): Promise<void> {
    // Clamp the trusted seed span to one LWMA window: the forward sync only ever needs a full window
    // of context, and a smaller trusted prefix is strictly safer. Inert for existing callers (default
    // LWMA_WINDOW, and the offline test's LWMA_WINDOW - 1 both seed a full forward window).
    const ctx = Math.min(context, LWMA_WINDOW);
    const start = Math.max(0, checkpointHeight - ctx);
    let seed: { height: number; header: BlockHeader; hash: string }[] = [];
    // Prefer the batch source exactly like sync() does (Plan 56 A.3 finding 6: the common
    // cold-start path was paying the per-height full-block cost the batch hook exists to remove).
    // Same trust as the per-height provider: seedTrusted still checks PoW + prev links + pinned
    // checkpoints, and the final checkpoint-hash assert anchors the whole window.
    // Fail-SOFT on batch-source unavailability (Plan 57 R1): a configured-but-failing batch
    // source (origin outage, 429 storm, empty page) degrades the COLD START to the per-height
    // provider instead of hard-failing it. Only the FETCH is guarded: a tampered seed still
    // fails closed inside seedTrusted whichever source produced it, so the fallback trades zero
    // trust for availability. A partial batch window is discarded and re-fetched whole. Cost is
    // bounded to the pre-batch baseline (the per-height loop aborts on its FIRST failure, so a
    // total-origin outage costs one batch attempt plus one per-height attempt, then fails
    // closed). A batch-ONLY client (no per-height source) keeps the hard fail: surfacing the
    // real batch error beats a misleading "needs a client/baseUrl" from the default provider.
    if (this.batch) {
      try {
        for (let h = start; h <= checkpointHeight; ) {
          const want = Math.min(512, checkpointHeight - h + 1);
          const rows = await this.batch(h, want);
          if (!rows.length) throw new Error(`batch provider returned no headers at ${h}`);
          for (const r of rows.slice(0, want)) { seed.push({ height: h, header: r.header, hash: r.hash }); h++; }
        }
      } catch (e) {
        if (!this.hasHeaderSource) throw e;
        seed = [];
      }
    }
    if (!seed.length) {
      for (let h = start; h <= checkpointHeight; h++) { const { header, hash } = await this.provider(h); seed.push({ height: h, header, hash }); }
    }
    this.seedTrusted(seed, checkpointHash);
  }

  /**
   * Offer a competing branch (contiguous headers starting one above a common ancestor we hold).
   * Verifies it from the ancestor; if its cumulative chainwork EXCEEDS our current tip, we roll
   * back to the ancestor and adopt it (max-work rule). Otherwise we keep our chain.
   * A header of the branch at a height in `checkpoints` must match it, so a branch through a checkpoint
   * is refused. A branch that ends below a checkpoint never meets it and is adopted on work alone: a
   * reorg below a checkpoint needs more work than the whole chain it replaces, the blocks above the
   * checkpoint included. A seeded top not listed in `checkpoints` is no checkpoint here.
   */
  tryReorg(alt: { height: number; header: BlockHeader; hash?: string }[]): ReorgResult {
    if (!alt.length) return { adopted: false, reason: "empty branch" };
    const ancestorHeight = alt[0]!.height - 1;
    const ancestor = this.at(ancestorHeight);
    if (!ancestor) return { adopted: false, reason: `no common ancestor at ${ancestorHeight}` };
    // verify the alt branch off the ancestor, accumulating its own window
    const verified: VerifiedHeader[] = [];
    let prev = ancestor;
    const baseWindow = this.windowBefore(ancestorHeight + 1); // window for the first alt block
    const window = [...baseWindow];
    for (let i = 0; i < alt.length; i++) {
      const a = alt[i]!;
      if (a.height !== ancestorHeight + 1 + i) return { adopted: false, reason: "alt not contiguous" };
      let vh: VerifiedHeader;
      try { vh = this.verifyOne(a.height, a.header, window, prev, a.hash); }
      catch (e: any) { return { adopted: false, reason: `alt invalid at ${a.height}: ${e?.message}` }; }
      verified.push(vh); prev = vh;
      window.push(a.header); if (window.length > LWMA_WINDOW) window.shift();
    }
    const altTip = verified[verified.length - 1]!;
    if (altTip.chainwork <= this.chainwork) return { adopted: false, reason: `alt work ${altTip.chainwork} ≤ current ${this.chainwork}` };
    // adopt: truncate to ancestor, append the verified alt branch
    const rolledBack = (this.baseHeight + this.chain.length) - 1 - ancestorHeight;
    this.chain.length = ancestorHeight - this.baseHeight + 1;
    for (const v of verified) this.chain.push(v);
    return { adopted: true, rolledBack, newTip: altTip.height };
  }

  /**
   * Verify a tx's inclusion against a verified header, through the block bind (bind.ts): every txid re-derived
   * from its body, no repeated txid, the set hashing to the verified merkle root. On success it surfaces the
   * proven body (`tx`) and, for a Propose, its committed `appPayloadHash`, so a caller binds an offer to the
   * on-chain commitment rather than a served `/proposal`. The body's scriptSigs are not committed by the txid.
   */
  async verifyTxInclusion(txidHex: string): Promise<InclusionResult> {
    if (!this.client) return { trustLevel: "rpc-trusted", included: false, reason: "no client for proof fetch" };
    const t = await this.client.tx(txidHex);
    if (!t.ok || t.height == null) return { trustLevel: "rpc-trusted", included: false, reason: "tx not in a block (mempool/unknown)" };
    const height = t.height;
    let tipHeight = this.baseHeight + this.chain.length - 1;
    if (height < this.baseHeight) return { trustLevel: "rpc-trusted", included: false, reason: `tx below the synced base (${this.baseHeight})` };
    if (height > tipHeight) {
      const gap = height - tipHeight;
      if (gap > 256) return { trustLevel: "rpc-trusted", included: false, reason: `tx at ${height} is ${gap} blocks beyond tip; sync(${height}) first` };
      await this.sync(height);
      // sync() advanced the tip: recompute it, else `confirmations` below uses the STALE pre-sync
      // tip and under-reports (≤0) the depth of a tx that is actually at depth ≥1.
      tipHeight = this.baseHeight + this.chain.length - 1;
    }
    const verified = this.at(height);
    if (!verified) return { trustLevel: "rpc-trusted", included: false, reason: "could not verify the containing header" };
    const b = await this.client.blockByHeight(height);
    // Every txid is re-derived from its body, never the server-reported `.txid`, and the whole set must hash to
    // the verified root, so the body surfaced below is the committed one.
    const bound = bindBlockTxs(b.txs, verified, this.pqHeight);
    if (!bound.ok) return { trustLevel: "rpc-trusted", included: false, reason: bound.reason };
    const hit = bound.txs.find((t) => t.txid.toLowerCase() === txidHex.toLowerCase());
    if (!hit) return { trustLevel: "rpc-trusted", included: false, reason: "tx body not found in block (or re-derived txid mismatch)" };
    const provenTx = hit.json;
    const appPayloadHash = provenTx.app.type === "Propose" ? provenTx.app.payload_hash : undefined;
    return { trustLevel: "verified-inclusion", included: true, blockHeight: height, confirmations: tipHeight - height + 1, tx: provenTx, appPayloadHash };
  }

  /**
   * Balance for an address. HONEST: `rpc-trusted`; a header chain cannot prove an output is still
   * unspent (no UTXO commitment). A future Neutrino-style scan would yield `trustLevel:'scanned'`.
   */
  async balance(addr: string): Promise<{ confirmed: number; trustLevel: TrustLevel; note: string }> {
    if (!this.client) throw new Error("no client");
    const u = await this.client.utxos(addr);
    return { confirmed: u.confirmed_balance, trustLevel: "rpc-trusted", note: "balance is RPC-trusted; a header chain cannot prove non-spend (no UTXO commitment)" };
  }

  /**
   * Serialize the verified chain for persistence. A long-lived consumer (wallet, bridge differ)
   * snapshots on shutdown and `fromSnapshot`s on boot instead of re-fetching FULL BLOCK BODIES
   * for the whole window every restart (the default provider's per-header cost). Headers only:
   * tiny (≈100 bytes/height as JSON).
   */
  toSnapshot(): ChainSnapshot {
    return {
      v: 1, baseHeight: this.baseHeight,
      headers: this.chain.map((c) => ({ height: c.height, hash: c.hash, header: c.header, chainwork: c.chainwork.toString(), trusted: c.trusted ?? false })),
    };
  }

  /** Serialized records for heights [fromHeight .. tip], 84 bytes each; empty when fromHeight is above the tip. */
  toRecords(fromHeight: number): Uint8Array {
    if (!Number.isSafeInteger(fromHeight) || fromHeight < this.baseHeight) throw new Error(`toRecords: ${fromHeight} is below the held base ${this.baseHeight}`);
    const rows = this.chain.slice(fromHeight - this.baseHeight);
    const out = new Uint8Array(rows.length * HEADER_BYTES);
    rows.forEach((r, i) => out.set(serializeHeader(r.header), i * HEADER_BYTES));
    return out;
  }

  /**
   * Restore from a snapshot. The load RE-VERIFIES: hash recomputation, prev links, timestamp
   * rules, PoW on every header, AND `bits` re-derived from the LWMA window for every NON-trusted
   * (forward-synced) header, exactly as the live `sync`/`verifyOne` path accepted it. Only the
   * original seed window (`trusted`) skips the time/LWMA re-derivation, the same posture
   * `seedTrusted` allows for the checkpoint trade. A checkpoint-configured client additionally
   * refuses ANY snapshot, genesis-rooted included, unless a pinned checkpoint COVERS the whole
   * trusted seed prefix: `baseHeight + LWMA_WINDOW - 1 <= cp <= last` for some configured `cp`
   * (see the containment block for why, and for what it means for a genesis-rooted file).
   * Without that, a poisoned snapshot could place forged min-difficulty headers inside the
   * LWMA-skipping prefix and restore them as verified (grindable at POW_LIMIT). With it, a
   * localStorage-poisoned snapshot is REJECTED here, not restored as verified. chainwork is
   * recomputed, never read from the file.
   */
  /** Shared restore setup (containment + baseHeight normalisation) for fromSnapshot /
      fromSnapshotAsync: one copy, so the two entry points can never drift on the anchor rules. */
  private static prepareRestore(s: ChainSnapshot, opts: LightClientOptions): { lc: LightClient; baseHeight: number } {
    if (s.v !== 1 || !Array.isArray(s.headers) || !s.headers.length) throw new Error("bad snapshot");
    const lc = new LightClient(opts);
    // Anchor containment (C1). A restored `trusted` header skips the LWMA/time/bits re-derivation, so
    // the trusted seed prefix (the first LWMA_WINDOW headers, heights [baseHeight .. baseHeight +
    // LWMA_WINDOW - 1]) is accepted on PoW + prev-link alone. That is only SAFE when a pinned
    // checkpoint sits AT OR ABOVE the top of that prefix AND inside the snapshot: the checkpoint's
    // hash-pin forces its header real, and the backward prev-chain then forces every header at or below
    // it real, so no forged trusted header can hide in the prefix. Require exactly that: some configured
    // checkpoint `cp` with `baseHeight + LWMA_WINDOW - 1 <= cp <= last`.
    //   - Honest wallet snapshots seed baseHeight = CP - LWMA_WINDOW (syncFromCheckpoint), so
    //     baseHeight + LWMA_WINDOW - 1 = CP - 1 <= CP: accepted, zero false-reject.
    //   - The prior check only required `baseHeight <= cp <= last`, which left a poisoning BAND
    //     (baseHeight in [cp - LWMA_WINDOW + 1 .. cp]) where forged min-difficulty headers ABOVE the
    //     checkpoint fell inside the trusted-skip prefix and restored as verified (H1, PoC-confirmed).
    //     The `+ LWMA_WINDOW - 1` term closes that band.
    // MF-02: genesis-rooted snapshots (baseHeight 0) are NOT exempt. They used to be, via a
    // `&& s.baseHeight > 0` clause, which left their trusted-skip prefix unguarded. Containment now
    // applies whenever checkpoints are configured, so a genesis-rooted file must ALSO span a configured
    // checkpoint. That is deliberately fail-closed, and it does refuse one honest shape: a genesis-rooted
    // file whose span stops below the lowest configured checkpoint (say a 51-header file on a client
    // pinning CP 29960) is now rejected where it previously restored. No producer in this stack emits a
    // baseHeight-0 snapshot, so the refusal is inert in practice, and the trusted-skip hole it closes is
    // real. On rejection the caller discards the snapshot and cold-starts via syncFromCheckpoint.
    //
    // MF-01: baseHeight and every header height arrive as UNTYPED JSON. Normalise ONCE to a
    // non-negative safe integer and use the local everywhere below, so no guard can be satisfied by
    // a value (null, false) that numeric-coerces to 0 for arithmetic while failing both > 0 and === 0.
    const baseHeight = Number(s.baseHeight);
    if (!Number.isSafeInteger(baseHeight) || baseHeight < 0) throw new Error(`snapshot bad baseHeight: ${baseHeight}`);
    const pinnedHeights = Object.keys(lc.checkpoints).map(Number);
    // MF-02: the containment anchor applies whenever checkpoints are configured (the `> 0` clause is
    // gone), so a genesis-rooted file is subject to it too. Belt and braces: `fullWindowAvailable` below
    // is unconditionally true at baseHeight 0, so every genesis-rooted header is LWMA re-derived and the
    // attacker-controllable `trusted` flag cannot skip anything. Live producers seed baseHeight > 0
    // (wallet CP 29960, swapguard CP 38142) so the widening is inert for them.
    if (pinnedHeights.length) {
      const last = baseHeight + s.headers.length - 1;
      const anchored = pinnedHeights.some((cp) => baseHeight + LWMA_WINDOW - 1 <= cp && cp <= last);
      if (!anchored) {
        throw new Error(`snapshot not anchored: no checkpoint in [${baseHeight + LWMA_WINDOW - 1}..${last}] to cover the trusted seed prefix`);
      }
    }
    lc.baseHeight = baseHeight;
    return { lc, baseHeight };
  }

  /** The per-header restore step, shared VERBATIM by fromSnapshot (sync) and fromSnapshotAsync
      (chunked): a second verifier copy could drift (S5-a). Carries (prevHash, work) across. */
  private static restoreOne(lc: LightClient, baseHeight: number, e: ChainSnapshot["headers"][number], i: number, prevHash: string | null, work: bigint): { prevHash: string; work: bigint } {
    const height = Number(e.height); // MF-01: normalise the untyped per-header height once
    if (!Number.isSafeInteger(height) || height < 0) throw new Error(`snapshot bad height at index ${i}: ${height}`);
    if (height !== baseHeight + i) throw new Error(`snapshot not contiguous at ${height}`);
    const hashBytes = headerHashBytes(e.header);
    const hash = hx(hashBytes);
    if (hash.toLowerCase() !== e.hash.toLowerCase()) throw new Error(`snapshot hash mismatch at ${height}`);
    // A genesis-rooted snapshot MUST start at the real genesis (H4): otherwise a poisoned file could
    // present a fabricated low-difficulty "genesis" and a forged forward chain.
    if (i === 0 && baseHeight === 0) {
      if (hash.toLowerCase() !== GENESIS_HASH.toLowerCase()) throw new Error(`snapshot foreign genesis: ${hash}`);
      if (e.header.bits !== INITIAL_BITS) throw new Error("snapshot genesis bits != INITIAL_BITS");
    }
    if (prevHash && e.header.prev.toLowerCase() !== prevHash) throw new Error(`snapshot prev link broken at ${height}`);
    lc.checkVersion(height, e.header);
    // Timestamp + LWMA rules must be re-derived for every header whose FULL preceding window is
    // present in the snapshot, REGARDLESS of the attacker-controllable `trusted` flag (H4).
    // Trust-skip is honoured ONLY for the genuine seed prefix (the first LWMA_WINDOW headers,
    // whose window extends below baseHeight and so cannot be re-derived), exactly the run
    // seedTrusted legitimately trusts. Check order mirrors verifyOne (time, then bits, then PoW;
    // the node judges the clock bound last, with the same verdict). The H3 time rules are deterministic for min-spacing/MTP and the
    // wall-clock future-drift bound only loosens as time passes, so an honestly-synced snapshot
    // fails on restore only when the clock is set back more than MAX_FUTURE_DRIFT_SECS behind a stored
    // header (test/records.test.ts), the stored bound at every height; the caller then cold-starts.
    // MF-02: a genesis-rooted snapshot (baseHeight 0) carries NO genuine trusted seed prefix, so
    // every header must be LWMA re-derived regardless of the attacker-controllable `trusted` flag.
    const fullWindowAvailable = baseHeight === 0 || height - baseHeight >= LWMA_WINDOW;
    if (height > 0 && (!e.trusted || fullWindowAvailable)) {
      const window = lc.windowBefore(height);
      const parent = lc.chain[i - 1];
      if (parent) lc.checkTimeRules(height, e.header, window, parent, true);
      const exp = expectedBitsFromWindow(window, height);
      if (e.header.bits !== exp) throw new Error(`snapshot bad bits at ${height}: ${e.header.bits.toString(16)} != LWMA ${exp.toString(16)}`);
    }
    if (!powOkMemo(hashBytes, e.header.bits)) throw new Error(`snapshot PoW invalid at ${height}`);
    lc.pinCheckpoint(height, hash); // the baked checkpoint hash is the one true anchor
    work = satAddWork(work, e.header.bits);
    lc.chain.push({ height, hash, header: e.header, chainwork: work, ...(e.trusted ? { trusted: true } : {}) });
    return { prevHash: hash.toLowerCase(), work };
  }

  static fromSnapshot(s: ChainSnapshot, opts: LightClientOptions = {}): LightClient {
    const { lc, baseHeight } = LightClient.prepareRestore(s, opts);
    let prevHash: string | null = null, work = 0n;
    for (let i = 0; i < s.headers.length; i++) {
      const r = LightClient.restoreOne(lc, baseHeight, s.headers[i]!, i, prevHash, work);
      prevHash = r.prevHash; work = r.work;
    }
    return lc;
  }

  /** S5-a (register Phase 4, 2026-09-12): the CHUNKED async restore, the IDENTICAL per-header
      verification (restoreOne, shared with the sync path), but yields to the event loop every
      `chunk` headers so a long snapshot restore doesn't freeze the MV3 UI thread on slow hardware.
      The consumer view stays atomic: the wallet holds the PROMISE (`_spvSrc`) and only the resolved
      client is ever read. The checkpoint is NEVER bumped and the rejection semantics are unchanged
      (a hostile snapshot is still refused whole; the throw just happens at a later await). */
  static async fromSnapshotAsync(s: ChainSnapshot, opts: LightClientOptions = {}, chunk = 2000): Promise<LightClient> {
    const { lc, baseHeight } = LightClient.prepareRestore(s, opts);
    let prevHash: string | null = null, work = 0n;
    for (let i = 0; i < s.headers.length; i++) {
      const r = LightClient.restoreOne(lc, baseHeight, s.headers[i]!, i, prevHash, work);
      prevHash = r.prevHash; work = r.work;
      if (i % chunk === chunk - 1) await new Promise((res) => setTimeout(res, 0));
    }
    return lc;
  }

  /**
   * Builds a client from stored records contiguous from `firstHeight`. Records up to `anchorHeight`
   * (LWMA_WINDOW or LWMA_WINDOW + 1 of them, a full window for the first ingest) go through `seedTrusted` against `opts.checkpoints[anchorHeight]`,
   * which must be configured; a seed failure throws. Records above go through `ingest` (the wall-clock
   * drift bound included), and the first that fails stops the restore: the client keeps the records
   * below it and `failed` names it. `at.stored: true` says the records were verified when fresh (a
   * wallet's own store): their clock bound is then the stored one of checkTimeRules, MAX_FUTURE_DRIFT_SECS
   * at every height; without it, records at or above H are held to the bound of a fresh header.
   */
  static async fromRecords(records: Uint8Array, at: { firstHeight: number; anchorHeight: number; stored?: boolean }, opts: LightClientOptions = {}, yieldEvery = 512): Promise<RecordsRestore> {
    const n = recordCount(records);
    const { firstHeight, anchorHeight } = at;
    const seedLen = anchorHeight - firstHeight + 1;
    if (!Number.isSafeInteger(firstHeight) || firstHeight < 0 || !Number.isSafeInteger(anchorHeight) || seedLen > n || seedLen < LWMA_WINDOW || seedLen > LWMA_WINDOW + 1) {
      throw new Error(`fromRecords: the seed from ${firstHeight} to anchor ${anchorHeight} must be ${LWMA_WINDOW} or ${LWMA_WINDOW + 1} of the ${n} records`);
    }
    if (!Number.isSafeInteger(yieldEvery) || yieldEvery < 1) throw new Error(`fromRecords: yieldEvery must be a positive integer, got ${yieldEvery}`);
    const lc = new LightClient(opts);
    const anchorHash = lc.checkpoints[anchorHeight];
    if (!anchorHash) throw new Error(`fromRecords: no checkpoint configured at anchor ${anchorHeight}`);
    const rec = (i: number) => deserializeHeader(records.subarray(i * HEADER_BYTES, (i + 1) * HEADER_BYTES));
    lc.seedTrusted(Array.from({ length: seedLen }, (_, i) => ({ height: firstHeight + i, header: rec(i) })), anchorHash);
    const { yieldTask, close } = taskYielder();
    try {
      for (let i = seedLen; i < n; i++) {
        try { lc.append(firstHeight + i, rec(i), undefined, at.stored === true); }
        catch (e) { return { client: lc, failed: { height: firstHeight + i, reason: e instanceof Error ? e.message : String(e) } }; }
        if ((i - seedLen) % yieldEvery === yieldEvery - 1) await yieldTask();
      }
    } finally {
      close();
    }
    return { client: lc };
  }
}

export interface ChainSnapshot {
  v: 1; baseHeight: number;
  headers: { height: number; hash: string; header: BlockHeader; chainwork: string; trusted: boolean }[];
}

export { CsdClient, rpcHeaderToHeader } from "@inversealtruism/csd-client";
export type { RpcTxJson };
