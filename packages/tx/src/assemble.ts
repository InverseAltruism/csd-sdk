// Assembly: outputs and fee checked, change decided, the transaction signed and checked against the node's rules; the
// selection paths of the pure and the Verified builders, and the computed fee from H.
import { type Tx, type TxOutput, type App, serialize, MAX_TX_OUTPUTS, MIN_OUTPUT_VALUE, MAX_TX_BYTES, rulesFeeFloor, nodeFeeFloor } from "@inversealtruism/csd-codec";
import { isValidAddr } from "@inversealtruism/csd-crypto";
import { LEAST_CHANGE, fitShape, pricedTake, shapeOf } from "./price.js";
import { type Utxo, type Selection, type InputVerifier, select, spendable, selectAndVerify } from "./select.js";
import { type Signed, type TxSigner, signTx, curveSigner, areasOf } from "./signer.js";

/** `warning`, from H only: the fee pays the rules' floor but not a node's default price (csd-codec nodeFeeFloor), so
 *  a node at that price does not pass the transaction on. */
export interface BuildResult extends Partial<Signed> { ok: boolean; error?: string; change?: number; inTotal?: number; fee?: number; warning?: string }

/** The builders' result inside the package: a signed transaction with its change, input total and fee, or a refusal.
 *  Every Built is a BuildResult. */
export type Built = ({ ok: true } & Signed & { change: number; inTotal: number; fee: number; warning?: string }) | { ok: false; error: string };

// ── max-fee backstop (UTXO-VALUE-1) ──────────────────────────────────────────────────────────
// A CSD fee is IMPLICIT (Σin − Σout) and the chain enforces NO maximum (net/mempool.rs only has a
// MIN feerate; max_feerate_ppm is an eviction-sort hint, not a rejection rule). So if a hostile/buggy
// RPC UNDER-reports a UTXO's value, coin selection computes too-small a change and the difference is
// silently burned to the miner as fee: the user's own funds, gone, with no on-chain protection.
// EXPLICIT-fee backstop only. This caps the `fee` the CALLER passes (a fat-finger / absurd-fee
// guard); the cap is generous so every honest fee passes (fee-only Propose 0.25 CSD; transfer fee
// ~0.01 CSD). IMPORTANT (audit UTXO-VALUE-1): it does NOT detect the IMPLICIT under-report burn:
// these builders are PURE and trust the `Utxo.value` they are given, so a hostile RPC that
// under-reports an input still makes change computed too small and burns the gap as fee. The real
// cure is to fetch+verify each input's source tx at the RPC layer BEFORE building: see
// `verifyInputValues` in @inversealtruism/csd-client (used by the wallet and recommended for all
// RPC-facing builders). A caller that legitimately wants a larger explicit fee passes `maxFee`.
export const MAX_FEE_BACKSTOP = 100_000_000;   // 1 CSD absolute floor: every honest fee is well under this
// Exported (Plan 57 B4): cairnx/txbuild.ts carried a KEEP-IN-SYNC copy of this fraction exactly
// because it was module-private. One source now; the copy retires at the next cairnx re-pin.
export const MAX_FEE_INPUT_FRACTION = 0.10;    // …and ≤ 10% of inputs; a burned-change fee is ~100% of inputs
/** The largest fee selectAndAssemble will assemble for this input total without an explicit override. */
export function feeCap(inTotal: number): number { return Math.max(MAX_FEE_BACKSTOP, Math.floor(inTotal * MAX_FEE_INPUT_FRACTION)); }

/** Validate outputs + fee and return the output sum (or an error result). Shared by every builder. With `computed`
 *  (buildSendVerified and buildKeyRecordVerified, from H) a `fee` left undefined is the builder's to compute. From H (`pq`) every output holds at
 *  least MIN_OUTPUT_VALUE. */
