// v2.8 fclaim (§31) B4 EXIT-CRITERION test for verifyfill.ts (the shared client-side fill-SPV surface, the
// fail-closed FUND boundary). A synthetic in-memory FillSpvIo (PoW/merkle-proof pre-satisfied, like the
// namespv test injection) drives the pure surface with no chain. The HARD gate: a FORGED-CANCEL-HOLDER
// (a hold routed to someone else / a cancelled offer) AND a DENIED-FCLAIM fill (a fclaim on a taken offer a
// lying resolver calls "granted") BOTH get safe:false, and EACH guard is MUTATION-VERIFIED ONCE (the guard
// is physically removed from the source, the same forgery is re-run, and it then PASSES, proving the guard
// is the sole rejecter). Also: honest fills pass (no false refusal), a below-depth fill refuses, cancels are
// caught, the A1 merkle bind fails closed, and the GAP_NEEDED epoch-boundary arithmetic is pinned.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import {
  deploy, mint, offer, fclaim, nameClaim, nameRegFee, previewFill, requiredClaimDepth, requiredFillOutputs, resolve,
  verifyFillSpv, replayLiveHold, GAP_NEEDED, MAX_SCAN, FCLAIM_MAX_HOLD_SPAN,
  bindOfferTerms, provenOfferTerms, bindProvenOffer, feeBpsAt, unsafeMintProvenOfferTerms, provenOfferRefusal, parseRecord,
  V28_HEIGHT, EPOCH_LEN, FCLAIM_MAX_EPOCH_AHEAD, CLAIM_COOLDOWN_BLOCKS, MAX_ACTIVE_CLAIMS,
  ACTIVATION_HEIGHT, V11_HEIGHT, V16_HEIGHT, FEE_BPS, FEE_BPS_V16,
  TREASURY_ADDR, DEPLOY_FEE, SCORE_FILL, SCORE_CANCEL, FILL_TIP_MARGIN, epochOf, fclaimHoldEnd,
} from "../src/index.js";
import type { ChainEvent, ProvenEvent, ProvenPropose, FillSpvIo } from "../src/index.js";

let pass = 0;
const ok = (cond: boolean, name: string) => { assert.ok(cond, name); pass++; };
// wrapper that injects the (required) cap count; the honest scenarios have 0 other live holds.
const vfs = (oid: string, fc: string, me: string, io: FillSpvIo, opts: { myLiveHoldsAtGrant?: number; pay?: bigint | string | number; sums?: Record<string, bigint | string | number>; pqHeight?: number | null; unreadFee?: "undecided" | "by-rule" } = {}) =>
  verifyFillSpv(oid, fc, me, io, { myLiveHoldsAtGrant: 0, ...opts });

const A = "0x" + "a1".repeat(20), B = "0x" + "b2".repeat(20), C = "0x" + "c3".repeat(20);
const OID = "0x" + "0f".repeat(32);
const id = (n: string) => "0x" + n.repeat(32);
const H0 = V28_HEIGHT; // 100_000

const PE = (i: string, built: { uri: string; payloadHash: string }, height: number, proposer: string, expiresEpoch: number, pos = 0, paidTo: Record<string, string> = {}): ChainEvent =>
  ({ kind: "propose", id: i, proposer, uri: built.uri, payloadHash: built.payloadHash, expiresEpoch, height, pos, paidTo });
const AE = (txid: string, proposalId: string, attester: string, height: number, paidTo: Record<string, string>, score = SCORE_FILL, confidence = 0, pos = 0): ChainEvent =>
  ({ kind: "attest", txid, proposalId, attester, score, confidence, height, pos, paidTo });

// base backing: A deploys+mints AAA and posts an OPEN CSD-priced offer (10 AAA for 5 CSD to A).
const base: ChainEvent[] = [
  PE(id("01"), deploy({ ticker: "AAA", decimals: 0, supply: "1000", mint: "issuer" }), H0, A, 9e9, 0, { [TREASURY_ADDR]: String(DEPLOY_FEE) }),
  PE(id("02"), mint({ ticker: "AAA", amount: "1000" }), H0 + 1, A, 9e9),
  PE(OID, offer({ give: { ticker: "AAA", amount: "10" }, want: { value: "500000000", payto: A } }), H0 + 2, A, 9e9),
];

// The synthetic seam: PoW/merkle already satisfied. depth = tip - height + 1 (the verified burial). A lying
// hint list can only ADD ids; here we surface the full event set + tip so the pure surface does the rest.
const idOf = (e: ChainEvent) => (e.kind === "propose" ? e.id : e.txid).toLowerCase();
function makeIo(events: ChainEvent[], tip: number): FillSpvIo {
  return {
    async tip() { return tip; },
    async offerEventIds() { return events.map(idOf); },
    async provenEvent(x: string) {
      const e = events.find((y) => idOf(y) === String(x).toLowerCase());
      return e ? ({ ...e, depth: tip - e.height + 1 } as ProvenEvent) : null;
    },
  };
}

// ── GAP_NEEDED symbolic + epoch-boundary arithmetic (FUND-SAFETY, not latency) ──
ok(GAP_NEEDED === EPOCH_LEN * (FCLAIM_MAX_EPOCH_AHEAD + 1) - 1 + CLAIM_COOLDOWN_BLOCKS, "GAP_NEEDED matches the symbolic form");
ok(GAP_NEEDED === 104, `GAP_NEEDED = 30*(2+1)-1+15 = 104 (got ${GAP_NEEDED})`);
ok(MAX_SCAN === GAP_NEEDED + EPOCH_LEN, "MAX_SCAN rounds GAP_NEEDED up by a full-epoch cushion");
// epoch-boundary: a grant at the FIRST block of an epoch with ee = epochOf(h)+2 holds the LONGEST.
const firstOfEpoch = epochOf(H0) * EPOCH_LEN;      // the exact first block of H0's epoch
const eeMax = epochOf(firstOfEpoch) + FCLAIM_MAX_EPOCH_AHEAD;
const holdEndMax = fclaimHoldEnd(eeMax);
ok(holdEndMax === firstOfEpoch + EPOCH_LEN * (FCLAIM_MAX_EPOCH_AHEAD + 1) - 1, "holdEnd(first-of-epoch, ee+2) = h + 89 (the 90-block inclusive span)");
ok(holdEndMax - firstOfEpoch === 89, "the max hold spans exactly 89 blocks past the grant (inclusive last minable height)");
ok(FCLAIM_MAX_HOLD_SPAN === holdEndMax - firstOfEpoch, "FCLAIM_MAX_HOLD_SPAN is that span");
// the deepest prior grant that still denies (via cooldown) a fclaim at h_fc sits at h_fc - GAP_NEEDED.

// ── 1. HONEST fill PASSES (no false refusal) ──
const E = epochOf(H0 + 3) + 2;
const fcTx = id("f1");
const grant = PE(fcTx, fclaim({ offer: OID }), H0 + 3, B, E);
const holdEnd = fclaimHoldEnd(E);
{
  const tip = holdEnd - 5;                          // within the hold, offer + fclaim well buried
  const v = await vfs(OID, fcTx, B, makeIo([...base, grant], tip));
  ok(v.safe === true, `honest fclaim fill is ACCEPTED (${v.reason})`);
}

// ── 1b. A proven event whose fee the replay cannot take (CONVENTION §42) is refused, not thrown; the same events
//        with their fees read are accepted ──
{
  const tip = holdEnd - 5;
  const withFee = (e: ChainEvent, fee: unknown) => ({ ...e, fee }) as ChainEvent;
  const v = await vfs(OID, fcTx, B, makeIo([...base, withFee(grant, "0x17d7840")], tip));
  ok(v.safe === false && /fee of a proven event is unknown \(malformed\)/.test(v.reason), `a proven event with a malformed fee is REFUSED, not thrown (${v.reason})`);
  const paid = [...base.map((e) => withFee(e, "25000000")), withFee(grant, "25000000")];
  const h = await vfs(OID, fcTx, B, makeIo(paid, tip));
  ok(h.safe === true, `the same fill with every event's fee read at the minimum is ACCEPTED (${h.reason})`);
}

