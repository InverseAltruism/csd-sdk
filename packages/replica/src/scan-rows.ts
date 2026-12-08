// The Scanner's reading of csd-indexer answers: every row field an event or a transaction is built from, validated
// here before it reaches resolve(). A row no event can be built from throws; scanner.ts decides what the scan does then.
import { MAX_TX_OUTPUTS } from "@inversealtruism/csd-codec";
import { ADDR_RE } from "@inversealtruism/cairnx-core";

// A consensus-order scalar (block height / tx pos) from an indexer row MUST be a real non-negative safe
// integer: it feeds the resolver's ordinal SORT (height, then pos), so a NaN would make event ORDER
// implementation-defined = silently nondeterministic state. Fail loud like the tipHeight guard in pull() (wrong
// state is worse than no state); the honest indexer returns JSON integers so no real feed is affected.
export const reqOrd = (v: unknown, what: string): number => {
  // Accept only a real number or a plain decimal STRING; reject null/array/bool/hex that Number() would
  // silently coerce (null->0, [5]->5); an honest indexer sends JSON integers, so this rejects only garbage.
  if (typeof v !== "number" && !(typeof v === "string" && /^[0-9]+$/.test(v)))
    throw new Error(`indexer row has a non-integer ${what} (${String(v)}): refusing to resolve from an unordered feed`);
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n < 0) throw new Error(`indexer row has an out-of-range ${what} (${String(v)}): refusing to resolve from an unordered feed`);
  return n;
};

// An expiry EPOCH from an indexer row. Deliberately NOT reqOrd: the indexer CLAMPS attacker-chosen u64
// epochs to a 2^53 sentinel that the resolver then rejects PER-RECORD
// ("expiresEpoch out of safe-integer range"), so an isSafeInteger throw here would
// let any proposer freeze the WHOLE resolver for one 0.25-CSD anchor (the scan aborts → state stale
// forever). So: accept a number or a plain decimal string, throw only on NaN/negative/absent/wrong-type
// (absence never occurs in an honest feed), and PASS unsafe ints (≥ 2^53) through UNCHANGED so the
// resolver's per-record guard fires instead of a scan-wide abort.
export const reqEpoch = (v: unknown, what: string): number => {
  if (typeof v !== "number" && !(typeof v === "string" && /^[0-9]+$/.test(v)))
    throw new Error(`indexer row has a non-numeric ${what} (${String(v)}): refusing to resolve from a malformed feed`);
  const n = Number(v);
  if (Number.isNaN(n) || n < 0) throw new Error(`indexer row has an out-of-range ${what} (${String(v)}): refusing to resolve from a malformed feed`);
  return n;
};

export interface RawProposal {
  txid: string; payload_hash: string; uri: string; expires_epoch: number;
  proposer: string; height: number;
}
export interface RawAttest { txid: string; attester: string; score: number; confidence?: number; height: number }

/** A proposal row's record fields as the indexer reports them; throws on a field no event can be built from. */
export const proposalFields = (row: RawProposal) => ({
  proposer: (row.proposer ?? "").toLowerCase(), uri: row.uri, payloadHash: (row.payload_hash ?? "").toLowerCase(),
  expiresEpoch: reqEpoch(row.expires_epoch, "proposal expires_epoch"), // sentinel-tolerant, see reqEpoch
});
/** An attestation row's record fields as the indexer reports them; throws on a field no event can be built from. */
export const attestFields = (row: RawAttest) => ({
  // score via reqOrd (fail loud, unlike expires_epoch): score is a consensus u32 the indexer's
  // clampInt guarantees safe in an honest feed; a NaN here means a lying indexer, abort loud.
  attester: row.attester.toLowerCase(), score: reqOrd(row.score, "attest score"),
  // confidence gates token-debiting fills (CONF_TOKEN_FILL): default 0, never a fill marker
  confidence: Number.isSafeInteger(Number(row.confidence)) && Number(row.confidence) >= 0 ? Number(row.confidence) : 0,
});
/** Whether an event can be built from a chain-order feed row's record fields: a row it cannot makes the scan pull in
 *  full, which reads the record from the legacy endpoints instead. */
export const feedFieldsOk = (kind: "proposals" | "attestations", row: Record<string, unknown>): boolean => {
  try {
    if (kind === "proposals") proposalFields(row as unknown as RawProposal);
    else attestFields(row as unknown as RawAttest);
    return true;
  } catch { return false; }
};

/** A feed row's height or position, or null for anything reqOrd refuses. */
export const feedOrd = (v: unknown): number | null => {
  try { return reqOrd(v, "feed position"); } catch { return null; }
};

/** The answer the indexer gives for /tx/:id: the place of a mined transaction and its outputs. */
export interface TxAnswer { pos: number; height: number; outputs: { addr: string; value: number }[] }

/** A /tx answer validated: its outputs that a payment or fee check can read, its position and height as reqOrd takes them. */
export function txAnswerOf(t: TxAnswer): TxAnswer {
  // Harden against a malicious/buggy indexer. Outputs feed fee/payment checks, so each is
  // tightly validated: value a NON-NEGATIVE SAFE INTEGER as a real number (NOT a hex/decimal
  // string that BigInt would silently mis-parse), addr a real 0x-40-hex (an empty/missing addr
  // would create a phantom "" payment bucket). A malformed output is SKIPPED, never throws,
  // dropping outputs is CONSERVATIVE (it can only make a payment look smaller → a fill/fee that
  // truly wasn't covered gets rejected), and one weird tx can't DoS the whole scan.
  // consensus admits at most MAX_TX_OUTPUTS outputs, so a listed output past them is in no transaction
  const raw = Array.isArray(t.outputs) ? t.outputs.slice(0, MAX_TX_OUTPUTS) : [];
  const outputs: { addr: string; value: number }[] = [];
  for (const o of raw) {
    if (typeof o.value !== "number" || !Number.isSafeInteger(o.value) || o.value < 0) continue;
    const addr = String(o.addr ?? "").toLowerCase();
    if (!ADDR_RE.test(addr)) continue; // cairnx-core's address regex
    outputs.push({ addr, value: o.value });
  }
  // height via reqOrd (fail loud): the old `Number(t.height) || height` row-fallback could only mask
  // garbage, the indexer serves /tx/:id for MINED txs only (mempool 404s), so an honest feed always
  // carries a real height and the fallback never fired.
  return { pos: reqOrd(t.pos, "tx pos"), height: reqOrd(t.height, "tx height"), outputs };
}
