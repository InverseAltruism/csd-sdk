// CairnX pure deterministic resolver (CONVENTION.md). (events, tipHeight) → CairnXState.
// No I/O, no clocks, no randomness, no float math on values: two resolvers fed the same chain
// prefix MUST produce byte-identical canonical state: that determinism IS the trust model. This is
// GUARDED (not merely asserted) by the JS⇄Python differential in conformance/: the raw regex-vs-regex
// check, the full parse gate, the nprofile cross-lang + constant-PARITY check, and the resolve fuzz,
// each byte-identical or the build fails.
//
// v1.1 adds: names (commit-reveal back-dated registrar + transfer + set + name offers) and
// protocol fees (deploy / name-reg / trade-taker) enforced by same-tx outputs to the treasury.
import { PQ_HEIGHT, isPqHeight } from "@inversealtruism/csd-codec";
import { decidesState } from "./codes.js";
import { explainRecord } from "./records.js";
import {
  CONVENTION_MIN_FEE_ATTEST, CONVENTION_MIN_FEE_PROPOSE, TREASURY_ADDR, V15_HEIGHT, V19_HEIGHT, V25_HEIGHT, V29_HEIGHT, beforeActivation, epochOf, isChainHeight, isFee,
  type BalanceState, type BidState, type CairnXState, type ChainEvent, type NameState, type OfferState,
  type TokenState,
} from "./types.js";
import { applyAttest } from "./resolve/attest.js";
import { createContext, ptAmt, type ResolveCtx } from "./resolve/context.js";
import { createStore, type StoreOptions } from "./resolve/store.js";
import { applyBid, applyFclaim, applyOcancel, applyOffer } from "./resolve/market.js";
import {
  applyName, applyNcommit, applyNfinalize, applyNprofile, applyNrenew, applyNset, applyNxfer, lapsed, paidThrough,
} from "./resolve/names.js";
import { applyDeploy, applyMint, applyTmeta, applyTransfer } from "./resolve/tokens.js";

export { ptAmt };

// Ordinal (code-unit) string comparison: the ONLY comparator allowed anywhere in the resolver.
// localeCompare is ICU-collation-dependent and therefore non-reproducible across runtimes; a
// third-party (Rust/Go/…) resolver must be able to match byte-for-byte from plain byte order.
const ord = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** An event's id (CONVENTION §33.4): a Propose's id, an Attest's transaction id. */
export function eventId(e: ChainEvent): string {
  return e.kind === "propose" ? e.id : e.txid;
}

/** The apply order of CONVENTION §3 and §33.3, the comparator resolve() sorts its events with: height, a block's
 *  Proposes before its Attests, position, then the ordinal order of the id. Negative when `a` applies before `b`, zero
 *  when all four keys are equal (the same event, or a repeated one, which a stable sort keeps in input order).
 *  Defined for events the rule of §33 builds: a kind of "propose" or "attest", integer height and position, a string id.
 *  Outside that domain the result is unspecified: a NaN key compares as equal. */
export function applyOrder(a: ChainEvent, b: ChainEvent): number {
  return a.height - b.height || Number(a.kind === "attest") - Number(b.kind === "attest") || a.pos - b.pos ||
    ord(eventId(a), eventId(b));
}

/** What a reader tells resolve() beside the events. */
export interface ResolveOptions {
  /** H, the chain's fork height: below it every node refuses a Propose or an Attest under the convention's minimum, so
   *  an event without a fee is taken there; at or above it such an event is not decided (CONVENTION §42). csd-codec
   *  PQ_HEIGHT when omitted; null, never reached, while no node release names it. */
  pqHeight?: number | null;
  /** What resolve() does with an event at or above H that carries no fee. "undecided" (the default): it throws
   *  FeeUnknownError, as for every such event. "by-rule": the event is folded under every other rule of its record; where
   *  those refuse it the replay goes on, where they would apply it resolve() throws FeeUnknownError("absent") naming the
   *  first in apply order (CONVENTION §42, "A reader that has not read a fee"). A fee that is present is taken as before. */
  unreadFee?: "undecided" | "by-rule";
}

/** Thrown by resolve() and the replay context, before the event changes anything, on an event whose fee it cannot take
 *  (CONVENTION §42): "absent", no fee at or above H; "malformed", a fee that is not a decimal string of a u64. The
 *  record is neither void nor applied: the caller reads its fee again. */