// ── 1c. H as the caller gives it (opts.pqHeight): from H an event without a fee leaves the hold undecided and the
//        verdict refuses; with its fee read it is accepted; below H, with H null and with H omitted every verdict is
//        the one of the call without it ──
{
  const tip = holdEnd - 5, H = grant.height;   // the offer below H, the fclaim at H
  const fee = (e: ChainEvent) => ({ ...e, fee: "25000000" }) as ChainEvent;
  const noFee = await vfs(OID, fcTx, B, makeIo([...base, grant], tip), { pqHeight: H });
  ok(noFee.safe === false && /fee of a proven event is unknown \(absent\)/.test(noFee.reason),
    `from H an fclaim without a fee is REFUSED: resolve() does not decide its hold (${noFee.reason})`);
  const paid = await vfs(OID, fcTx, B, makeIo([...base, fee(grant)], tip), { pqHeight: H });
  ok(paid.safe === true, `from H the same fclaim with its fee read at the minimum is ACCEPTED (${paid.reason})`);
  const short = await vfs(OID, fcTx, B, makeIo([...base, { ...grant, fee: "24999999" } as ChainEvent], tip), { pqHeight: H });
  ok(short.safe === false && /not the live granted hold/.test(short.reason), `from H an fclaim one unit under the minimum is void and REFUSED (${short.reason})`);
  // A hold that crosses H: the grant below H, an Attest on the offer at H (the seller's cancel while the hold is live,
  // which the hold freezes), so every event the verdict reads is judged at its own height.
  const frozenCancel = AE(id("c1"), OID, A, H0 + 4, {}, SCORE_CANCEL), crossing = [...base, grant, frozenCancel];
  ok(resolve(crossing, tip).offers[OID]!.status === "open" && (await vfs(OID, fcTx, B, makeIo(crossing, tip))).safe,
    "sanity: below H the frozen cancel leaves the hold live and the fill safe");
  const crossNoFee = await vfs(OID, fcTx, B, makeIo(crossing, tip), { pqHeight: H0 + 4 });
  ok(crossNoFee.safe === false && /fee of a proven event is unknown \(absent\)/.test(crossNoFee.reason),
    `grant below H, an Attest at H without a fee: REFUSED (${crossNoFee.reason})`);
  const crossPaid = await vfs(OID, fcTx, B, makeIo([...base, grant, { ...frozenCancel, fee: "5000000" } as ChainEvent], tip), { pqHeight: H0 + 4 });
  ok(crossPaid.safe === true, `grant below H, the same Attest with its fee read at the minimum: ACCEPTED (${crossPaid.reason})`);
  // the verdicts of the call shapes the clients send today, on fills safe and refused, with each value of H below the events
  // cancelled: the seller cancels while no hold is live, then my fclaim; without the cancel the same fill is safe
  const Ec = epochOf(H0 + 4) + 2, fcx = id("fd"), gx = PE(fcx, fclaim({ offer: OID }), H0 + 4, B, Ec), tipX = fclaimHoldEnd(Ec) - 5;
  const cancelled = [...base, AE(id("2c"), OID, A, H0 + 3, {}, SCORE_CANCEL), gx];
  ok(resolve(cancelled, tipX).offers[OID]!.status === "cancelled" && !(await vfs(OID, fcx, B, makeIo(cancelled, tipX))).safe &&
    (await vfs(OID, fcx, B, makeIo([...base, gx], tipX))).safe, "sanity: the cancel alone makes that fill not safe: the offer is cancelled, the verdict without H refuses");
  const cases: [string, string, ChainEvent[], number][] = [
    ["honest", fcTx, [...base, grant], tip], ["below depth", fcTx, [...base, grant], H0 + 4], ["near the deadline", fcTx, [...base, grant], holdEnd - 2],
    ["cancelled", fcx, cancelled, tipX],
  ];
  for (const [what, fc, evs, t] of cases) {
    const before = JSON.stringify(await vfs(OID, fc, B, makeIo(evs, t)));
    for (const pqHeight of [null, t + 1, 1_000_000_000]) {
      ok(JSON.stringify(await vfs(OID, fc, B, makeIo(evs, t), { pqHeight })) === before, `${what}: H ${pqHeight} gives the verdict of the call without H (${before})`);
    }
  }
  for (const bad of [0, -1, 1.5, Number.NaN, "100000" as unknown as number]) {
    const v = await vfs(OID, fcTx, B, makeIo([...base, fee(grant)], tip), { pqHeight: bad });
    ok(v.safe === false && /invalid pqHeight/.test(v.reason), `a pqHeight of ${String(bad)} is REFUSED, not thrown (${v.reason})`);
  }
}

// ── 2. BELOW-DEPTH fill REFUSES (not-yet-buried) ──
{
  const tip = H0 + 4;                              // fclaim mined at H0+3 -> depth 2 < requiredClaimDepth
  const v = await vfs(OID, fcTx, B, makeIo([...base, grant], tip));
  ok(v.safe === false && /buried/.test(v.reason), `below-depth fill is REFUSED (${v.reason})`);
}

// ── 3. EXIT CRITERION A - DENIED-FCLAIM (fclaim on a taken offer, lying resolver asserts granted) ──
// B holds fc1 (granted); B posts fc2 while fc1's hold is live -> the resolver DENIES fc2 ("already claimed").
// A lying resolver aliases fc2 as granted. Filling fc2 would attest an L0-valid but DELIVERY-LESS target.
const fc1 = id("fa"), fc2 = id("fb");
const g1 = PE(fc1, fclaim({ offer: OID }), H0 + 3, B, E);
const g2 = PE(fc2, fclaim({ offer: OID }), H0 + 5, B, E);   // DENIED: fc1 hold still live
const deniedEvents: ChainEvent[] = [...base, g1, g2];
const tipDenied = holdEnd - 5;                              // within fc1's hold; fc2 well buried
{
  // sanity: the resolver really denies fc2 (fc1 remains the routing target)
  const st = resolve(deniedEvents, tipDenied);
  ok(st.fclaims[fc1] !== undefined && st.fclaims[fc2] === undefined && st.offers[OID]!.claimTxid === fc1,
    "sanity: fc2 is DENIED (fc1 stays the live routing target)");
  const v = await vfs(OID, fc2, B, makeIo(deniedEvents, tipDenied));
  ok(v.safe === false, `EXIT-A: denied-fclaim fill is REFUSED (${v.reason})`);
}

// ── 4. EXIT CRITERION B - FORGED-CANCEL-HOLDER (me is not the holder) ──
// C holds a valid fclaim fcC; B forges holdership and tries to fill fcC. The resolver would reject the
// payment (who !== claimedBy), burning it.
const fcC = id("fc");
const gC = PE(fcC, fclaim({ offer: OID }), H0 + 3, C, E);
const holderEvents: ChainEvent[] = [...base, gC];
const tipHolder = holdEnd - 5;
{
  const st = resolve(holderEvents, tipHolder);
  ok(st.offers[OID]!.claimedBy === C && st.offers[OID]!.claimTxid === fcC, "sanity: C is the live holder of fcC");
  const v = await vfs(OID, fcC, B, makeIo(holderEvents, tipHolder));
  ok(v.safe === false, `EXIT-B: forged-cancel-holder (me is not the holder) is REFUSED (${v.reason})`);
}

// ── 5. cancels are CAUGHT: a hold that lapsed then the offer was cancelled ──
{
  const Ex = epochOf(H0 + 3);                       // minimal hold, lapses fast
  const fcx = id("fd");
  const gx = PE(fcx, fclaim({ offer: OID }), H0 + 3, B, Ex);
  const holdEndX = fclaimHoldEnd(Ex);
  const cancel = AE(id("2c"), OID, A, holdEndX + 2, {}, SCORE_CANCEL);   // after the hold lapsed -> not frozen
  const tipCancel = holdEndX + 5;
  const st = resolve([...base, gx, cancel], tipCancel);
  ok(st.offers[OID]!.status === "cancelled", "sanity: the offer is cancelled after the hold lapsed");
  const v = await vfs(OID, fcx, B, makeIo([...base, gx, cancel], tipCancel));
  ok(v.safe === false, `cancelled offer is CAUGHT by the grant replay (${v.reason})`);
}

// ── 6. A1 merkle bind fails CLOSED: a tampered offer body (payloadHash mismatch) ──
{
  const tip = holdEnd - 5;
  const io = makeIo([...base, grant], tip);
  const tampered: FillSpvIo = {
    tip: io.tip,
    offerEventIds: io.offerEventIds,
    async provenEvent(x: string) {
      const e = await io.provenEvent(x);
      if (e && e.kind === "propose" && e.id.toLowerCase() === OID.toLowerCase()) return { ...e, payloadHash: id("de") };
      return e;
    },
  };
  const v = await vfs(OID, fcTx, B, tampered);
  ok(v.safe === false && /bind/.test(v.reason), `A1 bind fails CLOSED on a tampered offer body (${v.reason})`);
}

// ── 7. seam cannot prove the offer -> fail CLOSED ──
{
  const blind: FillSpvIo = { async tip() { return holdEnd - 5; }, async offerEventIds() { return []; }, async provenEvent() { return null; } };
  const v = await vfs(OID, fcTx, B, blind);
  ok(v.safe === false && /merkle-proven/.test(v.reason), `unprovable offer fails CLOSED (${v.reason})`);
}

