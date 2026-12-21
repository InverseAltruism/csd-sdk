// The reason codes of the applied log and of record validation (CONVENTION §40). A code names the rule that decided a
// record and is stable: never renamed, reused or removed. The note text beside it is diagnostic and may change. Not
// consensus: resolve() writes codes into the applied log, which canonicalState leaves out.
import type { AppliedEvent } from "./types.js";

// Each code and its outcome, in the order of the §40 table. An entry's `ok` is true exactly when its code is "applied".
const TABLE = {
  TOKEN_DEPLOYED: "applied",
  TOKEN_MINTED: "applied",
  TOKEN_TRANSFERRED: "applied",
  TOKEN_META_SET: "applied",
  NAME_COMMITTED: "applied",
  NAME_REGISTERED: "applied",
  NAME_REGISTERED_DISPLACED: "applied",
  NAME_RESERVED: "applied",
  NAME_RESERVED_DISPLACED: "applied",
  NAME_RECAPTURE_RESERVED: "applied",
  NAME_RECAPTURE_RESERVED_DISPLACED: "applied",
  NAME_RECLAIMED: "applied",
  NAME_FINALIZED: "applied",
  NAME_RECAPTURE_FINALIZED: "applied",
  NAME_TRANSFERRED: "applied",
  NAME_ADDR_SET: "applied",
  NAME_PROFILE_SET: "applied",
  NAME_RENEWED: "applied",
  OFFER_CREATED: "applied",
  OFFER_BULK_CANCELLED: "applied",
  OFFER_CANCELLED: "applied",
  BID_CREATED: "applied",
  BID_CANCELLED: "applied",
  FILL_APPLIED: "applied",
  FILL_PARTIAL: "applied",
  CLAIM_GRANTED: "applied",
  GATE_NOT_ACTIVE: "refused",
  CLAIM_LEGACY_SUNSET: "refused",
  TOKEN_TICKER_TAKEN: "refused",
  TOKEN_UNKNOWN: "refused",
  TOKEN_NOT_ISSUER: "refused",
  TOKEN_SUPPLY_EXHAUSTED: "refused",
  TOKEN_MINT_AMOUNT_REQUIRED: "refused",
  TOKEN_BALANCE_LOW: "refused",
  TREASURY_FEE_UNPAID: "refused",
  NAME_NO_COMMIT: "refused",
  NAME_SALT_REQUIRED: "refused",
  NAME_TAKEN_EARLIER: "refused",
  NAME_TAKEN_PURCHASED: "refused",
  NAME_SALT_MISMATCH: "refused",
  NAME_FINALIZE_TOO_EARLY: "refused",
  NAME_RESERVATION_EXPIRED: "refused",
  NAME_NOT_LAPSED: "refused",
  NAME_NO_RESERVATION: "refused",
  NAME_NOT_OWNER: "refused",
  NAME_PENDING: "refused",
  NAME_LAPSED: "refused",
  NAME_NO_LIVE_LEASE: "refused",
  NAME_GRACE_OWNER_ONLY: "refused",
  NAME_LOCKED: "refused",
  NAME_TOO_YOUNG: "refused",
  OFFER_LEASE_TOO_SHORT: "refused",
  OFFER_TAKER_REQUIRED: "refused",
  OFFER_PAYTO_TREASURY: "refused",
  OFFER_UNKNOWN: "refused",
  OFFER_NOT_OPEN: "refused",
  OFFER_NOT_SELLER: "refused",
  OFFER_FIRM_QUOTE: "refused",
  OFFER_CANCEL_HOLD_LIVE: "refused",
  OFFER_CLOSED_BEFORE_CANCEL: "refused",
  BID_NOT_BIDDER: "refused",
  BID_NOT_OPEN: "refused",
  EXPIRY_UNSAFE: "refused",
  EXPIRY_PAST: "refused",
  EXPIRY_TOO_LONG: "refused",
  FILL_FCLAIM_NOT_CURRENT: "refused",
  FILL_NOT_TAKER: "refused",
  FILL_NO_TOKEN_MARKER: "refused",
  FILL_OPEN_LANE_CLOSED: "refused",
  FILL_WRONG_TARGET: "refused",
  FILL_NO_LIVE_CLAIM: "refused",
  FILL_BELOW_MIN: "refused",
  FILL_ZERO_DELIVERY: "refused",
  FILL_UNDERPAID: "refused",
  FILL_REBATE_UNPAID: "refused",
  CLAIM_TAKER_BOUND: "refused",
  CLAIM_TOKEN_PRICED: "refused",
  CLAIM_HOLD_LIVE: "refused",
  CLAIM_COOLDOWN: "refused",
  CLAIM_OUTLIVES_OFFER: "refused",
  CLAIM_TOO_FAR_AHEAD: "refused",
  CAP_PENDING_RESERVATIONS: "refused",
  CAP_PENDING_RECAPTURES: "refused",
  CAP_LIVE_HOLDS: "refused",
  INVARIANT_BROKEN: "refused",
  RECORD_TOO_LARGE: "refused",
  RECORD_NOT_OBJECT: "refused",
  RECORD_NOT_CANONICAL: "refused",
  RECORD_HASH_MISMATCH: "refused",
  RECORD_LONE_SURROGATE: "refused",
  RECORD_NOT_V1: "refused",
  RECORD_UNKNOWN_TYPE: "refused",
  RECORD_EXTRA_KEY: "refused",
  RECORD_BAD_SHAPE: "refused",
  RECORD_SAME_TOKEN: "refused",
  RECORD_BAD_TICKER: "refused",
  RECORD_BAD_NAME: "refused",
  RECORD_NAME_RESERVED: "refused",
  RECORD_BAD_ADDRESS: "refused",
  RECORD_BAD_AMOUNT: "refused",
  RECORD_AMOUNT_TOO_LARGE: "refused",
  RECORD_AMOUNT_ZERO: "refused",
  RECORD_MIN_ABOVE_WANT: "refused",
  RECORD_BAD_HASH: "refused",
  RECORD_BAD_SALT: "refused",
  RECORD_BAD_DECIMALS: "refused",
  RECORD_BAD_MINT_MODE: "refused",
  RECORD_BAD_TEXT: "refused",
  RECORD_BAD_TS: "refused",
  RECORD_PROFILE_TOO_MANY_KEYS: "refused",
  RECORD_PROFILE_BAD_KEY: "refused",
  RECORD_PROFILE_BAD_VALUE: "refused",
  RECORD_PROFILE_VALUE_TOO_LONG: "refused",
  FEE_BELOW_MINIMUM: "refused",
} as const satisfies Record<string, "applied" | "refused">;

