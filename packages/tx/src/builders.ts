// The public builders: their arguments checked, then the pure or the Verified path of assemble.ts.
import { type TxOutput, isWellFormedUtf16, MAX_DOMAIN_BYTES, MAX_URI_BYTES, MIN_FEE_PROPOSE, MIN_FEE_ATTEST, KEY_RECORD_DOMAIN, KEY_RECORD_URI, KEY_RECORD_EXPIRY_MAX, epochOf, isHeight, isKeyRecordsFrom, KEY_RECORDS_FROM } from "@inversealtruism/csd-codec";
import { keyCommitment } from "@inversealtruism/csd-crypto";
import { type BuildAt, rulesAt } from "./at.js";
import { type Utxo, type InputVerifier } from "./select.js";
import { type SignWith, signerOf } from "./signer.js";
import { type BuildResult, MAX_FEE_BACKSTOP, validateOuts, selectAndAssemble, verifiedBuild } from "./assemble.js";

// Every public builder reads its options once, on entry, into a plain snapshot: each field, each output's and each
// coin's fields, and the key record's `next`. Its checks, caps and assembly read only the snapshot, so the values that
// pass a check are the values signed, whatever a getter answers later. A signer object and the `verify` callback stay
// the caller's: each is read once from the options, and signerOf reads the signer's fields once.
type ValueOut = { to: string; value: number };
// An `outputs` or `utxos` that is not an array is passed on as given, so it is refused or fails where it was before.
const outsOf = (outputs: ValueOut[] | undefined): ValueOut[] | undefined =>
  !Array.isArray(outputs) ? outputs : outputs.map((o) => { const { to, value } = o; return { to, value }; });
const coinsOf = (utxos: Utxo[]): Utxo[] => !Array.isArray(utxos) ? utxos : utxos.map((u) => {
  const { txid, vout, value, confirmations, coinbase } = u;
  return { txid, vout, value, confirmations, coinbase };
});
const atOf = (p: BuildAt): BuildAt => { const { height, pqHeight } = p; return { height, pqHeight }; };
const keyOf = (p: SignWith): SignWith => { const { priv, signer } = p; return { priv, signer } as SignWith; };

/**
 * H2: the UTXO-VALUE-1-protected send. Selects by reported UTXO values, then VERIFIES the real value
 * of the selected inputs against the chain via `verify` (e.g. `verifyInputValues` from
 * @inversealtruism/csd-client, which recomputes each source tx's txid so a lying RPC cannot under-report),
 * and computes change from the VERIFIED total. A hostile/buggy RPC that under-reports an input can no
 * longer make change too small and silently burn the difference as an implicit fee. Fail-CLOSED: if any
 * source can't be verified, or the verified total is short, it returns an error and signs nothing.
 * RPC-facing callers (wallet, cairn-sdk) should prefer this over the pure `buildSend`. From H a `fee` left out is a
 * node's default price of the transaction's shape (computedFee).
 */
export async function buildSendVerified(p: { outputs: ValueOut[]; fee?: number; utxos: Utxo[]; verify: InputVerifier; maxFee?: number } & BuildAt & SignWith): Promise<BuildResult> {
  const { fee, maxFee, verify } = p, outputs = outsOf(p.outputs), utxos = coinsOf(p.utxos), at = atOf(p), key = keyOf(p);
  const rules = rulesAt(at);
  if ("error" in rules) return { ok: false, error: rules.error };
  if (!outputs?.length) return { ok: false, error: "at least one output required" };
  for (const o of outputs) if (!(Number(o.value) > 0)) return { ok: false, error: "each send amount must be positive" };
  const outs: TxOutput[] = outputs.map((o) => ({ value: Number(o.value), scriptPubkey: String(o.to) }));
  const v = validateOuts(outs, fee, maxFee, rules.pq, rules.pq);
  if (!v.ok) return v;
  const so = signerOf(key);
  if ("error" in so) return { ok: false, error: so.error };
  return verifiedBuild({ utxos, verify }, outs, v.sumOut, fee, { type: "None" }, 0, so, maxFee, rules.pq);
}