// ── 7b. every ENUMERATED event must be proven: a seller cancel that the seam enumerates but fails to prove
//    (a throw, a null, or another event under its id) must not drop out of the replay. Without it the fclaim
//    mined after the cancel replays as granted and the fill would pay a cancelled offer. ──
{
  const cancelId = id("3c");
  const cancel = AE(cancelId, OID, A, H0 + 3, {}, SCORE_CANCEL);
  const fcAfter = id("f3");
  const gAfter = PE(fcAfter, fclaim({ offer: OID }), H0 + 4, B, epochOf(H0 + 4) + 2);
  const evs = [...base, cancel, gAfter];
  const tip = fclaimHoldEnd(epochOf(H0 + 4) + 2) - 5;
  const st = resolve(evs, tip);
  ok(st.offers[OID]!.status === "cancelled" && st.fclaims[fcAfter] === undefined, "sanity: the cancel denies the later fclaim");
  const honest = makeIo(evs, tip);
  ok((await vfs(OID, fcAfter, B, honest)).safe === false, "every event proven: the fill is refused by the replay");
  const withCancel = (prove: (e: ProvenEvent | null) => Promise<ProvenEvent | null>): FillSpvIo => ({
    tip: honest.tip, offerEventIds: honest.offerEventIds,
    async provenEvent(x: string) { const e = await honest.provenEvent(x); return x.toLowerCase() === cancelId ? prove(e) : e; },
  });
  const fclaimEv = await honest.provenEvent(fcAfter);
  for (const [label, io] of [
    ["the cancel's proof throws", withCancel(async () => { throw new Error("block fetch failed"); })],
    ["the cancel's proof is empty", withCancel(async () => null)],
    ["another event comes back under the cancel's id", withCancel(async () => fclaimEv)],
  ] as const) {
    const v = await vfs(OID, fcAfter, B, io);
    ok(v.safe === false && /could not be merkle-proven/.test(v.reason), `${label}: refused (${v.reason})`);
  }
}

// ── 8. earlier FILL-BASIS burial is ENFORCED (the partial tail-flip bound) ──
{
  const POID = id("0e");
  const pOffer = PE(POID, offer({ give: { ticker: "AAA", amount: "10" }, want: { value: "500000000", payto: A }, min: "100000000" }), H0 + 2, A, 9e9);
  const pBase: ChainEvent[] = [base[0]!, base[1]!, pOffer];
  const Ep = epochOf(H0 + 3) + 2;
  const pFc = id("f5");
  const pGrant = PE(pFc, fclaim({ offer: POID }), H0 + 3, B, Ep);
  const pOfferState = resolve([...pBase, pGrant], H0 + 5).offers[POID]!;
  const outs = Object.fromEntries(requiredFillOutputs(pOfferState, "200000000")!.map((o) => [o.to, String(o.value)]));
  const priorFill = AE(id("3f"), pFc, B, H0 + 6, outs, SCORE_FILL);     // an earlier partial fill (fill-basis)
  const holdEndP = fclaimHoldEnd(Ep);
  // shallow fill-basis: offer + fclaim buried, but the earlier partial fill (H0+6) is NOT
  {
    const tip = H0 + 7;                            // priorFill depth = 2 < need; offer/fclaim depth >= need
    const v = await vfs(POID, pFc, B, makeIo([...pBase, pGrant, priorFill], tip));
    ok(v.safe === false && /fill-basis/.test(v.reason), `shallow earlier fill-basis is REFUSED (${v.reason})`);
    const upper = await vfs(POID, pFc, "0x" + B.slice(2).toUpperCase(), makeIo([...pBase, pGrant, priorFill], tip));
    ok(upper.safe === false && /fill-basis/.test(upper.reason), `the same with me in upper-case hex: the buyer's own shallow fill is still REFUSED (${upper.reason})`);
  }
  // once the fill-basis is buried too, the tail fill is accepted (no false refusal). tip = holdEnd - 5 sits
  // clear of the FILL_TIP_MARGIN deadline cushion (widened 2->4 in Plan 70 R2 L1), so this exercises the DEPTH
  // gate (the property under test), not the deadline; holdEnd - 3 would now trip the wider cushion.
  {
    const tip = holdEndP - 5;
    const v = await vfs(POID, pFc, B, makeIo([...pBase, pGrant, priorFill], tip));
    ok(v.safe === true, `buried earlier fill-basis -> tail fill ACCEPTED (${v.reason})`);
  }
}

// ── 8b. another address's score-100 attests on the lane, shallower than the claim depth, do not hold the buyer back:
//        after the buyer's grant the rules refuse them on every chain that holds it. The buyer's own stay gated (8). ──
const strangerAttests = (() => {
  const tip = holdEnd - 5;
  const pay = { [A]: "500000000", [TREASURY_ADDR]: "7500000" };
  const strangerFc = PE(id("5c"), fclaim({ offer: OID }), tip - 2, C, epochOf(tip - 2) + 1);
  return {
    tip, strangerFc,
    onOffer: AE(id("5a"), OID, C, tip - 1, pay),          // names the offer while a reservation is set
    onMine: AE(id("5b"), fcTx, C, tip, pay),              // names the buyer's reservation, not its holder
    onTheirs: AE(id("5d"), id("5c"), C, tip - 1, pay),    // names a reservation the live hold denied
  };
})();
{
  const { tip, strangerFc, onOffer, onMine, onTheirs } = strangerAttests;
  const all = [...base, grant, strangerFc, onOffer, onMine, onTheirs];
  const codes = Object.fromEntries(resolve(all, tip).events.map((e) => [e.id, e.code]));
  ok(codes[id("5c")] === "CLAIM_HOLD_LIVE" && codes[id("5a")] === "FILL_WRONG_TARGET" && codes[id("5b")] === "FILL_NO_LIVE_CLAIM"
    && codes[id("5d")] === "FILL_FCLAIM_NOT_CURRENT", `sanity: the rules refuse each of the stranger's records (${JSON.stringify(codes)})`);
  for (const [what, evs] of [["on the offer", [onOffer]], ["on my reservation", [onMine]], ["on a denied reservation", [strangerFc, onTheirs]],
    ["all of them", [strangerFc, onOffer, onMine, onTheirs]]] as const) {
    const v = await vfs(OID, fcTx, B, makeIo([...base, grant, ...evs], tip));
    ok(v.safe === true, `a stranger's shallow score-100 attest ${what} leaves the honest buy ACCEPTED (${v.reason})`);
  }
}

// ── 8c. unreadFee "by-rule" from H (CONVENTION §42): the strangers' records the rules refuse need no fee, every record
//        the rules apply does, and a record under the minimum still voids ──
{
  const H = grant.height, fee = (e: ChainEvent, f = e.kind === "propose" ? "25000000" : "5000000") => ({ ...e, fee: f }) as ChainEvent;
  const byRule = { pqHeight: H, unreadFee: "by-rule" } as const;
  const { tip, strangerFc, onOffer, onMine, onTheirs } = strangerAttests;
  const lane = [...base, fee(grant), strangerFc, onOffer, onMine, onTheirs];
  const strict = await vfs(OID, fcTx, B, makeIo(lane, tip), { pqHeight: H });
  ok(strict.safe === false && /fee of a proven event is unknown \(absent\)/.test(strict.reason), `the strangers' records without fees: the default refuses (${strict.reason})`);
  const v = await vfs(OID, fcTx, B, makeIo(lane, tip), byRule);
  ok(v.safe === true, `the strangers' records without fees: by-rule ACCEPTS, the rules refuse each of them (${v.reason})`);
  const mine = await vfs(OID, fcTx, B, makeIo([...base, grant, strangerFc, onOffer, onMine, onTheirs], tip), byRule);
  ok(mine.safe === false && /fee of a proven event is unknown \(absent\)/.test(mine.reason), `my own reservation without its fee: by-rule REFUSES, its record applies (${mine.reason})`);
  ok((await vfs(OID, fcTx, B, makeIo([...base, fee(grant)], tip), byRule)).safe === true, "the honest buy with every fee read: by-rule ACCEPTS");

  // a stranger's reservation before mine: at the minimum it holds the offer and mine is denied, under it it is void,
  // and without its fee it decides, so by-rule refuses
  const Ecf = epochOf(H) + 2, cFc = PE(id("6c"), fclaim({ offer: OID }), H, C, Ecf);
  const Emy = epochOf(H + 2) + 2, myFc = id("6b"), myGrant = fee(PE(myFc, fclaim({ offer: OID }), H + 2, B, Emy)), tipMy = fclaimHoldEnd(Emy) - 5;
  const withC = (c: ChainEvent) => makeIo([...base, c, myGrant], tipMy);
  const held = await vfs(OID, myFc, B, withC(fee(cFc)), byRule);
  ok(held.safe === false && /not the live granted hold/.test(held.reason), `a stranger's earlier reservation at the minimum holds the offer: REFUSED (${held.reason})`);
  ok((await vfs(OID, myFc, B, withC(fee(cFc, "24999999")), byRule)).safe === true, "the same reservation one unit under the minimum is void: ACCEPTED");
  const unknown = await vfs(OID, myFc, B, withC(cFc), byRule);
  ok(unknown.safe === false && /fee of a proven event is unknown \(absent\)/.test(unknown.reason), `the same reservation without its fee decides: by-rule REFUSES (${unknown.reason})`);

  // the seller's cancel before my reservation: at the minimum it cancels the offer, under it it is void
  const cancel = AE(id("6d"), OID, A, H, {}, SCORE_CANCEL);
  const withCancel = (c: ChainEvent) => makeIo([...base, c, myGrant], tipMy);
  ok((await vfs(OID, myFc, B, withCancel(fee(cancel)), byRule)).safe === false, "the seller's cancel at the minimum cancels the offer: REFUSED");
  ok((await vfs(OID, myFc, B, withCancel(fee(cancel, "4999999")), byRule)).safe === true, "the seller's cancel one unit under the minimum is void: ACCEPTED");
  const cancelUnread = await vfs(OID, myFc, B, withCancel(cancel), byRule);
  ok(cancelUnread.safe === false && /fee of a proven event is unknown \(absent\)/.test(cancelUnread.reason), `the seller's cancel without its fee decides: by-rule REFUSES (${cancelUnread.reason})`);
  const badOpt = await vfs(OID, fcTx, B, makeIo([...base, grant], tip), { unreadFee: "byrule" as never });
  ok(badOpt.safe === false && /invalid unreadFee/.test(badOpt.reason), `an unreadFee other than the two is REFUSED, not thrown (${badOpt.reason})`);
}