/** A reason code of the applied log or of record validation. */
export type ReasonCode = keyof typeof TABLE;
/** The codes of an applied record (`ok: true`). */
export type AppliedCode = { [K in ReasonCode]: (typeof TABLE)[K] extends "applied" ? K : never }[ReasonCode];
/** The codes of a refused record (`ok: false`). */
export type RefusalCode = Exclude<ReasonCode, AppliedCode>;
/** The codes of a record that does not parse (explainRecord, RecordError, the log's `invalid` entries). */
export type RecordCode = Extract<ReasonCode, `RECORD_${string}`>;

/** Every code, in table order. */
export const REASON_CODES: readonly ReasonCode[] = Object.freeze(Object.keys(TABLE) as ReasonCode[]);
/** Each code's outcome. A reader meets codes added after its release, so it classifies an unknown code by the entry's `ok`. */
export const REASON_CODE_OUTCOME: Readonly<Record<ReasonCode, "applied" | "refused">> = Object.freeze({ ...TABLE });
/** The refusals CONVENTION §40 calls caps: per-address rules that count the proposer's other names or offers. */
export const CAP_CODES = Object.freeze(["CAP_PENDING_RESERVATIONS", "CAP_PENDING_RECAPTURES", "CAP_LIVE_HOLDS"] as const satisfies readonly RefusalCode[]);
/** The refusals whose rule writes state a later rule reads before it refuses (CONVENTION §42): NAME_NOT_LAPSED drops the
 *  recapture reservation. Every other refusal leaves the state as a void record does; test/unreadfee.test.ts checks
 *  that for each refusal a vector reaches. */
export const REFUSALS_THAT_WRITE = Object.freeze(["NAME_NOT_LAPSED"] as const satisfies readonly RefusalCode[]);
/** Whether a log entry's record changed state a later rule reads: applied, or refused by a rule in REFUSALS_THAT_WRITE. */
export const decidesState = (e: Pick<AppliedEvent, "ok" | "code">): boolean =>
  e.ok || (REFUSALS_THAT_WRITE as readonly string[]).includes(e.code ?? "");