/**
 * @deprecated Use `buildSendVerified`. This builder trusts the RPC-reported UTXO values, so an RPC that
 * under-reports a coin makes the change too small and the difference is burned as fee.
 *
 * Build + sign a 1→many transfer (None app). Change → sender.
 * `maxFee` (optional) overrides the generous max-fee backstop: pass it only to deliberately
 * authorize a fee above the default cap (default: max(1 CSD, 10% of inputs)).
 */
export function buildSend(p: { outputs: ValueOut[]; fee: number; utxos: Utxo[]; priv: string; maxFee?: number } & BuildAt): BuildResult {
  const { fee, maxFee } = p, outputs = outsOf(p.outputs), utxos = coinsOf(p.utxos), at = atOf(p), key = keyOf(p as SignWith);
  const rules = rulesAt(at);
  if ("error" in rules) return { ok: false, error: rules.error };
  if (!outputs?.length) return { ok: false, error: "at least one output required" };
  for (const o of outputs) if (!(Number(o.value) > 0)) return { ok: false, error: "each send amount must be positive" };
  const outs: TxOutput[] = outputs.map((o) => ({ value: Number(o.value), scriptPubkey: String(o.to) }));
  return selectAndAssemble(utxos, outs, fee, { type: "None" }, key as { priv: string }, maxFee, rules.pq);
}

// Consensus fact F4: a Propose/Attest tx's value outputs are UNRESTRICTED: one tx can carry an
// app payload AND pay arbitrary addresses. That is the chain's native delivery-versus-payment
// kernel (a CairnX "fill" = an Attest whose same tx pays the seller; a fee-bearing record = a
// Propose whose same tx pays the treasury). `outputs` makes that shape first-class so consumers
// stop re-implementing the validate→select→change→sign pipeline (and silently losing this
// file's hardening, e.g. the feerate floor).
const valueOuts = (outputs?: ValueOut[]): TxOutput[] | { error: string } => {
  const outs: TxOutput[] = [];
  for (const o of outputs ?? []) {
    if (!(Number(o.value) > 0)) return { error: "each value output must be positive" };
    outs.push({ value: Number(o.value), scriptPubkey: String(o.to) });
  }
  return outs;
};

// B8-sdklow: the node caps a Propose's app-payload strings by UTF-8 BYTE length (params/mod.rs:
// MAX_DOMAIN_BYTES=128, MAX_URI_BYTES=512) and rejects the tx at the mempool boundary. Refuse at BUILD
// time (reject-more; a signed-but-unbroadcastable tx is a silent trap). Shared by buildPropose and
// buildProposeVerified so the two lanes cannot drift.
const utf8Len = (s: string): number => new TextEncoder().encode(s).length;
const proposeCapError = (domain: string, uri: string): string | null => {
  if (!isWellFormedUtf16(domain)) return "domain contains an unpaired surrogate (no UTF-8 encoding) - the codec refuses to serialize it";
  if (!isWellFormedUtf16(uri)) return "uri contains an unpaired surrogate (no UTF-8 encoding) - the codec refuses to serialize it";
  const d = utf8Len(domain);
  if (d > MAX_DOMAIN_BYTES) return `domain is ${d} UTF-8 bytes (> MAX_DOMAIN_BYTES=${MAX_DOMAIN_BYTES}) - the node rejects this tx`;
  const u = utf8Len(uri);
  if (u > MAX_URI_BYTES) return `uri is ${u} UTF-8 bytes (> MAX_URI_BYTES=${MAX_URI_BYTES}) - the node rejects this tx`;
  return null;
};

// The generic Propose builders write locktime 0; a record in the key topic is built only by buildKeyRecordVerified.
const keyTopicError = (domain: string): string | null =>
  domain === KEY_RECORD_DOMAIN ? `a record in the key topic ${KEY_RECORD_DOMAIN} is built only by buildKeyRecordVerified. Nothing was signed.` : null;