// ── 9. replayLiveHold surfaces the grant/hold outcome directly (unit) ──
{
  const proven: ProvenEvent[] = [...base, grant].map((e) => ({ ...e, depth: 50 } as ProvenEvent));
  const r = replayLiveHold(proven, OID, fcTx, B, holdEnd - 5);
  ok(r.granted && r.routed && r.heldByMe, "replayLiveHold: honest grant is granted + routed + heldByMe");
  const rNotMine = replayLiveHold(proven, OID, fcTx, C, holdEnd - 5);
  ok(rNotMine.granted && rNotMine.routed && !rNotMine.heldByMe, "replayLiveHold: not-the-holder is granted+routed but NOT heldByMe");
}

// ── 10. MUTATION VERIFICATION: remove each exit guard from the SOURCE and confirm the forgery then PASSES ──
const here = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(here, "..", "src", "verifyfill.ts");
async function withGuardRemoved<T>(marker: string, run: (mod: typeof import("../src/verifyfill.js")) => Promise<T>): Promise<T> {
  const src = readFileSync(SRC, "utf8");
  const lines = src.split("\n");
  const kept = lines.filter((l) => !l.includes(marker));
  assert.equal(kept.length, lines.length - 1, `mutation marker ${marker} must match exactly one line`);
  const tmp = path.join(here, "..", "src", `__mutant_${marker}_${Date.now()}.ts`);
  writeFileSync(tmp, kept.join("\n"));
  try {
    const mod = await import(pathToFileURL(tmp).href);
    return await run(mod as typeof import("../src/verifyfill.js"));
  } finally { unlinkSync(tmp); }
}

// Guard R removed -> the DENIED-FCLAIM forgery must PASS (proves Guard R is the sole rejecter of it).
const mutR = await withGuardRemoved("MUTATE_GUARD_R", async (mod) =>
  mod.verifyFillSpv(OID, fc2, B, makeIo(deniedEvents, tipDenied), { myLiveHoldsAtGrant: 0 }));
ok(mutR.safe === true, `MUTATION[Guard R removed]: denied-fclaim forgery now PASSES (safe:${mutR.safe}) -> Guard R is the sole rejecter`);

// Guard H removed -> the FORGED-CANCEL-HOLDER forgery must PASS (proves Guard H is the sole rejecter of it).
const mutH = await withGuardRemoved("MUTATE_GUARD_H", async (mod) =>
  mod.verifyFillSpv(OID, fcC, B, makeIo(holderEvents, tipHolder), { myLiveHoldsAtGrant: 0 }));
ok(mutH.safe === true, `MUTATION[Guard H removed]: forged-cancel-holder forgery now PASSES (safe:${mutH.safe}) -> Guard H is the sole rejecter`);

// ── 11. Cross-offer MAX_ACTIVE_CLAIMS cap (adversarial Finding 1): the lane replay under-counts the cap, so
//    the caller MUST assert its other-offer live-hold count; >= MAX_ACTIVE_CLAIMS means the resolver DENIED it.
{
  const tip = holdEnd - 5, io = makeIo([...base, grant], tip);
  const vCap = await verifyFillSpv(OID, fcTx, B, io, { myLiveHoldsAtGrant: MAX_ACTIVE_CLAIMS });
  ok(vCap.safe === false && /cap/.test(vCap.reason), `cap: >= MAX_ACTIVE_CLAIMS other holds is REFUSED (${vCap.reason})`);
  const vUnder = await verifyFillSpv(OID, fcTx, B, io, { myLiveHoldsAtGrant: MAX_ACTIVE_CLAIMS - 1 });
  ok(vUnder.safe === true, `cap: under the cap is ACCEPTED (${vUnder.reason})`);
  const vBad = await verifyFillSpv(OID, fcTx, B, io, { myLiveHoldsAtGrant: -1 });
  ok(vBad.safe === false && /cap/.test(vBad.reason), `cap: an invalid/unasserted count fails CLOSED (${vBad.reason})`);
}

// Cap guard removed -> an AT-CAP fill must PASS (proves the cap guard is the sole rejecter, like Guards R/H).
const mutCap = await withGuardRemoved("MUTATE_GUARD_CAP", async (mod) =>
  mod.verifyFillSpv(OID, fcTx, B, makeIo([...base, grant], holdEnd - 5), { myLiveHoldsAtGrant: MAX_ACTIVE_CLAIMS }));
ok(mutCap.safe === true, `MUTATION[cap guard removed]: at-cap fill now PASSES (safe:${mutCap.safe}) -> the cap guard is the sole rejecter`);

// ── 12. NaN depth from an off-contract seam must fail CLOSED at the depth gate (the `!(x >= need)` inversion;
//    a plain `x < need` slips a NaN through since NaN < need is false) ──
{
  const tip = holdEnd - 5;
  const honest = makeIo([...base, grant], tip);
  const nanIo: FillSpvIo = {
    tip: honest.tip,
    offerEventIds: honest.offerEventIds,
    async provenEvent(x: string) {
      const e = await honest.provenEvent(x);
      if (e && (e.kind === "propose" ? e.id : e.txid).toLowerCase() === fcTx.toLowerCase())
        return { ...e, depth: NaN as unknown as number };
      return e;
    },
  };
  const v = await verifyFillSpv(OID, fcTx, B, nanIo, { myLiveHoldsAtGrant: 0 });
  ok(v.safe === false && /buried/.test(v.reason), `NaN depth fails CLOSED at the depth gate (${v.reason})`);
}

