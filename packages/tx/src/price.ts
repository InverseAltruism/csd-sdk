// From the fork height H, the fee a Verified builder computes when the caller gives none: a node's default price
// (csd-codec nodeFeeFloor) for the transaction's own bytes, found from its shape in one pass over the coins, before
// anything is signed.
import { type App, type TxOutput, serialize, MAX_TX_BYTES, MAX_TX_INPUTS, MAX_TX_OUTPUTS, MIN_OUTPUT_VALUE, DEFAULT_MIN_FEE_TX, nodeFeeFloor } from "@inversealtruism/csd-codec";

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
