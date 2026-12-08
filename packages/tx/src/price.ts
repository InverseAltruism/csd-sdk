// The fee and change arithmetic of the builders. From the fork height H, the fee a Verified builder computes when the
// caller gives none: a node's default price (csd-codec nodeFeeFloor) for the transaction's own bytes, found from its
// shape in one pass over the coins, before anything is signed; the change kept or added to the fee; the least the one
// output of a transaction holds. The exported forms at the end take a caller's numbers and height.
import { type App, type TxOutput, serialize, MAX_TX_BYTES, MAX_TX_INPUTS, MAX_TX_OUTPUTS, MIN_OUTPUT_VALUE, DEFAULT_MIN_FEE_TX, nodeFeeFloor } from "@inversealtruism/csd-codec";
import { type BuildAt, rulesAt } from "./at.js";

/** From H the least change a builder keeps: a node's default flat price and the output floor together (csd-codec
 *  DEFAULT_MIN_FEE_TX + MIN_OUTPUT_VALUE, 110,000 base units), so the change can later be spent alone at that price.
 *  Smaller change is added to the fee, except where the change is the transaction's one output. */
export const LEAST_CHANGE = DEFAULT_MIN_FEE_TX + MIN_OUTPUT_VALUE;

/** A transaction's size by its shape: its asked outputs and app, then per input and per change output. `areas` are the
 *  signature areas' lengths, the first input's and every later one's (csd-slh's signer writes 7,889 and 1). The parts
 *  come from csd-codec serialize, so no encoding length is restated here. */
export interface Shape { readonly base: number; readonly perInput: number; readonly perOutput: number; readonly areas: readonly [number, number]; readonly outputs: number }

export function shapeOf(outs: TxOutput[], app: App, areas: readonly [number, number]): Shape {
  const size = (inputs: number, outputs: TxOutput[]): number => serialize({
    version: 1, locktime: 0, app, outputs,
    inputs: Array.from({ length: inputs }, () => ({ prevTxid: `0x${"00".repeat(32)}`, vout: 0, scriptSig: "0x" })),
  }).length;
  const base = size(0, outs);
  return { base, perInput: size(1, outs) - base, perOutput: size(0, [...outs, { value: 0, scriptPubkey: `0x${"00".repeat(20)}` }]) - base, areas, outputs: outs.length };
}

/** The bytes of `shape` with `n` inputs and a change output or none. */
export const bytesOf = (s: Shape, n: number, change: boolean): number =>
  s.base + n * s.perInput + (n > 0 ? s.areas[0] + (n - 1) * s.areas[1] : 0) + (change ? s.perOutput : 0);

/**
 * The fee of `n` inputs worth `total` for outputs summing `sumOut`, or null when they do not pay it within `cap`. With
 * no asked output (`sole`) the change is the one output and holds at least MIN_OUTPUT_VALUE. Otherwise, without a
 * change output the remainder after the outputs is the fee where it is at least the price of those bytes, within
 * `cap`, and under the price with a change output plus LEAST_CHANGE (so under LEAST_CHANGE plus one change output's
 * price over its own); else a change output of at least MIN_OUTPUT_VALUE is kept and the fee is the price of those
 * bytes, which covers change of LEAST_CHANGE or more and, past `cap`, smaller change that is a valid output, as
 * assemble keeps it. A change output is not chosen where it would pass MAX_TX_OUTPUTS or `maxBytes` (MAX_TX_BYTES), and
 * no shape past `maxBytes`.
 */
export function fitShape(s: Shape, n: number, total: number, sumOut: number, sole: boolean, cap: number, maxBytes = MAX_TX_BYTES): number | null {
  const avail = total - sumOut, withChange = nodeFeeFloor(bytesOf(s, n, true));
  const change = s.outputs < MAX_TX_OUTPUTS && bytesOf(s, n, true) <= maxBytes;
  if (sole) return change && avail - withChange >= MIN_OUTPUT_VALUE && withChange <= cap ? withChange : null;
  if (bytesOf(s, n, false) <= maxBytes && avail >= nodeFeeFloor(bytesOf(s, n, false)) && avail <= cap && avail < withChange + LEAST_CHANGE) return avail;
  return change && avail - withChange >= MIN_OUTPUT_VALUE && withChange <= cap ? withChange : null;
}

export interface Coin { txid: string; vout: number; value: number }

/**
 * One pass over `pool`, largest first: the first prefix that fitShape pays is the answer with its fee. Null when no
 * prefix of at most MAX_TX_INPUTS coins pays. `cap(total)` is the max-fee backstop for an input total; `maxBytes` is
 * fitShape's.
 */
