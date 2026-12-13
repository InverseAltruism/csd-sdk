// Codes no event can produce; each guards a state the rules around it rule out:
//   NAME_RECLAIMED: the pay-now reclaim of a lapsed name below V26, while the earliest lapse falls far above V26;
//   NAME_RESERVATION_EXPIRED: the sweep before each event drops a reservation past finalizeBy, so a late finalize finds
//     none (the cases nfinalize-after-finalize-by and recapture-finalize-after-finalize-by pin NAME_NO_RESERVATION);
//   NAME_NOT_LAPSED: nothing renews, re-registers or re-anchors a lapsed record before its recapture finalize;
//   INVARIANT_BROKEN: an open offer's name or give lock is never missing.
// codes.test.ts checks that codes.json reaches every other code and none of these; unreadfee.test.ts reads it too.
import type { ReasonCode } from "../../src/index.js";

export const UNREACHABLE_CODES: ReadonlySet<ReasonCode> = new Set<ReasonCode>(["NAME_RECLAIMED", "NAME_RESERVATION_EXPIRED", "NAME_NOT_LAPSED", "INVARIANT_BROKEN"]);