/** Build + sign a Propose. Optional `outputs` ride in the SAME tx (atomic payment + record). `maxFee` overrides the backstop.
 *  The record builders take the caller's fee at every height: at least MIN_FEE_PROPOSE (MIN_FEE_ATTEST) below H, at
 *  least the rules' floor from H (csd-codec rulesFeeFloor). A `cairnx:v1` record pays the convention's minimum,
 *  cairnx-core CONVENTION_MIN_FEE_PROPOSE (CONVENTION_MIN_FEE_ATTEST), which these builders do not check. */
export function buildPropose(p: { domain: string; payloadHash: string; uri: string; expiresEpoch: number; fee: number; utxos: Utxo[]; priv: string; outputs?: ValueOut[]; maxFee?: number } & BuildAt): BuildResult {
  const { domain, payloadHash, uri, expiresEpoch, fee, maxFee } = p, outputs = outsOf(p.outputs), utxos = coinsOf(p.utxos), at = atOf(p), key = keyOf(p as SignWith);
  const keyErr = keyTopicError(domain);
  if (keyErr) return { ok: false, error: keyErr };
  const rules = rulesAt(at);
  if ("error" in rules) return { ok: false, error: rules.error };
  if (!rules.pq && fee < MIN_FEE_PROPOSE) return { ok: false, error: `propose fee must be ≥ ${MIN_FEE_PROPOSE} (0.25 CSD)` };
  const capErr = proposeCapError(domain, uri);
  if (capErr) return { ok: false, error: capErr };
  const outs = valueOuts(outputs);
  if ("error" in outs) return { ok: false, error: outs.error };
  return selectAndAssemble(utxos, outs, fee, { type: "Propose", domain, payloadHash, uri, expiresEpoch }, key as { priv: string }, maxFee, rules.pq);
}

/**
 * Build + sign an Attest (fee = weight). Optional `outputs` ride in the SAME tx (atomic DvP). The fee is the caller's,
 * as buildPropose's.
 * Here the fee IS the user's deliberate attestation weight (stake) and is the SIGNED fee, so the
 * default backstop is the generous max(explicit weight, cap): the explicit weight is always
 * honored as intent, and any larger implied burn (e.g. from an under-reporting RPC) is still caught
 * at the RPC-facing layers that compute change from verified values. Pass `maxFee` to tighten/raise.
 */
export function buildAttest(p: { proposalId: string; score: number; confidence: number; fee: number; utxos: Utxo[]; priv: string; outputs?: ValueOut[]; maxFee?: number } & BuildAt): BuildResult {
  const { proposalId, score, confidence, fee } = p, outputs = outsOf(p.outputs), utxos = coinsOf(p.utxos), at = atOf(p), key = keyOf(p as SignWith);
  const rules = rulesAt(at);
  if ("error" in rules) return { ok: false, error: rules.error };
  if (!rules.pq && fee < MIN_FEE_ATTEST) return { ok: false, error: `attest fee must be ≥ ${MIN_FEE_ATTEST} (0.05 CSD)` };
  // REJECT (don't silently `>>>0`-wrap) out-of-range score/confidence: a wrap changes the caller's
  // intent into different signed bytes (e.g. CairnX's CONF_TOKEN_FILL=1_000_000 marker must commit
  // exactly). The codec u32 guard would also catch it now, but failing here gives a clear field name.
  if (!Number.isSafeInteger(score) || score < 0 || score > 0xffff_ffff) return { ok: false, error: `score ${score} out of u32 range` };
  if (!Number.isSafeInteger(confidence) || confidence < 0 || confidence > 0xffff_ffff) return { ok: false, error: `confidence ${confidence} out of u32 range` };
  const outs = valueOuts(outputs);
  if ("error" in outs) return { ok: false, error: outs.error };
  // The attest weight is deliberate; default the cap to honor it (never block the user's own stake),
  // while still allowing an explicit override to tighten it.
  const given = p.maxFee, maxFee = given !== undefined ? given : Math.max(fee, MAX_FEE_BACKSTOP);
  return selectAndAssemble(utxos, outs, fee, { type: "Attest", proposalId, score, confidence }, key as { priv: string }, maxFee, rules.pq);
}