export class FeeUnknownError extends Error {
  readonly reason: "absent" | "malformed";
  readonly id: string;
  readonly height: number;
  constructor(reason: "absent" | "malformed", id: string, height: number) {
    super(`the fee of ${id} at height ${height} is ${reason === "absent" ? "absent at or above H" : "not a decimal u64"}: the record is not decided`);
    this.name = "FeeUnknownError";
    this.reason = reason;
    this.id = id;
    this.height = height;
  }
}

/** H as a reader gives it (ResolveOptions.pqHeight), csd-codec PQ_HEIGHT when omitted; throws on anything else than
 *  null or a height above 0. */
export const pqHeightOf = (opts: ResolveOptions): number | null => checkedPqHeight(opts.pqHeight === undefined ? PQ_HEIGHT : opts.pqHeight);

const checkedPqHeight = (h: unknown): number | null => {
  if (!isPqHeight(h)) throw new Error(`resolve: pqHeight ${String(h)} is neither null nor a height above 0`);
  return h;
};

/** ResolveOptions.unreadFee as a reader gives it, "undecided" when omitted; throws on any other value. */
export const unreadFeeOf = (opts: ResolveOptions): "undecided" | "by-rule" => {
  const u = opts.unreadFee ?? "undecided";
  if (u !== "undecided" && u !== "by-rule") throw new Error(`resolve: unreadFee ${String(u)} is neither "undecided" nor "by-rule"`);
  return u;
};

/** CONVENTION §42 on the fee given for a record of `kind` at `height`: "below" under the minimum of its kind (Propose,
 *  else Attest); "absent" (no fee at or above H) or "malformed" (not a decimal u64), deciding nothing; null when not void.
 *  H has no default: null or a safe integer above 0, else this throws, as resolve() checks it. */
export function feeVerdict(fee: unknown, kind: ChainEvent["kind"], height: number, pqHeight: number | null): "below" | "absent" | "malformed" | null {
  checkedPqHeight(pqHeight);
  if (fee === undefined) return pqHeight === null || height < pqHeight ? null : "absent";
  if (!isFee(fee)) return "malformed";
  return BigInt(fee) < (kind === "propose" ? CONVENTION_MIN_FEE_PROPOSE : CONVENTION_MIN_FEE_ATTEST) ? "below" : null;
}

/** Whether the event's transaction paid under the convention's minimum (CONVENTION §42), which makes its record void.
 *  Throws FeeUnknownError on a fee it cannot take. Reads the event only. */
export function feeBelowMinimum(ev: ChainEvent, pqHeight: number | null): boolean {
  const v = feeVerdict(ev.fee, ev.kind, ev.height, pqHeight);
  if (v === "absent" || v === "malformed") throw new FeeUnknownError(v, String(eventId(ev)), ev.height);
  return v === "below";
}

export function resolve(events: ChainEvent[], tipHeight: number, opts: ResolveOptions = {}): CairnXState {
  return replay(events, tipHeight, { pqHeight: opts.pqHeight, unreadFee: opts.unreadFee });
}

/** resolve() with the options of its private indexes (src/resolve/store.ts): check mode, which runs the plain walks
 *  beside every indexed read, and the visit counters. For the tests and the seal; the package root does not export it. */
export function replay(events: ChainEvent[], tipHeight: number, opts: StoreOptions & ResolveOptions = {}): CairnXState {
  if (unreadFeeOf(opts) === "by-rule") {
    const { state, deciding } = replayUnread(events, tipHeight, opts);
    const first = deciding[0];
    if (first) throw new FeeUnknownError("absent", eventId(first), first.height);
    return state;
  }
  const fold = createFold(opts);
  for (const e of [...events].sort(applyOrder)) fold.apply(e);
  return fold.finish(tipHeight);
}

// Whether the fold reads the event, before its fee: neither a repeat at V29 or above of an id `seen` holds nor below
// activation.
const reads = (ev: ChainEvent, seen: (id: string) => boolean): boolean =>
  !(ev.height >= V29_HEIGHT && seen(eventId(ev))) && !beforeActivation(ev.height);

/** The replay with each event at or above H that the fold reads and that carries no fee taken at its kind's minimum (a
 *  repeat the fold drops is not taken), and those of them whose
 *  log entry decides state (decidesState, src/codes.ts), in apply order. Where `deciding` is empty, `state` equals the
 *  replay with every fee read on the canonical surface, `recaptures` and `fclaims` (test/unreadfee.test.ts); its log
 *  gives such an event its rule's refusal where the replay with its fee may write FEE_BELOW_MINIMUM. */