// ── 10. bindOfferTerms / provenOfferTerms / bindProvenOffer / feeBpsAt (Plan 70 R2: the single-sourced
// fill-boundary TERM bind that replaces the three R1 hand-copies). Pin the exact mismatch verdict the seams
// rely on so a future edit here reds the corpus AND these units. ──
{
  ok(feeBpsAt(V11_HEIGHT - 1) === 0, "feeBpsAt below V11 = 0");
  ok(feeBpsAt(V11_HEIGHT) === FEE_BPS && feeBpsAt(V16_HEIGHT - 1) === FEE_BPS, "feeBpsAt in [V11,V16) = FEE_BPS (100)");
  ok(feeBpsAt(V16_HEIGHT) === FEE_BPS_V16, "feeBpsAt at/above V16 = FEE_BPS_V16 (150)");

  const H = H0 + 2;                       // a >= V16 creation height (feeBps 150)
  const t = provenOfferTerms({ v: 1, t: "offer", give: { ticker: "AAA", amount: "10" }, want: { value: "500000000", payto: A } } as never, H);
  ok(t.height === H && t.feeBps === 150 && t.value === "500000000" && t.min === undefined && t.taker === undefined && t.bid === undefined,
    "provenOfferTerms derives {height, feeBps=150, value, no min/taker/bid} from a whole-fill CSD offer");

  // the honest served offer matches every proven field -> NO mismatch (no false refuse)
  const served = { height: H, feeBps: 150, give: { ticker: "AAA", amount: "10" }, want: { value: "500000000" }, taker: undefined, bid: undefined, min: undefined };
  ok(bindOfferTerms(served, t) === false, "bindOfferTerms: honest served offer == proven terms -> no mismatch");
  // each single-field lie flips to mismatch (true)
  ok(bindOfferTerms({ ...served, height: H + 1 }, t) === true, "bindOfferTerms: wrong height -> mismatch");
  ok(bindOfferTerms({ ...served, feeBps: 0 }, t) === true, "bindOfferTerms: deflated feeBps -> mismatch");
  ok(bindOfferTerms({ ...served, want: { value: "1" } }, t) === true, "bindOfferTerms: wrong value -> mismatch");
  ok(bindOfferTerms({ ...served, taker: C }, t) === true, "bindOfferTerms: spurious taker -> mismatch");
  ok(bindOfferTerms({ ...served, bid: id("bb") }, t) === true, "bindOfferTerms: spurious bid -> mismatch");
  ok(bindOfferTerms({ ...served, min: "1" }, t) === true, "bindOfferTerms: spurious min added to a whole-fill offer -> mismatch (rebate-drop burn averted)");
  // a genuine partial offer: presence must match AND value must match
  const tPartial = provenOfferTerms({ v: 1, t: "offer", give: { ticker: "AAA", amount: "10" }, want: { value: "500000000", payto: A }, min: "100000000" } as never, H);
  ok(bindOfferTerms({ ...served, min: "100000000" }, tPartial) === false, "bindOfferTerms: matching min -> no mismatch");
  ok(bindOfferTerms({ ...served, min: "1" }, tPartial) === true, "bindOfferTerms: deflated min -> mismatch");
  ok(bindOfferTerms({ ...served, min: undefined }, tPartial) === true, "bindOfferTerms: absent served min vs proven partial -> mismatch");
  // taker/bid are case-insensitive and undefined/null == "" (no false refuse on case or nullish)
  ok(bindOfferTerms({ ...served, taker: null }, t) === false, "bindOfferTerms: served taker null == proven undefined");

  // bindProvenOffer derives {payto, seller, terms} from a merkle-proven offer event; payto defaults to the
  // author when the record has no want.payto, and returns null for a non-offer record.
  const offerEv = base[2] as ProvenPropose;             // the OPEN offer (proposer = A, want.payto = A)
  const bo = bindProvenOffer(offerEv);
  ok(bo !== null && bo.seller === A && bo.payto === A && bo.terms.feeBps === 150 && bo.terms.value === "500000000",
    "bindProvenOffer: seller=author, payto=want.payto, terms derived");
  const paytoLessEv = { kind: "propose", id: OID, proposer: A, ...offer({ give: { ticker: "AAA", amount: "10" }, want: { value: "500000000" } }), expiresEpoch: 9e9, height: H, pos: 0, depth: 0, paidTo: {} } as ProvenPropose;
  const boPL = bindProvenOffer(paytoLessEv);
  ok(boPL !== null && boPL.payto === A, "bindProvenOffer: payto-less record defaults payto to the proven author");
  const notOffer = { kind: "propose", id: OID, proposer: A, ...fclaim({ offer: OID }), expiresEpoch: 9e9, height: H, pos: 0, depth: 0, paidTo: {} } as ProvenPropose;
  ok(bindProvenOffer(notOffer) === null, "bindProvenOffer: a non-offer record fails closed (null)");

  // the production shape: the resolver's own OfferState against terms from the proven offer event, with the
  // default legs and with the explicit in-stack form; the honest offer binds both ways (no false refusal)
  const servedState = resolve(base, H0 + 5).offers[OID]!;
  ok(servedState !== undefined && bindOfferTerms(servedState, bo!.terms) === false, "default legs: the resolver's honest OfferState binds to bindProvenOffer terms");
  ok(bindOfferTerms(servedState, bo!.terms, { give: true, wantType: true }) === false, "explicit legs: the same honest OfferState binds");
}

// ── 13. B6a (REBIND W3): the OPT-IN `sums` payment bind vs proven fill progress ──
// The W3 PoC: a partial offer is 80% filled ON CHAIN; a lying resolver serves it with paid:"0", so the
// caller sizes the FULL want. resolve() clamps the credit to the real remainder and the difference is
// permanently overpaid. The sums seam re-runs requiredFillOutputs over the PROVEN state and refuses.
{
  const POID = id("0d");
  const pOffer = PE(POID, offer({ give: { ticker: "AAA", amount: "10" }, want: { value: "500000000", payto: A }, min: "100000000" }), H0 + 2, A, 9e9);
  const pBase: ChainEvent[] = [base[0]!, base[1]!, pOffer];
  const Ep = epochOf(H0 + 3) + 2;
  const pFc = id("f7");
  const pGrant = PE(pFc, fclaim({ offer: POID }), H0 + 3, B, Ep);
  const st0 = resolve([...pBase, pGrant], H0 + 5).offers[POID]!;
  const firstOuts = Object.fromEntries(requiredFillOutputs(st0, "400000000")!.map((o) => [o.to, String(o.value)]));
  const priorFill = AE(id("4f"), pFc, B, H0 + 6, firstOuts, SCORE_FILL);   // 80% filled on chain
  const evs: ChainEvent[] = [...pBase, pGrant, priorFill];
  const tip = fclaimHoldEnd(Ep) - 5;
  const provenNow = resolve(evs, tip).offers[POID]!;
  ok(provenNow.paid === "400000000", "sanity: the chain's paid is 400000000 (80% of the want)");
  const io = makeIo(evs, tip);
  // the SERVED-lie sizing: paid:"0" makes the caller plan the FULL want + fee on the full want
  const liePlanned = Object.fromEntries(requiredFillOutputs({ ...provenNow, paid: "0", delivered: "0" }, "500000000")!.map((o) => [o.to, String(o.value)]));
  const vLie = await vfs(POID, pFc, B, io, { pay: "500000000", sums: liePlanned });
  ok(vLie.safe === false && /proven fill progress/.test(vLie.reason), `W3 PoC: full-want sums vs 80%-filled proven state is REFUSED (${vLie.reason})`);
  // DEFAULT OFF: the identical lie WITHOUT sums keeps the pre-B6 verdict (safe - the seam is opt-in, so the
  // publish changes nothing for existing callers; the bind arms per-consumer in B7).
  const vOff = await vfs(POID, pFc, B, io, { pay: "500000000" });
  ok(vOff.safe === true, `default OFF: the same call without sums keeps the pre-B6 verdict (${vOff.reason})`);
  // honest tail fill sized from the PROVEN state: accepted (no false refusal on the money path)
  const honestPlanned = Object.fromEntries(requiredFillOutputs(provenNow, "100000000")!.map((o) => [o.to, String(o.value)]));
  const vHonest = await vfs(POID, pFc, B, io, { pay: "100000000", sums: honestPlanned });
  ok(vHonest.safe === true, `honest proven-sized tail fill with sums is ACCEPTED (${vHonest.reason})`);
  // a smuggled extra output address is refused (the N26 lesson: never let an unchecked leg ride along)
  const vSmuggle = await vfs(POID, pFc, B, io, { pay: "100000000", sums: { ...honestPlanned, [C]: "1" } });
  ok(vSmuggle.safe === false && /proven fill progress/.test(vSmuggle.reason), `a smuggled extra output leg is REFUSED (${vSmuggle.reason})`);
  // MUTATION: guard removed -> the W3 forgery passes (the sums guard is the sole rejecter of it)
  const mutSums = await withGuardRemoved("MUTATE_GUARD_SUMS", async (mod) =>
    mod.verifyFillSpv(POID, pFc, B, io, { myLiveHoldsAtGrant: 0, pay: "500000000", sums: liePlanned }));
  ok(mutSums.safe === true, `MUTATION[sums guard removed]: the W3 overpay forgery now PASSES -> the guard is the sole rejecter`);
}

