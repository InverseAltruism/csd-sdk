// CONVENTION §42, a reader that has not read a fee: of the events at or above H that carry none, only those whose record
// the replay applies when each is taken at its kind's minimum decide state (resolve()'s unreadFee "by-rule"). A reader
// proves those fees and may leave the rest unread: their other rules refuse them, and a refused record changes nothing
// a later rule reads, whatever it paid.
import { eventId, replayUnread, FeeUnknownError, type ResolveOptions } from "./resolve.js";
import type { ChainEvent } from "./types.js";

/** The ids of the events at or above H that carry no fee and decide state when each is taken at its kind's minimum, in
 *  apply order. Empty: resolve() with unreadFee "by-rule" returns. Throws as resolve() does on a malformed fee or H. */
export function feesThatDecide(events: readonly ChainEvent[], tipHeight: number, opts: ResolveOptions = {}): string[] {
  return replayUnread(events, tipHeight, { pqHeight: opts.pqHeight }).deciding.map(eventId);
}

/** Asks `read` for the fees of the events feesThatDecide names (one event per id, one fee per event, in the order
 *  given), attaches each fee to every event of its id that carries none and repeats until it names none; returns the
 *  events with the fees read. A throw from `read` propagates; a fee given as undefined throws FeeUnknownError, an
 *  answer of another length throws. Each round reads at least one fee, so it ends. */
export async function readDecidingFees<E extends ChainEvent>(
  events: readonly E[], tipHeight: number, read: (need: readonly E[]) => Promise<readonly (string | undefined)[]>, opts: ResolveOptions = {},
): Promise<E[]> {
  let out = [...events];
  for (;;) {
    const ids = new Set(feesThatDecide(out, tipHeight, opts));
    if (ids.size === 0) return out;
    // one event per id: the copies of a transaction share its fee
    const need: E[] = [], asked = new Set<string>();
    for (const e of out) if (e.fee === undefined && ids.has(eventId(e)) && !asked.has(eventId(e))) { asked.add(eventId(e)); need.push(e); }
    const fees = await read(need);
    if (fees.length !== need.length) throw new Error(`readDecidingFees: ${fees.length} fees read for ${need.length} events`);
    const got = new Map<string, string>();
    need.forEach((e, i) => {
      const fee = fees[i];
      if (fee === undefined) throw new FeeUnknownError("absent", eventId(e), e.height);
      got.set(eventId(e), fee);
    });
    out = out.map((e) => (e.fee === undefined && got.has(eventId(e)) ? ({ ...e, fee: got.get(eventId(e)) } as E) : e));
  }
}