export function replayUnread(events: readonly ChainEvent[], tipHeight: number, opts: StoreOptions & ResolveOptions = {}): { state: CairnXState; deciding: ChainEvent[] } {
  const pqHeight = pqHeightOf(opts);
  const unread: ChainEvent[] = [], seen = new Set<string>();
  const taken = [...events].sort(applyOrder).map((e) => {
    if (!reads(e, (id) => seen.has(id))) return e;   // the fold drops it before its fee, so it decides nothing
    if (e.height >= V29_HEIGHT) seen.add(eventId(e));
    if (feeVerdict(e.fee, e.kind, e.height, pqHeight) !== "absent") return e;
    const atMinimum = { ...e, fee: String(e.kind === "propose" ? CONVENTION_MIN_FEE_PROPOSE : CONVENTION_MIN_FEE_ATTEST) };
    unread.push(atMinimum);
    return atMinimum;
  });
  const fold = createFold(opts);   // taken is in apply order already: the fold and the walk above share one order
  for (const e of taken) fold.apply(e);
  const state = fold.finish(tipHeight);
  const decided = new Set(state.events.filter(decidesState).map((e) => e.id));
  return { state, deciding: unread.filter((e) => decided.has(eventId(e))) };
}

// The replay as a fold over events in apply order. apply() takes one event: the V29 drop, the flush of the previous
// block's deferred cancels when the height changes, the sweep at the event's height, its handler. finish() is the end,
// the only step that reads the tip: the last flush, the closing sweep at tipHeight + 1 and the materialized state.
// Exported to replay-context.ts, which drives the same fold between tips; the package root does not export it.
export function createFold(opts: StoreOptions & ResolveOptions = {}) {
  // v2.9 (§32, V29 / REBIND M4): drop a DUPLICATED event before apply. The ordering step above sorts but never
  // de-dupes, so a double-fed transaction (an overlapping scanner page: cairnx/src/scan.ts pushes pages verbatim)
  // applies twice and double-credits o.paid / o.delivered on the partial-fill path. A transaction has ONE identity
  // (a propose's id / an attest's txid), so a duplicate is the SAME id/txid appearing twice; the first in consensus
  // order is kept, the rest dropped. GATED on the event's OWN height (>= V29): below the gate NOTHING is dropped, so
  // every pre-V29 replay (incl. every pinned vector and the live tip) is byte-identical, and a duplicate pair shares
  // one txid == one block, so both copies always land on the SAME side of the gate. Still moves canonical state (a
  // duplicated feed no longer double-applies), so it rides the SAME gate as M5. The cairnx-service-side de-dup on
  // the attestation pull (scan.ts) is a separate, un-gated defensive change; only this resolve() half is gated.
  const seenIds = new Set<string>();
  const pqHeight = pqHeightOf(opts);
  const store = createStore(opts);
  const c = createContext(store);
  const { refused, sweepExpired } = c;
  let pendingBlock = -1;
  const applyPendingCancels = () => { for (const f of c.pendingCancels) f(); c.pendingCancels = []; };
  // The sweep's batches at due heights are proven for heights a chain produces: each event's height and the tip a safe
  // integer. Inside that domain being due only grows with height, so the batches give the state of one batch per sweep;
  // the first height outside it ends them before any sweep reads it; from then on every sweep is the batch 0.2.8 runs.
  const inDomain = (height: unknown): void => { if (!isChainHeight(height)) store.endSplit(); };

  const apply = (ev: ChainEvent): void => {
    inDomain(ev.height);
    if (!reads(ev, (id) => seenIds.has(id))) return;
    // The fee is taken before anything changes, so an event whose fee is unknown leaves the fold as it was (§42).
    const belowMinimum = feeBelowMinimum(ev, pqHeight);
    if (ev.height >= V29_HEIGHT) seenIds.add(eventId(ev));
    if (ev.height !== pendingBlock) { applyPendingCancels(); pendingBlock = ev.height; }
    sweepExpired(ev.height);
    store.verify(ev.height);
    if (belowMinimum) { refused(ev, eventId(ev), ev.kind, "FEE_BELOW_MINIMUM", `paid ${ev.fee} under the convention's minimum`); return; }
    const feeToTreasury = ev.kind === "propose" ? ptAmt((ev.paidTo ?? {})[TREASURY_ADDR]) : 0n;

    if (ev.kind === "propose") {
      const parsed = explainRecord(ev.uri, ev.payloadHash);
      if (!parsed.ok) { refused(ev, ev.id, "invalid", parsed.code, "unparseable/non-canonical record"); return; }
      const rec = parsed.record;
      const who = ev.proposer.toLowerCase();
      switch (rec.t) {
        case "deploy": applyDeploy(c, ev, rec, who, feeToTreasury); break;
        case "mint": applyMint(c, ev, rec, who); break;
        case "transfer": applyTransfer(c, ev, rec, who); break;
        case "tmeta": applyTmeta(c, ev, rec, who); break;
        case "ncommit": applyNcommit(c, ev, rec); break;
        case "name": applyName(c, ev, rec, who, feeToTreasury); break;
        case "nfinalize": applyNfinalize(c, ev, rec, who, feeToTreasury); break;
        case "nxfer": applyNxfer(c, ev, rec, who); break;
        case "nset": applyNset(c, ev, rec, who); break;
        case "nprofile": applyNprofile(c, ev, rec, who); break;
        case "nrenew": applyNrenew(c, ev, rec, who, feeToTreasury); break;
        case "offer": applyOffer(c, ev, rec, who); break;
        case "bid": applyBid(c, ev, rec, who); break;
        case "ocancel": applyOcancel(c, ev, rec, who); break;
        case "fclaim": applyFclaim(c, ev, rec, who); break;
      }
    } else {
      applyAttest(c, ev);
    }
  };

  const finish = (tipHeight: number): CairnXState => {
    applyPendingCancels();   // flush the final block's deferred cancels before the closing sweep
    // Closing sweep at tipHeight + 1 (NOT tipHeight): materialized state must reflect everything expired AS OF
    // the tip, and an offer whose effExpiry epoch == epochOf(tip) is expired at the FIRST height of the next
    // epoch. Using tip+1 makes the materialized view agree with the event side (a fill submitted at tip+1 would
    // be rejected). Mirrored in cairnx_ref.py (sweep_expired(tip_height + 1)); pinned by the vectors.
    inDomain(tipHeight);
    sweepExpired(tipHeight + 1);
    store.verify(tipHeight + 1, true);
    return materialize(c, tipHeight);
  };

  // Throws what apply() would throw on the fees of these events, given in apply order next, and changes nothing.
  const checkFees = (evs: readonly ChainEvent[]): void => {
    const batch = new Set<string>();
    for (const ev of evs) {
      if (!reads(ev, (id) => seenIds.has(id) || batch.has(id))) continue;
      if (ev.height >= V29_HEIGHT) batch.add(eventId(ev));
      feeBelowMinimum(ev, pqHeight);
    }
  };
  return { apply, finish, checkFees };
}

