// From the fork height H, the fee a Verified builder computes when the caller gives none: a node's default price
// (csd-codec nodeFeeFloor) for the transaction's own bytes, found from its shape in one pass over the coins, before
// anything is signed.
import { type App, type TxOutput, serialize, MAX_TX_INPUTS, MIN_OUTPUT_VALUE, DEFAULT_MIN_FEE_TX, nodeFeeFloor } from "@inversealtruism/csd-codec";

/** From H the least change a builder keeps: a node's default flat price and the output floor together (csd-codec
 *  DEFAULT_MIN_FEE_TX + MIN_OUTPUT_VALUE, 110,000 base units), so the change can later be spent alone at that price.
 *  Smaller change is added to the fee, except where the change is the transaction's one output. */
export const LEAST_CHANGE = DEFAULT_MIN_FEE_TX + MIN_OUTPUT_VALUE;

/** A transaction's size by its shape: its asked outputs and app, then per input and per change output. `areas` are the
 *  signature areas' lengths, the first input's and every later one's (csd-slh's signer writes 7,889 and 1). The parts
 *  come from csd-codec serialize, so no encoding length is restated here. */
export interface Shape { readonly base: number; readonly perInput: number; readonly perOutput: number; readonly areas: readonly [number, number] }

export function shapeOf(outs: TxOutput[], app: App, areas: readonly [number, number]): Shape {
  const size = (inputs: number, outputs: TxOutput[]): number => serialize({
    version: 1, locktime: 0, app, outputs,
    inputs: Array.from({ length: inputs }, () => ({ prevTxid: `0x${"00".repeat(32)}`, vout: 0, scriptSig: "0x" })),
  }).length;
  const base = size(0, outs);
  return { base, perInput: size(1, outs) - base, perOutput: size(0, [...outs, { value: 0, scriptPubkey: `0x${"00".repeat(20)}` }]) - base, areas };
}

/** The bytes of `shape` with `n` inputs and a change output or none. */
export const bytesOf = (s: Shape, n: number, change: boolean): number =>
  s.base + n * s.perInput + (n > 0 ? s.areas[0] + (n - 1) * s.areas[1] : 0) + (change ? s.perOutput : 0);

/**
 * The fee of `n` inputs worth `total` for outputs summing `sumOut`, or null when they do not pay it within `cap`. With
 * no asked output (`sole`) the change is the one output and holds at least MIN_OUTPUT_VALUE. Otherwise both shapes:
 * with a change output of at least LEAST_CHANGE, the fee is the price of those bytes; without one, the remainder after
 * the outputs is the fee, at least the price of the smaller bytes and within `cap`. So the remainder that goes to the
 * fee is under LEAST_CHANGE plus the price of one change output. Where that remainder passes `cap`, change of at least
 * MIN_OUTPUT_VALUE stays an output, as assemble keeps it.
 */
export function fitShape(s: Shape, n: number, total: number, sumOut: number, sole: boolean, cap: number): number | null {
  const avail = total - sumOut, withChange = nodeFeeFloor(bytesOf(s, n, true));
  if (sole) return avail - withChange >= MIN_OUTPUT_VALUE && withChange <= cap ? withChange : null;
  if (avail - withChange >= LEAST_CHANGE && withChange <= cap) return withChange;
  if (avail >= nodeFeeFloor(bytesOf(s, n, false)) && avail <= cap) return avail;
  return avail - withChange >= MIN_OUTPUT_VALUE && withChange <= cap ? withChange : null;
}

export interface Coin { txid: string; vout: number; value: number }

/**
 * One pass over `pool`, largest first (selectInputs' order): a coin is taken while it adds more than a node's price
 * of its own bytes, and the first prefix that fitShape pays is the answer with its fee. A coin worth no more than its
 * bytes ends the pass: every later coin is no larger and costs no less, so no longer prefix pays; this bounds the work
 * and changes no answer. Null when no prefix pays or one would pass MAX_TX_INPUTS (assemble refuses one past
 * MAX_TX_BYTES). `cap(total)` is the max-fee backstop for an input total.
 */
export function pricedTake(pool: Coin[], s: Shape, sumOut: number, sole: boolean, cap: (total: number) => number): { inputs: Coin[]; total: number; fee: number } | null {
  const inputs: Coin[] = [];
  let total = 0;
  for (const x of [...pool].sort((a, b) => b.value - a.value)) {
    const n = inputs.length;
    if (n >= MAX_TX_INPUTS) return null;
    if (n > 0) {
      const cost = (change: boolean) => nodeFeeFloor(bytesOf(s, n + 1, change)) - nodeFeeFloor(bytesOf(s, n, change));
      if (x.value <= Math.min(cost(true), cost(false))) return null;
    }
    total += x.value;
    if (!Number.isSafeInteger(total)) return null;
    inputs.push({ txid: x.txid, vout: x.vout, value: x.value });
    const fee = fitShape(s, n + 1, total, sumOut, sole, cap(total));
    if (fee !== null) return { inputs, total, fee };
  }
  return null;
}