// ── 14. B6a (REBIND W2 legs + W7): the give legs + symmetric want-type refusal (default on), and the W3-adjacent
// maker-rebate no-false-refusal pin on the whole-fill open lane (payto === seller merges the rebate leg). ──
{
  // rebate merge pin: the open-lane whole fill's per-address sum INCLUDES the maker rebate; the sums seam
  // must accept it (this is the exact shape the audit's scalar `dp.pay !== pay` form would false-refuse).
  const tip = holdEnd - 5;
  const provenO = resolve([...base, grant], tip).offers[OID]!;
  const wholeOuts = requiredFillOutputs(provenO, "500000000")!;
  const merged = Object.fromEntries(wholeOuts.map((o) => [o.to, String(o.value)]));
  ok(wholeOuts.length === 2 && BigInt(merged[A]!) > 500000000n, "sanity: payto===seller merges pay+rebate into ONE leg above the bare want");
  const vWhole = await vfs(OID, fcTx, B, makeIo([...base, grant], tip), { sums: merged });
  ok(vWhole.safe === true, `whole open-lane fill with the MERGED pay+rebate sums is ACCEPTED (${vWhole.reason})`);

  // give legs on minted terms (the producer is the sole minter; presence + verbatim string equality)
  const H = H0 + 2;
  const tTok = provenOfferTerms({ v: 1, t: "offer", give: { ticker: "AAA", amount: "10" }, want: { value: "500000000", payto: A } } as never, H);
  ok(tTok.giveTicker === "AAA" && tTok.giveAmount === "10" && tTok.giveName === undefined && tTok.wantType === "csd",
    "provenOfferTerms mints the give legs + wantType (token give, CSD want)");
  const servedTok = { height: H, feeBps: 150, want: { value: "500000000" }, give: { ticker: "AAA", amount: "10" } };
  ok(bindOfferTerms(servedTok, tTok, { give: true }) === false, "give legs: honest served give -> no mismatch");
  ok(bindOfferTerms({ ...servedTok, give: { ticker: "AAA", amount: "10000000" } }, tTok, { give: true }) === true, "give legs: inflated give.amount (the W7 millionfold shortchange) -> mismatch");
  ok(bindOfferTerms({ ...servedTok, give: { ticker: "BBB", amount: "10" } }, tTok, { give: true }) === true, "give legs: swapped give.ticker -> mismatch");
  ok(bindOfferTerms({ ...servedTok, give: { name: "gem" } }, tTok, { give: true }) === true, "give legs: token give served as a name give (presence flip) -> mismatch");
  ok(bindOfferTerms({ ...servedTok, give: { ticker: "AAA", amount: "10000000" } }, tTok) === true, "DEFAULT ON: the inflated give is refused by the 2-arg call");
  ok(bindOfferTerms({ ...servedTok, give: { ticker: "BBB", amount: "10" } }, tTok) === true, "DEFAULT ON: the swapped give.ticker is refused by the 2-arg call");
  ok(bindOfferTerms(servedTok, tTok) === false, "DEFAULT ON: the honest served give binds with the 2-arg call");
  ok(bindOfferTerms({ ...servedTok, give: { ticker: "AAA", amount: "10000000" } }, tTok, { give: false, wantType: false }) === false, "OPT-OUT: both legs off restores the pre-B6 verdict (the inflated give passes)");
  ok(bindOfferTerms({ ...servedTok, give: { ticker: "AAA", amount: "10000000" } }, tTok, { wantType: false }) === true, "a single opt-out leaves the other leg on (give still refuses)");
  const tName = provenOfferTerms({ v: 1, t: "offer", give: { name: "gemname" }, want: { value: "500000000", payto: A } } as never, H);
  ok(tName.giveName === "gemname" && tName.giveTicker === undefined, "provenOfferTerms mints giveName for a name give");
  ok(bindOfferTerms({ ...servedTok, give: { name: "gemname" } }, tName, { give: true }) === false, "give legs: honest name give -> no mismatch");
  ok(bindOfferTerms({ ...servedTok, give: { name: "stolen" } }, tName, { give: true }) === true, "give legs: swapped give.name -> mismatch");

  // symmetric want-type refusal: proven TOKEN want served as CSD (the direction nothing in the SDK caught)
  const tTokWant = provenOfferTerms({ v: 1, t: "offer", give: { ticker: "AAA", amount: "10" }, want: { ticker: "BBB", amount: "5" } } as never, H);
  ok(tTokWant.wantType === "token" && tTokWant.value === undefined, "provenOfferTerms mints wantType=token for a token want");
  const servedAsCsd = { height: H, feeBps: 150, want: { value: "500000000" }, give: { ticker: "AAA", amount: "10" } };
  ok(bindOfferTerms(servedAsCsd, tTokWant) === true, "DEFAULT ON: the 2-arg call refuses a proven-token want served as CSD");
  ok(bindOfferTerms(servedAsCsd, tTokWant, { give: false, wantType: false }) === false, "OPT-OUT: both legs off restores the pre-B6 verdict (proven-token served as CSD passes)");
  ok(bindOfferTerms(servedAsCsd, tTokWant, { give: false }) === true, "a give-only opt-out leaves the wantType leg on");
  const hand = { height: H, feeBps: 150, value: "500000000" };
  ok(bindOfferTerms(servedTok, hand, { give: false, wantType: false }) === false, "OPT-OUT: hand-built terms keep the pre-B6 verdict on an honest offer");
  ok(bindOfferTerms(servedTok, hand as never) === true, "DEFAULT ON: hand-built terms (no give or wantType) fail closed when a JS caller passes them without the opt-out");
  ok(bindOfferTerms(servedAsCsd, tTokWant, { wantType: true }) === true, "wantType leg: proven-token served-as-CSD -> mismatch (the symmetric refusal)");
  const servedAsTok = { height: H, feeBps: 150, want: { ticker: "BBB", amount: "5" }, give: { ticker: "AAA", amount: "10" } };
  ok(bindOfferTerms(servedAsTok, tTokWant, { wantType: true }) === false, "wantType leg: honest token-want service -> no mismatch");
  ok(bindOfferTerms(servedTok, tTok, { wantType: true }) === false, "wantType leg: honest CSD-want service -> no mismatch");
  // a pre-B6 hand-built terms object (no wantType) fails closed under the wantType leg
  const preB6 = unsafeMintProvenOfferTerms({ height: H, feeBps: 150, value: "500000000" });
  ok(bindOfferTerms(servedTok, preB6, { wantType: true }) === true, "wantType leg: terms minted without wantType fail closed");

  // MUTATIONS: each new leg removed -> its lie passes (each leg is the sole rejecter of its lie)
  ok(await withGuardRemoved("MUTATE_LEG_GIVEAMOUNT", async (m) => m.bindOfferTerms({ ...servedTok, give: { ticker: "AAA", amount: "10000000" } }, tTok, { give: true })) === false,
    "MUTATION[give.amount leg removed]: the W7 inflation now PASSES -> the leg is the sole rejecter");
  ok(await withGuardRemoved("MUTATE_LEG_GIVETICKER", async (m) => m.bindOfferTerms({ ...servedTok, give: { ticker: "BBB", amount: "10" } }, tTok, { give: true })) === false,
    "MUTATION[give.ticker leg removed]: the ticker swap now PASSES -> the leg is the sole rejecter");
  ok(await withGuardRemoved("MUTATE_LEG_GIVENAME", async (m) => m.bindOfferTerms({ ...servedTok, give: { name: "stolen" } }, tName, { give: true })) === false,
    "MUTATION[give.name leg removed]: the name swap now PASSES -> the leg is the sole rejecter");
  ok(await withGuardRemoved("MUTATE_LEG_WANTTYPE", async (m) => m.bindOfferTerms(servedAsCsd, tTokWant, { wantType: true })) === false,
    "MUTATION[wantType leg removed]: proven-token served-as-CSD now PASSES -> the leg is the sole rejecter");
  // the token price (triage B15): proven want BBB:5, served with another ticker or amount
  const servedOtherPrice = [{ ticker: "CCC", amount: "5" }, { ticker: "BBB", amount: "999999" }];
  for (const want of servedOtherPrice)
    ok(bindOfferTerms({ ...servedAsTok, want }, tTokWant) === true, `token want served as ${want.ticker}:${want.amount} -> mismatch`);
  ok(await withGuardRemoved("MUTATE_LEG_WANTTYPE", async (m) => m.bindOfferTerms({ ...servedAsTok, want: { ticker: "BBB", amount: "999999" } }, m.provenOfferTerms({ v: 1, t: "offer", give: { ticker: "AAA", amount: "10" }, want: { ticker: "BBB", amount: "5" } } as never, H))) === false,
    "MUTATION[want price leg removed]: an inflated token price now PASSES -> the leg is the sole rejecter");
}