export function pricedTake(pool: Coin[], s: Shape, sumOut: number, sole: boolean, cap: (total: number) => number, maxBytes = MAX_TX_BYTES): { inputs: Coin[]; total: number; fee: number } | null {
  const inputs: Coin[] = [];
  let total = 0;
  for (const x of [...pool].sort((a, b) => b.value - a.value)) {
    const n = inputs.length;
    if (n >= MAX_TX_INPUTS) return null;
    total += x.value;
    if (!Number.isSafeInteger(total)) return null;
    inputs.push({ txid: x.txid, vout: x.vout, value: x.value });
    const fee = fitShape(s, n + 1, total, sumOut, sole, cap(total), maxBytes);
    if (fee !== null) return { inputs, total, fee };
  }
  return null;
}

/** The least a transaction's one output holds where no other output is asked for (the change is then that output):
 *  MIN_OUTPUT_VALUE when the rules from H bind (`pq`), else 1, as the node refuses a transaction with no outputs. */
export const soleFloor = (pq: boolean): number => (pq ? MIN_OUTPUT_VALUE : 1);

/**
 * The change and fee signed when `change` is left over `fee` beside `outputs` asked outputs. From H (`pq`) change under
 * LEAST_CHANGE is added to the fee where the sum is within `cap`; past `cap` change of at least MIN_OUTPUT_VALUE stays
 * an output, and smaller change is stranded: null, the selection needs another coin. Below H, with no asked output (the
 * change is then the one output, soleFloor) and with no change, the change and fee as given.
 */
export function settle(change: number, fee: number, cap: number, outputs: number, pq: boolean): { change: number; fee: number } | null {
  if (!pq || outputs === 0 || change <= 0 || change >= LEAST_CHANGE) return { change, fee };
  if (fee + change <= cap) return { change: 0, fee: fee + change };
  return change < MIN_OUTPUT_VALUE ? null : { change, fee };
}

const amount = (name: string, v: unknown): number => {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) throw new RangeError(`${name} must be a non-negative safe integer, not ${String(v)}`);
  return v;
};
const pqAt = (fn: string, at: BuildAt): boolean => {
  const rules = rulesAt(at);
  if ("error" in rules) throw new RangeError(`${fn}: ${rules.error}`);
  return rules.pq;
};

/**
 * From H, the fee buildSendVerified and buildKeyRecordVerified compute for a transaction of `shape` (shapeOf) spending
 * `inputs` coins worth `total` to outputs summing `sumOut`: a node's default price of its bytes with a change output of
 * at least LEAST_CHANGE, or without one, the remainder to the fee, while that is under LEAST_CHANGE plus one change
 * output's price; past `cap` (the max-fee backstop, csd-tx feeCap of the total unless the caller names one) change that
 * is a valid output stays one. With no asked output the change is the one output and holds MIN_OUTPUT_VALUE. Null when
 * the coins do not pay it within `cap` or MAX_TX_BYTES. Throws a RangeError unless `inputs` is from 1 to MAX_TX_INPUTS and
 * the amounts are non-negative safe integers. It is the fee from H and takes no height: below H the builders compute no
 * fee, it is the caller's. It is the fee arithmetic alone; a caller still makes the builders' other checks (each asked
 * output at least MIN_OUTPUT_VALUE, then settleChange on the change it leaves, the signed bytes at the price).
 */
export function shapeFee(shape: Shape, p: { inputs: number; total: number; sumOut: number; cap: number }): number | null {
  const n = p.inputs;
  if (!Number.isSafeInteger(n) || n < 1 || n > MAX_TX_INPUTS) throw new RangeError(`inputs must be from 1 to ${MAX_TX_INPUTS}, not ${String(n)}`);
  return fitShape(shape, n, amount("total", p.total), amount("sumOut", p.sumOut), shape.outputs === 0, amount("cap", p.cap));
}

/**
 * The change and fee a builder signs for a transaction at `at` (BuildAt) with `outputs` asked outputs when `change` is
 * left over `fee`: settle, from H change under LEAST_CHANGE added to the fee within `cap` (csd-tx feeCap of the input
 * total unless the caller names one), null for change under MIN_OUTPUT_VALUE that cannot be added (it needs another
 * coin). With no asked output (`outputs` 0) it decides nothing and returns the change and fee as given, under the floor
 * too: the change is then the one output, which the caller checks against soleOutputFloor. It is the change rule alone;
 * a caller still makes the checks around it, as the builders do: every asked output at least MIN_OUTPUT_VALUE from H and
 * the fee it starts from within `cap`. Throws a RangeError when `at` names H and no height, or on an amount that is not
 * a non-negative safe integer.
 */
export function settleChange(p: { change: number; fee: number; cap: number; outputs: number }, at: BuildAt): { change: number; fee: number } | null {
  const pq = pqAt("settleChange", at);
  return settle(amount("change", p.change), amount("fee", p.fee), amount("cap", p.cap), amount("outputs", p.outputs), pq);
}

/** soleFloor at `at` (BuildAt): what the one output of a transaction with no other output holds at least, 1 below H and
 *  MIN_OUTPUT_VALUE from it. The builders select for it and refuse a sole output under it; a caller assembling its own
 *  does both. Throws a RangeError when `at` names H and no height. */
export function soleOutputFloor(at: BuildAt): number {
  return soleFloor(pqAt("soleOutputFloor", at));
}