export function validateOuts(outs: TxOutput[], fee: number | undefined, maxFee: number | undefined, pq: boolean, computed: boolean): { ok: true; sumOut: number } | { ok: false; error: string } {
  if (!(computed && fee === undefined) && (!Number.isSafeInteger(fee) || (fee as number) < 0)) return { ok: false, error: "fee out of range" };
  if (maxFee !== undefined && (!Number.isSafeInteger(maxFee) || maxFee < 0)) return { ok: false, error: "maxFee out of range" };
  let sumOut = 0;
  for (const o of outs) {
    if (!isValidAddr(String(o.scriptPubkey))) return { ok: false, error: "each recipient must be a 0x… 20-byte address" };
    const v = Number(o.value);
    if (!(v >= 0) || !Number.isSafeInteger(v)) return { ok: false, error: "each amount must be a non-negative safe integer" };
    if (pq && v < MIN_OUTPUT_VALUE) return { ok: false, error: `an output of ${v} base units: from the fork height each output holds at least ${MIN_OUTPUT_VALUE}` };
    sumOut += v; if (!Number.isSafeInteger(sumOut)) return { ok: false, error: "total outputs exceed safe-integer range" };
  }
  return { ok: true, sumOut };
}

/**
 * Assemble + sign from a selection given the AUTHORITATIVE input total. `total` is `sel.total` for the
 * pure builders (which trust the reported UTXO values) or the RPC-VERIFIED total for buildSendVerified.
 * Computing change from a verified total is what closes the UTXO-VALUE-1 implicit-fee-burn (H2): an
 * under-reported input no longer makes change too small.
 */
// A transaction has at least one output: the node refuses one with none at every height (src/state/utxo.rs, "no
// outputs"). With no output asked for, the change is that output, so a selection must leave at least one base unit,
// and from H at least MIN_OUTPUT_VALUE.
const needOf = (outs: TxOutput[], sumOut: number, fee: number, pq: boolean): number =>
  sumOut + fee + (outs.length === 0 ? (pq ? MIN_OUTPUT_VALUE : 1) : 0);

function assemble(sel: Selection, total: number, outs: TxOutput[], sumOut: number, fee: number, app: App, signer: TxSigner, maxFee: number | undefined, pq: boolean): Built {
  const need = sumOut + fee;
  if (!Number.isSafeInteger(total)) return { ok: false, error: `input total ${total} is not a safe integer (refusing to build)` };
  if (total < need) return { ok: false, error: `insufficient input value (${total}) for outputs + fee (${need})` };
  let change = total - need, paid = fee;
  // Max-fee backstop: refuse a clearly-abnormal EXPLICIT fee (a fat-finger guard).
  const cap = maxFee !== undefined ? maxFee : feeCap(total);
  if (fee > cap) {
    return { ok: false, error: `fee ${fee} exceeds the max-fee backstop (${cap}); pass maxFee to override if this is intentional` };
  }
  if (pq && outs.length === 0 && change < MIN_OUTPUT_VALUE)
    return { ok: false, error: `the change of ${change} base units is the transaction's one output, and from the fork height an output holds at least ${MIN_OUTPUT_VALUE}: it needs another coin. No transaction was signed.` };
  if (pq && outs.length > 0 && change > 0 && change < LEAST_CHANGE) {
    // Change under the least change goes to the fee, within the backstop; past it, change that is a valid output stays.
    if (paid + change <= cap) { paid += change; change = 0; }
    else if (change < MIN_OUTPUT_VALUE)
      return { ok: false, error: `the change of ${change} base units is under the output floor of ${MIN_OUTPUT_VALUE}, and added to the fee it passes the max-fee backstop (${cap}). No transaction was signed.` };
  }
  const outputs: TxOutput[] = [...outs];
  if (change > 0) outputs.push({ value: change, scriptPubkey: signer.addr });
  if (outputs.length === 0) return { ok: false, error: `the input total ${total} equals the fee and no output is asked for: the node refuses a transaction with no outputs` };
  // B8-sdklow: the node's mempool boundary rejects > MAX_TX_OUTPUTS (change INCLUDED) - signing such a tx
  // is a silent build-success/broadcast-failure. Reject-more only: everything the node accepts still builds.
  if (outputs.length > MAX_TX_OUTPUTS) return { ok: false, error: `too many outputs (${outputs.length} > MAX_TX_OUTPUTS=${MAX_TX_OUTPUTS}, change included) - the node rejects this tx at the mempool boundary` };
  const tx: Tx = { version: 1, locktime: 0, app, inputs: sel.inputs.map((i) => ({ prevTxid: i.txid, vout: i.vout, scriptSig: "0x" })), outputs };
  let signed: Signed;
  try { signed = signTx(tx, signer); }
  catch (e) { return { ok: false, error: `nothing was signed: ${e instanceof Error ? e.message : String(e)}` }; }
  // Node mempool rule (net/mempool.rs): feerate_ppm = fee*1e6/bytes must be ≥ MIN_FEERATE_PPM (=1),
  // i.e. fee*1e6 ≥ (signed) tx_bytes. Without this, buildSend({fee:0}) returns ok:true for a tx the
  // node rejects with "feerate too low": a silent build-success/broadcast-failure.
  const bytes = serialize(signed.tx).length;
  if (paid * 1_000_000 < bytes) {
    return { ok: false, error: `fee ${paid} below the node feerate floor (need ≥ ${Math.ceil(bytes / 1_000_000)} for a ${bytes}-byte tx)` };
  }
  if (!pq) return { ok: true, ...signed, change, inTotal: total, fee };
  if (bytes > MAX_TX_BYTES) return { ok: false, error: `the signed transaction is ${bytes} bytes, over MAX_TX_BYTES (${MAX_TX_BYTES}): the node refuses it` };
  // From H the floor is of the final shape, signatures and the change decision included.
  const floor = rulesFeeFloor(bytes), price = nodeFeeFloor(bytes);
  if (paid < floor) return { ok: false, error: `fee ${paid} is below the rules' floor of ${floor} for this ${bytes}-byte transaction from the fork height` };
  const warning = paid < price ? `fee ${paid} is under a node's default price of ${price} for ${bytes} bytes: a node at that price does not pass it on` : undefined;
  return { ok: true, ...signed, change, inTotal: total, fee: paid, ...(warning === undefined ? {} : { warning }) };
}