// ── 13. provenOfferRefusal: the triage's B5 fixtures (wrong domain on the proven tx, a treasury payee, expired
//    at its anchor) passed the site's content check; each refusal here is the resolver's own note. ──
{
  const H = H0 + 2;
  const recOf = (built: { uri: string; payloadHash: string }) => parseRecord(built.uri, built.payloadHash) as never;
  const honestRec = offer({ give: { ticker: "AAA", amount: "10" }, want: { value: "500000000", payto: A } });
  const tx = { domain: "cairnx:v1", height: H, expiresEpoch: epochOf(H) + 200, seller: A };
  ok(provenOfferRefusal(recOf(honestRec), tx) === null, "provenOfferRefusal: the honest offer passes");
  ok(/not a cairnx:v1 Propose/.test(provenOfferRefusal(recOf(honestRec), { ...tx, domain: "unrelated:v1" }) ?? ""), "provenOfferRefusal: another domain is refused");
  ok(provenOfferRefusal(recOf(honestRec), { ...tx, expiresEpoch: 9007199254740993n }) === "expiresEpoch out of safe-integer range", "provenOfferRefusal: a u64 expiry above 2^53 is refused");
  // the refusal is the note resolve() writes for the same record at the same height
  const noteOf = (built: { uri: string; payloadHash: string }, ee: number) =>
    resolve([base[0]!, base[1]!, PE(id("0e"), built, H, A, ee)], H + 10).events.find((e) => e.id === id("0e"))?.note;
  const treasuryRec = offer({ give: { ticker: "AAA", amount: "10" }, want: { value: "500000000", payto: TREASURY_ADDR } });
  for (const [label, built, ee] of [["a treasury payee", treasuryRec, epochOf(H) + 200], ["expired at its anchor", honestRec, epochOf(H) - 1]] as const) {
    const r = provenOfferRefusal(recOf(built), { ...tx, expiresEpoch: ee });
    ok(r !== null && r === noteOf(built, ee), `provenOfferRefusal: ${label} is refused with the resolver's note (${r})`);
  }
  // the two activation gates (register row 110): a name offer below V11 and any offer below ACTIVATION_HEIGHT
  const nameOffer = offer({ give: { name: "alice" }, want: { value: "500000000", payto: A } });
  const preV11 = V11_HEIGHT - 1, preAct = ACTIVATION_HEIGHT - 1;
  const atPre = (h: number) => ({ ...tx, height: h, expiresEpoch: epochOf(h) + 200 });
  const rName = provenOfferRefusal(recOf(nameOffer), atPre(preV11));
  ok(rName === "name offers need v1.1" && rName === resolve([PE(id("0e"), nameOffer, preV11, A, epochOf(preV11) + 200)], preV11 + 10).events.find((e) => e.id === id("0e"))?.note,
    `provenOfferRefusal: a name offer at ${preV11} is refused with the resolver's note (${rName})`);
  const rPre = provenOfferRefusal(recOf(honestRec), atPre(preAct));
  ok(rPre !== null && resolve([PE(id("0e"), honestRec, preAct, A, epochOf(preAct) + 200)], preAct + 10).events.length === 0,
    `provenOfferRefusal: an offer at ${preAct}, which resolve() skips, is refused (${rPre})`);
  // honest path at the boundaries: an owned name offered at V11 and a CSD-priced offer at activation pass
  const regV11 = PE(id("0d"), nameClaim({ name: "alice" }), V11_HEIGHT, A, epochOf(V11_HEIGHT) + 400, 0, { [TREASURY_ADDR]: nameRegFee("alice", V11_HEIGHT).toString() });
  const atV11 = resolve([regV11, PE(id("0e"), nameOffer, V11_HEIGHT, A, epochOf(V11_HEIGHT) + 200, 1)], V11_HEIGHT + 10);
  ok(atV11.offers[id("0e")]?.status === "open" && provenOfferRefusal(recOf(nameOffer), atPre(V11_HEIGHT)) === null,
    "provenOfferRefusal: an owned name offered at V11, which resolve() admits, passes");
  ok(provenOfferRefusal(recOf(honestRec), atPre(ACTIVATION_HEIGHT)) === null, "provenOfferRefusal: an offer at ACTIVATION_HEIGHT passes");
}

// ── 13b. the offer's proven fee (CONVENTION §42): from H an offer whose transaction paid under the minimum, or whose
//    fee the client could not prove, is refused, as resolve() voids or does not decide it; below H, and while H is
//    null, the verdict on the call shape the clients send (no fee) is unchanged. ──
{
  const H = H0 + 2;
  const recOf = (built: { uri: string; payloadHash: string }) => parseRecord(built.uri, built.payloadHash) as never;
  const honestRec = offer({ give: { ticker: "AAA", amount: "10" }, want: { value: "500000000", payto: A } });
  const tx = { domain: "cairnx:v1", height: H, expiresEpoch: epochOf(H) + 200, seller: A };
  const atH = { pqHeight: H };
  // what resolve() does with the same offer and fee at H
  const opened = (fee?: string) => {
    const ev = { ...PE(id("0e"), honestRec, H, A, epochOf(H) + 200), ...(fee === undefined ? {} : { fee }) } as ChainEvent;
    return resolve([base[0]!, { ...base[1]!, fee: "25000000" } as ChainEvent, ev], H + 10, atH).offers[id("0e")]?.status === "open";
  };
  ok(provenOfferRefusal(recOf(honestRec), tx) === null && provenOfferRefusal(recOf(honestRec), { ...tx, fee: "25000000" }) === null,
    "offer fee: while H is null an offer passes without a fee and with an honest one");
  ok(provenOfferRefusal(recOf(honestRec), tx, { pqHeight: H + 1 }) === null, "offer fee: below H an offer without a fee passes");
  const honest = provenOfferRefusal(recOf(honestRec), { ...tx, fee: "25000000" }, atH);
  ok(honest === null && opened("25000000"), "offer fee: from H an offer that paid the minimum passes, and resolve() opens it");
  const short = provenOfferRefusal(recOf(honestRec), { ...tx, fee: "24999999" }, atH);
  ok(short !== null && /under the convention's minimum fee/.test(short) && !opened("24999999"),
    `offer fee: from H an offer one base unit under the minimum is refused, as resolve() voids it (${short})`);
  const unknown = provenOfferRefusal(recOf(honestRec), tx, atH);
  ok(unknown !== null && /not proven/.test(unknown), `offer fee: from H an offer without a proven fee is refused (${unknown})`);
  ok(/not a decimal u64/.test(provenOfferRefusal(recOf(honestRec), { ...tx, fee: "025000000" }, atH) ?? ""), "offer fee: a malformed fee is refused");
  ok(/not a cairnx:v1 Propose/.test(provenOfferRefusal(recOf(honestRec), { ...tx, domain: "unrelated:v1", fee: "1" }, atH) ?? ""),
    "offer fee: the domain is decided before the fee, as resolve() drops another domain's record first");
}

// ── 15. four guards no other case reaches: the depth clamp to the PoW tip, the claim depth's value scaling, the
//    zero-delivery refusal and the FILL_TIP_MARGIN deadline ──
{
  const honest = makeIo([...base, grant], H0 + 4);   // the fclaim (H0 + 3) is buried 2 at this tip
  const deeper: FillSpvIo = {
    tip: honest.tip, offerEventIds: honest.offerEventIds,
    async provenEvent(x: string) { const e = await honest.provenEvent(x); return e ? { ...e, depth: 100 } : e; },
  };
  const vDeep = await vfs(OID, fcTx, B, deeper);
  ok(vDeep.safe === false && /not buried deep enough/.test(vDeep.reason), `a seam reporting depth 100 at a burial of 2 is held to the PoW tip (${vDeep.reason})`);

  ok(requiredClaimDepth(100_000_000n, H0).depth === 3 && requiredClaimDepth(1_000_000_000_000n, H0).depth === 4
    && requiredClaimDepth(10_000_000_000_000n, H0).depth === 5, "requiredClaimDepth: 1 CSD needs 3, 10,000 CSD 4, 100,000 CSD 5");
  ok([1n, 10n ** 12n, 10n ** 13n, 10n ** 40n].every((v) => requiredClaimDepth(v, H0).reversalPct > 0) && requiredClaimDepth(10n ** 40n, H0).capped,
    "reversalPct is positive at every depth, the capped one included: the wait never makes a reorg impossible");
  const BIG = id("b1"), bigOffer = PE(BIG, offer({ give: { ticker: "AAA", amount: "10" }, want: { value: "1000000000000", payto: A } }), H0 + 2, A, 9e9);
  const bigFc = PE(id("b2"), fclaim({ offer: BIG }), H0 + 3, B, E);
  const bigEvents = [base[0]!, base[1]!, bigOffer, bigFc];
  const vShallow = await vfs(BIG, id("b2"), B, makeIo(bigEvents, H0 + 5));   // the fclaim buried 3
  ok(vShallow.safe === false && /not buried deep enough/.test(vShallow.reason), `a 10,000 CSD fill waits for depth 4 (${vShallow.reason})`);
  ok((await vfs(BIG, id("b2"), B, makeIo(bigEvents, H0 + 6))).safe === true, "and passes at depth 4");

  // a partial offer of 10 units for 5 CSD: 0.1 CSD buys floor(10 * 0.1 / 5) = 0 units
  const ZOID = id("0c"), zOffer = PE(ZOID, offer({ give: { ticker: "AAA", amount: "10" }, want: { value: "500000000", payto: A }, min: "1000000" }), H0 + 2, A, 9e9);
  const zFc = PE(id("f9"), fclaim({ offer: ZOID }), H0 + 3, B, E);
  const zIo = makeIo([base[0]!, base[1]!, zOffer, zFc], holdEnd - 5);
  const vZero = await vfs(ZOID, id("f9"), B, zIo, { pay: "10000000" });
  ok(vZero.safe === false && /deliver 0 units/.test(vZero.reason), `a payment that floors to 0 units is refused (${vZero.reason})`);
  ok((await vfs(ZOID, id("f9"), B, zIo, { pay: "50000000" })).safe === true, "a payment worth one unit passes");

  const vLate = await vfs(OID, fcTx, B, makeIo([...base, grant], holdEnd - 3));
  ok(vLate.safe === false && /too close to the hold deadline/.test(vLate.reason), `a fill 3 blocks before the hold ends is refused (${vLate.reason})`);
  ok((await vfs(OID, fcTx, B, makeIo([...base, grant], holdEnd - FILL_TIP_MARGIN))).safe === true, `${FILL_TIP_MARGIN} blocks before it passes`);
}