function materialize(c: ResolveCtx, tipHeight: number): CairnXState {
  const { tokens, balances, names, recaptures, offers, bids, fclaims, log } = c;
  // ── materialize canonical state (sorted; values as decimal strings) ──
  const tokensOut: Record<string, TokenState> = {};
  for (const [t, tok] of [...tokens.entries()].sort(([a], [b]) => ord(a, b))) tokensOut[t] = { ...tok.meta, minted: tok.minted.toString() };
  const balancesOut: Record<string, Record<string, BalanceState>> = {};
  for (const [t, m] of [...balances.entries()].sort(([a], [b]) => ord(a, b))) {
    const inner: Record<string, BalanceState> = {};
    for (const [a, b] of [...m.entries()].sort(([x], [y]) => ord(x, y))) {
      if (b.available === 0n && b.locked === 0n) continue;
      inner[a] = { available: b.available.toString(), locked: b.locked.toString() };
    }
    if (Object.keys(inner).length) balancesOut[t] = inner;
  }
  const namesOut: Record<string, NameState> = {};
  const tipV15 = tipHeight >= V15_HEIGHT;
  const tipV19 = tipHeight >= V19_HEIGHT;
  const tipV25 = tipHeight >= V25_HEIGHT;
  const tipEpoch = epochOf(tipHeight);
  for (const [nm, n] of [...names.entries()].sort(([a], [b]) => ord(a, b))) {
    if (tipV25 && n.pending) {
      // v2.5 reservation: a minimal shape (no addr/viaFill/profile/lease: it holds none yet). The closing sweep
      // drops any reservation past finalizeBy, so a materialized `pending` name is always still finalizable
      // (finalizeBy > tipHeight). Emitted only at v2.5+ tips, so every pre-v2.5 canonical hash is byte-identical.
      namesOut[nm] = { name: nm, owner: n.owner, claimId: n.id, height: n.height, effectiveHeight: n.effHeight, locked: n.locked, pending: true as const, finalizeBy: n.finalizeBy! };
      continue;
    }
    namesOut[nm] = { name: nm, owner: n.owner, claimId: n.id, height: n.height, effectiveHeight: n.effHeight, locked: n.locked, ...(n.addr ? { addr: n.addr } : {}), ...(n.viaFill ? { viaFill: true as const } : {}),
      // v1.9 profile materialized at v1.9+ tips ONLY (the apply is also gated) → every pre-v1.9 canonical
      // hash stays byte-identical; absent when empty/unset.
      ...(tipV19 && n.profile ? { profile: n.profile } : {}),
      // lease fields exist only at v1.5+ tips so every pre-v1.5 canonical hash stays pinned
      ...(tipV15 ? { paidThroughEpoch: paidThrough(n), ...(lapsed(n, tipEpoch) ? { expired: true as const } : {}) } : {}) };
  }
  const offersOut: Record<string, OfferState> = {};
  for (const [id, o] of [...offers.entries()].sort(([a], [b]) => ord(a, b))) offersOut[id] = o;
  const bidsOut: Record<string, BidState> = {};
  for (const [id, b] of [...bids.entries()].sort(([a], [b2]) => ord(a, b2))) bidsOut[id] = b;
  // v2.6: the recapture reservations are a DIAGNOSTIC surface (like `events`): EXCLUDED from canonicalState
  // (see below), so zero fork surface. The cairnx service exposes it so a wallet/UI can confirm it is still the
  // current recapture winner BEFORE spending the premium at nfinalize (a finalize by a reserver who was
  // displaced in the reserve->freeze window would burn the premium; this lets the client refuse that).
  const recapturesOut: Record<string, { owner: string; effectiveHeight: number; finalizeBy: number }> = {};
  for (const [nm, r] of [...recaptures.entries()].sort(([a], [b]) => ord(a, b))) recapturesOut[nm] = { owner: r.owner, effectiveHeight: r.effHeight, finalizeBy: r.finalizeBy };

  // v2.8: materialize the GRANTED fclaims (drop the `granted` flag; denials live only in the events log for the
  // money-safety audit). Sorted by txid for determinism. Diagnostic surface, EXCLUDED from canonicalState, so
  // every pre-V28 replay hash is byte-identical (no grants exist below the gate).
  const fclaimsOut: Record<string, { offer: string; proposer: string; expiresEpoch: number; height: number }> = {};
  for (const [txid, fc] of [...fclaims.entries()].sort(([a], [b]) => ord(a, b))) if (fc.granted) fclaimsOut[txid] = { offer: fc.offer, proposer: fc.proposer, expiresEpoch: fc.expiresEpoch, height: fc.height };
  return { tipHeight, tokens: tokensOut, balances: balancesOut, names: namesOut, offers: offersOut, bids: bidsOut, recaptures: recapturesOut, fclaims: fclaimsOut, events: log, feesPaid: c.feesPaid.toString() };
}