/**
 * F9-C: the input-value-VERIFIED Propose (the fee is the caller's, as buildPropose's; the UTXO-VALUE-1 fund-burn cure applied to a money-out board
 * post). Mirrors buildSendVerified: select by REPORTED utxo values, VERIFY the selected inputs' real value
 * against the chain via `verify` (fail-closed), then assemble the Propose from the VERIFIED total, so an
 * under-reporting/lying RPC can no longer collapse change and burn the surplus as an implicit fee. Optional
 * `outputs` ride in the SAME tx (atomic fee-bearing record / DvP). Same fee-floor + max-fee-backstop checks
 * as the pure `buildPropose`. RPC-facing callers (the cairn server-post + treasury paths) should prefer this.
 */
export async function buildProposeVerified(p: ProposeArgs<number>): Promise<BuildResult> {
  const { domain, payloadHash, uri, expiresEpoch, fee, maxFee, verify } = p;
  const s: ProposeArgs<number> = { domain, payloadHash, uri, expiresEpoch, fee, maxFee, verify, outputs: outsOf(p.outputs), utxos: coinsOf(p.utxos), ...atOf(p), ...keyOf(p) };
  const keyErr = keyTopicError(s.domain);
  if (keyErr) return { ok: false, error: keyErr };
  return proposeVerified(s, null);
}

type ProposeArgs<Fee> = { domain: string; payloadHash: string; uri: string; expiresEpoch: number; fee: Fee; utxos: Utxo[]; verify: InputVerifier; outputs?: ValueOut[]; maxFee?: number } & BuildAt & SignWith;

/** buildProposeVerified (`keyRecordsFrom` null: locktime 0); for a key record, K, written into the locktime, and from
 *  H a fee left undefined is computedFee's. `p` is a builder's plain snapshot, and carries no locktime. */
async function proposeVerified(p: ProposeArgs<number | undefined>, keyRecordsFrom: number | null): Promise<BuildResult> {
  const computed = keyRecordsFrom !== null;
  const rules = rulesAt(p);
  if ("error" in rules) return { ok: false, error: rules.error };
  if (!rules.pq && (p.fee as number) < MIN_FEE_PROPOSE) return { ok: false, error: `propose fee must be ≥ ${MIN_FEE_PROPOSE} (0.25 CSD)` };
  const capErr = proposeCapError(p.domain, p.uri);
  if (capErr) return { ok: false, error: capErr };
  const outs = valueOuts(p.outputs);
  if ("error" in outs) return { ok: false, error: outs.error };
  const v = validateOuts(outs, p.fee, p.maxFee, rules.pq, computed && rules.pq);
  if (!v.ok) return v;
  const so = signerOf(p);
  if ("error" in so) return { ok: false, error: so.error };
  return verifiedBuild(p, outs, v.sumOut, p.fee, { type: "Propose", domain: p.domain, payloadHash: p.payloadHash, uri: p.uri, expiresEpoch: p.expiresEpoch }, keyRecordsFrom ?? 0, so, p.maxFee, rules.pq);
}

/**
 * F9-C: the input-value-VERIFIED Attest (fee = weight, the caller's, as buildPropose's). Mirrors buildProposeVerified; the attest weight is
 * the user's deliberate stake so the default backstop honors it (max(weight, backstop)), while change is
 * still computed from the RPC-VERIFIED input total so a lying RPC can't burn the surplus. Optional `outputs`
 * ride in the SAME tx (atomic DvP). Same score/confidence + fee-floor checks as the pure `buildAttest`.
 */