// The pure builders read no coin's owner, so they take the curve key of `priv` alone, whose coins the node checks
// against that key; a signer goes through a Verified builder, whose verifier names each coin's owner.
export function selectAndAssemble(utxos: Utxo[], outs: TxOutput[], fee: number, app: App, key: { priv: string }, maxFee: number | undefined, pq: boolean): Built {
  const v = validateOuts(outs, fee, maxFee, pq, false);
  if (!v.ok) return v;
  if ((key as { signer?: unknown }).signer !== undefined) return { ok: false, error: "a signer needs a Verified builder, whose verifier names each coin's owner; this builder takes priv" };
  const need = needOf(outs, v.sumOut, fee, pq);
  let sel = select(utxos, need, undefined, pq);
  if (!sel) return { ok: false, error: "insufficient confirmed balance for outputs + fee" };
  if (strandedChange(sel.total, outs, v.sumOut, fee, maxFee, pq)) sel = select(utxos, need + MIN_OUTPUT_VALUE, undefined, pq) ?? sel;
  return assemble(sel, sel.total, outs, v.sumOut, fee, app, curveSigner(key.priv), maxFee, pq);
}

/** From H, whether `total` leaves change that is under the output floor and cannot go to the fee within the backstop,
 *  which assemble refuses: a builder selects once more for MIN_OUTPUT_VALUE more before it does. */
function strandedChange(total: number, outs: TxOutput[], sumOut: number, fee: number, maxFee: number | undefined, pq: boolean): boolean {
  const change = total - sumOut - fee;
  return pq && outs.length > 0 && change > 0 && change < MIN_OUTPUT_VALUE && fee + change > (maxFee ?? feeCap(total));
}

/** The Verified builders' common path: select by reported values, verify, assemble from the verified total. With
 *  no `fee` (a send or a key record from H) the fee is computedFee's. */
