import { isHeight, isPqHeight, PQ_HEIGHT } from "@inversealtruism/csd-codec";

/**
 * Where a transaction is built. `height`: the block it is built for, for a transaction sent now the next block.
 * `pqHeight`: H, the fork height (csd-codec PQ_HEIGHT when omitted, null while unnamed). The rules from H apply when H
 * is named and `height` is at or above it; while H is unnamed `height` is not read, and with H named it is required.
 */
export interface BuildAt { height?: number; pqHeight?: number | null }

/** Whether the rules from H bind a transaction built at `at`, or why `at` does not say. */
export function rulesAt(at: BuildAt): { pq: boolean } | { error: string } {
  const h: unknown = at.pqHeight === undefined ? PQ_HEIGHT : at.pqHeight;
  if (!isPqHeight(h)) return { error: `pqHeight must be a height above 0 or null, not ${String(h)}` };
  if (h === null) return { pq: false };
  const height: unknown = at.height;
  if (!isHeight(height))
    return { error: `the fork height ${h} is named, so height, the height of the block the transaction is built for, is required (not ${String(height)}): the rules differ on its two sides` };
  return { pq: height >= h };
}