export async function buildAttestVerified(p: { proposalId: string; score: number; confidence: number; fee: number; utxos: Utxo[]; verify: InputVerifier; outputs?: ValueOut[]; maxFee?: number } & BuildAt & SignWith): Promise<BuildResult> {
  const { proposalId, score, confidence, fee, verify } = p, outputs = outsOf(p.outputs), utxos = coinsOf(p.utxos), at = atOf(p), key = keyOf(p);
  const rules = rulesAt(at);
  if ("error" in rules) return { ok: false, error: rules.error };
  if (!rules.pq && fee < MIN_FEE_ATTEST) return { ok: false, error: `attest fee must be ≥ ${MIN_FEE_ATTEST} (0.05 CSD)` };
  if (!Number.isSafeInteger(score) || score < 0 || score > 0xffff_ffff) return { ok: false, error: `score ${score} out of u32 range` };
  if (!Number.isSafeInteger(confidence) || confidence < 0 || confidence > 0xffff_ffff) return { ok: false, error: `confidence ${confidence} out of u32 range` };
  const outs = valueOuts(outputs);
  if ("error" in outs) return { ok: false, error: outs.error };
  const given = p.maxFee, maxFee = given !== undefined ? given : Math.max(fee, MAX_FEE_BACKSTOP);
  const v = validateOuts(outs, fee, maxFee, rules.pq, false);
  if (!v.ok) return v;
  const so = signerOf(key);
  if ("error" in so) return { ok: false, error: so.error };
  return verifiedBuild({ utxos, verify }, outs, v.sumOut, fee, { type: "Attest", proposalId, score, confidence }, 0, so, maxFee, rules.pq);
}

/** The next block's height and K, the height key records count from (null while the node names none). */
export interface KeyRecordNext { height: number; keyRecordsFrom: number | null }

/**
 * Whether a key record made now can bind: only when K is named, fits the 32-bit locktime, and the tip has reached K,
 * so the next block is above K; passed, it gives K, the record's locktime, and the next block's height it checked. A record signs only once the tip has reached
 * K: one signed while the next block is K can still be mined in a competing block below K, where it binds nobody and
 * its transaction can bind nobody later. A named K is above 0: the node's /rules gives null while K is unnamed, so a 0
 * is a null read as a number. buildKeyRecordVerified makes this check before it selects a coin; a caller that
 * assembles and signs a key record itself makes it before signing. `keyRecordsFrom` is K as this build names it
 * (csd-codec KEY_RECORDS_FROM when omitted); named, a next.keyRecordsFrom that differs from it is refused.
 */
export function keyRecordTiming(next: KeyRecordNext, keyRecordsFrom: number | null = KEY_RECORDS_FROM): { ok: true; keyRecordsFrom: number; height: number } | { ok: false; error: string } {
  // Each field is read once: the values checked are the values returned and signed, whatever a getter answers later.
  const height = next?.height, k = next?.keyRecordsFrom;
  if (!next || !isHeight(height) || !(k === null || isHeight(k)))
    return { ok: false, error: "key record: next.height must be the next block's height and next.keyRecordsFrom a height or null" };
  if (k === 0)
    return { ok: false, error: "next.keyRecordsFrom is 0, which no node names (an unnamed height reads as null): a record made now may bind nothing. Nothing was signed." };
  if (k === null)
    return { ok: false, error: "no height that key records count from is named, so a record made now may bind nothing. Nothing was signed." };
  if (!isKeyRecordsFrom(keyRecordsFrom))
    return { ok: false, error: `key record: keyRecordsFrom must be a height from 1 to 2^32 - 1 or null, not ${String(keyRecordsFrom)}. Nothing was signed.` };
  if (keyRecordsFrom !== null && k !== keyRecordsFrom)
    return { ok: false, error: `next.keyRecordsFrom is ${k} and this build counts key records from block ${keyRecordsFrom}: a record carries only the height this build names. Nothing was signed.` };
  if (!isKeyRecordsFrom(k))
    return { ok: false, error: `next.keyRecordsFrom ${k} does not fit a transaction's 32-bit locktime, which a key record carries it in. Nothing was signed.` };
  if (height <= k)
    return { ok: false, error: `key records count from block ${k} and the next block is ${height}: a key record signs only once the tip has reached block ${k}. Nothing was signed.` };
  return { ok: true, keyRecordsFrom: k, height };
}