export async function verifiedBuild(
  p: { utxos: Utxo[]; verify: InputVerifier }, outs: TxOutput[], sumOut: number, fee: number | undefined, app: App,
  so: { signer: TxSigner; owner: string | undefined; areaBytes?: unknown }, maxFee: number | undefined, pq: boolean,
): Promise<Built> {
  if (fee === undefined) return computedFee(p, outs, sumOut, app, so, maxFee, pq);
  const need = needOf(outs, sumOut, fee, pq);
  let sv = await selectAndVerify((ex) => select(p.utxos, need, ex, pq), p.verify, so.owner);
  if (!sv.ok) return { ok: false, error: sv.error };
  if (strandedChange(sv.total, outs, sumOut, fee, maxFee, pq)) {
    const more = await selectAndVerify((ex) => select(p.utxos, need + MIN_OUTPUT_VALUE, ex, pq), p.verify, so.owner);
    if (more.ok) sv = more;
  }
  return assemble(sv.sel, sv.total, outs, sumOut, fee, app, so.signer, maxFee, pq);
}

/**
 * From H, the fee of a send or key record whose caller gives none: a node's default price for the transaction's own
 * bytes, found from its shape before signing (price.ts pricedTake over every coin selectInputs may spend, largest
 * first, a mature block reward a coin like any other; the change output kept at LEAST_CHANGE or more, or dropped and
 * the remainder added to the fee). The coins are then verified, the shape and fee fitted again on their verified
 * total, and the transaction signed once; if the signer's areas then give other bytes and the fee no longer pays their
 * price, no transaction is returned.
 */
async function computedFee(
  p: { utxos: Utxo[]; verify: InputVerifier }, outs: TxOutput[], sumOut: number, app: App,
  so: { signer: TxSigner; owner: string | undefined; areaBytes?: unknown }, maxFee: number | undefined, pq: boolean,
): Promise<Built> {
  const areas = areasOf(so);
  if ("error" in areas) return { ok: false, error: areas.error };
  const shape = shapeOf(outs, app, areas), sole = outs.length === 0;
  const cap = (total: number) => maxFee ?? feeCap(total);
  const coinsOf = (ex: ReadonlySet<string> | undefined) => spendable(p.utxos, ex, pq).map((x) => ({ txid: x.txid, vout: Number(x.vout), value: Number(x.value) }));
  const pick = (ex: ReadonlySet<string>): Selection | null => {
    const r = pricedTake(coinsOf(ex), shape, sumOut, sole, cap);
    return r ? { inputs: r.inputs, total: r.total } : null;
  };
  const sv = await selectAndVerify(pick, p.verify, so.owner);
  if (!sv.ok) {
    if (sv.why !== "balance") return { ok: false, error: sv.error };
    const uncapped = maxFee !== undefined && pricedTake(coinsOf(undefined), shape, sumOut, sole, () => Number.MAX_SAFE_INTEGER) !== null;
    if (uncapped) return { ok: false, error: `maxFee ${maxFee} is under the fee these coins pay at a node's default price of the transaction's bytes; raise maxFee or pass fee. No transaction was signed.` };
    if (outs.length >= MAX_TX_OUTPUTS)
      return { ok: false, error: `at MAX_TX_OUTPUTS (${MAX_TX_OUTPUTS}) outputs there is no room for change, and no coins leave a remainder under LEAST_CHANGE over a node's default price; pass fee. No transaction was signed.` };
    if (pricedTake(coinsOf(undefined), shape, sumOut, sole, cap, Number.MAX_SAFE_INTEGER) !== null)
      return { ok: false, error: `every transaction these coins pay is over MAX_TX_BYTES (${MAX_TX_BYTES}) with the signer's areas; send less, or from fewer and larger coins. No transaction was signed.` };
    return { ok: false, error: "insufficient confirmed balance for outputs and a node's default price of the transaction's bytes" };
  }
  // The fee is fitted again on the verified total: a coin reported at another value must not move it.
  const fee = fitShape(shape, sv.sel.inputs.length, sv.total, sumOut, sole, cap(sv.total));
  if (fee === null)
    return { ok: false, error: `the selected coins' verified total ${sv.total} does not pay the outputs and a node's default price of the transaction's bytes. No transaction was signed.` };
  const r = assemble(sv.sel, sv.total, outs, sumOut, fee, app, so.signer, maxFee, pq);
  if (!r.ok) return r;
  const price = nodeFeeFloor(serialize(r.tx).length);
  if (r.fee < price)
    return { ok: false, error: `the computed fee ${r.fee} does not pay a node's default price ${price} for the signed transaction's bytes (its signer's areas differ from the lengths it was computed for); pass fee. No transaction was returned.` };
  return r;
}