/** Canonical serialization of state (FORMAT 2): byte-identical across honest resolvers.
 *  The canonical surface is the DATA ONLY: {tipHeight, tokens, balances, names, offers, bids,
 *  feesPaid}. The applied-event log is deliberately EXCLUDED: its free-text reason strings are
 *  implementation diagnostics, and making them normative would force every third-party resolver
 *  to reproduce English prose byte-for-byte. (Format 1, pre-2026-06-12, included the log and
 *  sorted with localeCompare; pinned format-1 hashes live in test/vectors/replay-hashes.json
 *  history.) Keys sort in ordinal (code-unit) order at every depth. */
export function canonicalState(s: CairnXState): string {
  const sortKeys = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sortKeys);
    if (v && typeof v === "object") {
      return Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => ord(a, b)).map(([k, x]) => [k, sortKeys(x)]));
    }
    return v;
  };
  // `events`, `recaptures`, and `fclaims` are diagnostic surfaces, NOT canonical (recaptures + fclaims are
  // internal + wallet/UI-facing only). Excluding them keeps the hash byte-identical to history and to any
  // resolver that omits them; every pre-V28 replay hash is unchanged (no pre-V28 offer carries claimTxid).
  const { events: _events, recaptures: _recaptures, fclaims: _fclaims, ...data } = s;
  return JSON.stringify(sortKeys(data));
}