// A key record should not stay valid long after it was signed: one not mined within this many epochs of its next block
// can no longer be mined. 24 epochs of 30 blocks of 120 s is about a day, room for congestion and a resubmit. A bound
// key never expires.
export const KEY_RECORD_EXPIRY_EPOCHS = 24;

/** The expiry buildKeyRecordVerified gives a record when the caller names none: the next block's epoch (csd-codec
 *  epochOf) plus KEY_RECORD_EXPIRY_EPOCHS. Throws a RangeError unless `nextHeight` is a height. */
export function keyRecordExpiry(nextHeight: number): number {
  if (!isHeight(nextHeight)) throw new RangeError(`keyRecordExpiry: ${String(nextHeight)} is not a height`);
  return epochOf(nextHeight) + KEY_RECORD_EXPIRY_EPOCHS;
}

/**
 * The key record of the node's post-quantum rule, input-value verified: a Propose in KEY_RECORD_DOMAIN whose uri is
 * KEY_RECORD_URI and whose payload_hash is csd-crypto keyCommitment(pub32), with no output but the change to the
 * signer's address. Its author is the owner of the coin input 0 spends, so every selected coin must be the signer's:
 * `priv`'s curve address, or `signer.addr`, whose key signs it in whichever form the next block takes from that address.
 * Signs nothing unless keyRecordTiming(next, keyRecordsFrom) passes (`keyRecordsFrom`: K as this build names it,
 * csd-codec KEY_RECORDS_FROM when omitted). Its transaction carries next.keyRecordsFrom (K) in its locktime,
 * which makes it a key record (csd-codec keyRecordCommitment); every other builder writes 0 there. The rules are those of the block at `next.height` (BuildAt, with
 * `pqHeight`). `fee` defaults to MIN_FEE_PROPOSE, the fee of any Propose, below the fork height, and from it to a node's
 * default price for the record's own bytes (computedFee). `expiresEpoch` defaults to
 * keyRecordExpiry(next.height); a value the caller gives must be from the next block's epoch (the node refuses a record
 * expiring before the epoch of its block, src/state/app_state.rs) to KEY_RECORD_EXPIRY_MAX (above 32 bits the record
 * binds nothing).
 */
export async function buildKeyRecordVerified(p: {
  pub32: string; expiresEpoch?: number; next: KeyRecordNext; pqHeight?: number | null; keyRecordsFrom?: number | null;
  fee?: number; utxos: Utxo[]; verify: InputVerifier; maxFee?: number;
} & SignWith): Promise<BuildResult> {
  const { pub32, expiresEpoch: expiry, next, pqHeight, keyRecordsFrom, fee: given, maxFee, verify } = p, utxos = coinsOf(p.utxos), key = keyOf(p);
  const timing = keyRecordTiming(next, keyRecordsFrom);
  if (!timing.ok) return timing;
  const at: BuildAt = { height: timing.height, pqHeight };
  const rules = rulesAt(at);
  if ("error" in rules) return { ok: false, error: rules.error };
  const expiresEpoch = expiry === undefined ? keyRecordExpiry(timing.height) : expiry;
  const from = epochOf(timing.height);
  if (!Number.isSafeInteger(expiresEpoch) || expiresEpoch < from || expiresEpoch > KEY_RECORD_EXPIRY_MAX)
    return { ok: false, error: `key record expiry ${expiresEpoch} must be an integer from the next block's epoch ${from} to ${KEY_RECORD_EXPIRY_MAX}` };
  let payloadHash: string;
  try { payloadHash = keyCommitment(pub32); } catch { return { ok: false, error: "key record: pub32 must be 0x and 64 lower-case hex digits" }; }
  const fee = given === undefined && !rules.pq ? MIN_FEE_PROPOSE : given;
  return proposeVerified({ domain: KEY_RECORD_DOMAIN, payloadHash, uri: KEY_RECORD_URI, expiresEpoch, fee, ...at, utxos, verify, maxFee, ...key }, timing.keyRecordsFrom);
}