// ── 16. aged partial fills: what the window replay cannot decide, and the served-state classification a caller
//    refuses on before paying (the site's refusal before the reservation fee, (c); reading the history, design b',
//    is a Plan 87 later item) ──
// A coarse give: 4 units for 50,000,000, min 1,000,000. C's 14,000,000 fill (1 unit) sits below the buyer's window and
// B's fill is inside it, so the window replays B's fill alone. The delivered amount is floor(4 * paid / 50,000,000),
// so a 1,000,000 payment (worth less than one unit) can deliver over one paid and not over the other, either way:
//   B pays 24,000,000: the chain holds 38,000,000 (3 units) and delivers 0; the window holds 24,000,000 (1) and says 1.
//   B pays 23,000,000: the chain holds 37,000,000 (2 units) and delivers 1; the window holds 23,000,000 (1) and says 0.
{
  const BUYER = "0x" + "dd".repeat(20);
  const pay = (x: bigint) => ({ [A]: String(x), [TREASURY_ADDR]: String((x * 150n + 9999n) / 10000n) });
  const coarseChain = (tag: string, bPays: bigint) => {
    const k = (n: string) => id(tag + n);
    const offerId = k("0"), fcBuy = k("5"), tip = H0 + 345;
    const all: ChainEvent[] = [base[0]!, base[1]!,
      PE(offerId, offer({ give: { ticker: "AAA", amount: "4" }, want: { value: "50000000", payto: A }, min: "1000000" }), H0 + 2, A, 9e9),
      PE(k("1"), fclaim({ offer: offerId }), H0 + 10, C, epochOf(H0 + 10) + 2),
      AE(k("2"), k("1"), C, H0 + 11, pay(14_000_000n)),
      PE(k("3"), fclaim({ offer: offerId }), H0 + 305, B, epochOf(H0 + 305)),   // holds to H0 + 330
      AE(k("4"), k("3"), B, H0 + 306, pay(bPays)),
      PE(fcBuy, fclaim({ offer: offerId }), H0 + 335, BUYER, epochOf(H0 + 335) + 2)];
    const windowIo = makeIo(all.filter((e) => ![k("1"), k("2")].includes(e.kind === "propose" ? e.id : e.txid)), tip);
    const chainFill = (x: bigint) => {
      const fill = AE(k("6"), fcBuy, BUYER, tip + 1, pay(x));
      return resolve([...all, fill], tip + 1).events.find((e) => e.id === k("6"));
    };
    return { all, offerId, fcBuy, tip, windowIo, chainFill, served: resolve(all, tip).offers[offerId]! };
  };
  ok(H0 + 10 < H0 + 335 - MAX_SCAN, "premise: C's fclaim lies below the buyer's window");

  // (c), the coarse leg, chain 0 and window 1: over the served state a 1,000,000 payment delivers nothing, and the
  // resolver refuses it
  const z = coarseChain("e", 24_000_000n);
  ok(z.served.paid === "38000000" && z.served.delivered === "3", "the served (chain) state holds both fills");
  const p1 = previewFill(z.served, 1_000_000n);
  ok(p1.deliverable === false && p1.reason === "zero-delivery" && requiredFillOutputs(z.served, 1_000_000n) === null,
    "served state: 1,000,000 delivers 0 units (previewFill zero-delivery; requiredFillOutputs null)");
  ok(z.chainFill(1_000_000n)?.code === "FILL_ZERO_DELIVERY", "the resolver refuses that fill after the payment moved");
  // TRIPWIRE for design b' (Plan 87): the window replay (C's fclaim and fill absent) computes 1 unit, so a caller
  // without sums is told safe and must refuse on the served state above (a lie there can only refuse). Reading the
  // history below the window flips this to a refusal; this assertion then changes with it.
  const vWin = await verifyFillSpv(z.offerId, z.fcBuy, BUYER, z.windowIo, { myLiveHoldsAtGrant: 0, pay: "1000000" });
  ok(vWin.safe === true, `tripwire (known limit): the window replay alone accepts the 1,000,000 payment (${vWin.reason})`);
  ok(4n * 1_000_000n < 50_000_000n, "the payment is worth less than one unit: give * pay < want, so its delivery depends on paid");

  // the other direction, chain 1 and window 0: the honest 1,000,000 buy delivers on chain and the window refuses it
  const d = coarseChain("f", 23_000_000n);
  ok(d.served.paid === "37000000" && d.served.delivered === "2", "the served (chain) state holds both fills");
  ok(previewFill(d.served, 1_000_000n).got === 1n && d.chainFill(1_000_000n)?.ok === true, "served state and resolver: 1,000,000 delivers 1 unit");
  // TRIPWIRE for design b': over the window's paid the same payment delivers 0, so the fill check refuses an honest buy
  const vRef = await verifyFillSpv(d.offerId, d.fcBuy, BUYER, d.windowIo, { myLiveHoldsAtGrant: 0, pay: "1000000" });
  ok(vRef.safe === false && /deliver 0 units/.test(vRef.reason), `tripwire (known limit): the window replay refuses the honest buy (${vRef.reason})`);
  // so that 1,000,000 fill of the buyer's is real on chain and refused by the window replay: while it is shallower than
  // the claim depth the buyer's next payment waits, as for any fill of the buyer's (the depth gate does not take the
  // replay's word for which of the buyer's attests are fills)
  {
    const mine = AE(id("6e"), d.fcBuy, BUYER, d.tip - 1, pay(1_000_000n));
    const windowed = [...d.all.filter((e) => (e.kind === "propose" ? e.proposer : e.attester) !== C), mine];
    const codeIn = (evs: ChainEvent[]) => resolve(evs, d.tip).events.find((e) => e.id === id("6e"))?.code;
    ok(codeIn([...d.all, mine]) === "FILL_PARTIAL" && codeIn(windowed) === "FILL_ZERO_DELIVERY", "sanity: the chain applies the buyer's fill and the window replay refuses it");
    const next = { myLiveHoldsAtGrant: 0, pay: "13000000" };
    const vShallow = await verifyFillSpv(d.offerId, d.fcBuy, BUYER, makeIo(windowed, d.tip), next);
    ok(vShallow.safe === false && /fill-basis/.test(vShallow.reason), `the buyer's own shallow fill, refused by the window replay, holds the next payment (${vShallow.reason})`);
    const vDeep = await verifyFillSpv(d.offerId, d.fcBuy, BUYER, makeIo(windowed, d.tip + 1), next);
    ok(vDeep.safe === true, `and releases it at the claim depth (${vDeep.reason})`);
  }

  // (c), the tail leg, on the first chain's paid with a min of 20,000,000: the 12,000,000 tail is deliverable over
  // the served state and below min over a window that lacks C's fill
  const tailOffer = { ...z.served, min: "20000000" };
  ok(previewFill(tailOffer, 12_000_000n).deliverable === true, "served state: the 12,000,000 tail is buyable (effMin is the remainder)");
  ok(previewFill({ ...tailOffer, paid: "24000000", delivered: "1" }, 12_000_000n).reason === "below-min",
    "over the window's paid the same tail is below min: the fill check refuses it after the reservation fee");
  // a payment worth at least one unit delivers whatever the earlier fills: 13,000,000 over either paid
  ok(previewFill({ ...z.served, paid: "30000000", delivered: "2" }, 13_000_000n).got >= 1n && previewFill({ ...z.served, paid: "24000000", delivered: "1" }, 13_000_000n).got >= 1n,
    "give * pay >= want: at least one unit over any earlier paid");
}

console.log(`cairnx-core verifyfill B4 (fill-SPV fund boundary): ${pass} passed`);
