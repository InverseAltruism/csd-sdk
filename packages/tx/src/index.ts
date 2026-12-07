// @inversealtruism/csd-tx: Compute Substrate transaction builder. p2pkh-only (no scripts), so far simpler
// than Bitcoin: one sighash signs ALL inputs (CSD blanks every input in the sighash), change
// always returns to the sender. Coin selection is hardened against a hostile/buggy RPC.
import { type Tx, type TxOutput, type App, serialize, txid, sighash, isWellFormedUtf16, strip0x, hb, MAX_TX_INPUTS, MAX_TX_OUTPUTS, MAX_DOMAIN_BYTES, MAX_URI_BYTES, MIN_FEE_PROPOSE, MIN_FEE_ATTEST, KEY_RECORD_DOMAIN, KEY_RECORD_URI, KEY_RECORD_EXPIRY_MAX, epochOf, isHeight, isPqHeight, PQ_HEIGHT, COINBASE_MATURITY, MIN_OUTPUT_VALUE, MAX_TX_BYTES, SCRIPTSIG_OLD_BYTES, rulesFeeFloor, nodeFeeFloor } from "@inversealtruism/csd-codec";
import { LEAST_CHANGE, fitShape, pricedTake, shapeOf } from "./price.js";
import { addrFromPriv, addrFromScriptPubkey, signDigest, buildScriptSig, isValidAddr, keyCommitment } from "@inversealtruism/csd-crypto";

export interface Utxo { txid: string; vout: number; value: number; confirmations?: number; coinbase?: boolean }
export interface Selection { inputs: { txid: string; vout: number; value: number }[]; total: number }

/**
 * Where a transaction is built. `height`: the block it is built for, for a transaction sent now the next block.
 * `pqHeight`: H, the fork height (csd-codec PQ_HEIGHT when omitted, null while unnamed). The rules from H apply when H
 * is named and `height` is at or above it; while H is unnamed `height` is not read, and with H named it is required.
 */
export interface BuildAt { height?: number; pqHeight?: number | null }

/** Whether the rules from H bind a transaction built at `at`, or why `at` does not say. */
function rulesAt(at: BuildAt): { pq: boolean } | { error: string } {
  const h: unknown = at.pqHeight === undefined ? PQ_HEIGHT : at.pqHeight;
  if (!isPqHeight(h)) return { error: `pqHeight must be a height above 0 or null, not ${String(h)}` };
  if (h === null) return { pq: false };
  const height: unknown = at.height;
  if (!isHeight(height))
    return { error: `the fork height ${h} is named, so height, the height of the block the transaction is built for, is required (not ${String(height)}): the rules differ on its two sides` };
  return { pq: height >= h };
}

export { LEAST_CHANGE } from "./price.js";

/**
 * Greedy largest-first coin selection. Prefers mature non-coinbase coins; HARDENED against a
 * hostile/buggy RPC: missing confirmations → 0 (unspendable), dedupe by outpoint (lower-case txid with
 * any `0x` stripped, so one coin served in two spellings is taken once), drop non-positive/unsafe
 * values, refuse to exceed the consensus input cap, and safe-integer-guard the running sum so no
 * mis-signed value can slip in.
 *
 * `exclude` skips specific outpoints, keyed `${txid.toLowerCase()}:${vout}`; a key with or without the
 * `0x` matches either spelling of the coin. A mixed-case caller key matches nothing.
 * Upstreamed 2026-07-06 from the wallet's ghost-coin recovery (0.2.53): coins a prior verify
 * round proved unfetchable are excluded fail-closed instead of poisoning every retry.
 *
 * `height` and `pqHeight` are BuildAt's: from H a block reward (`coinbase`) needs COINBASE_MATURITY confirmations;
 * before H, and while H is unnamed, one is enough. Throws a RangeError when BuildAt has no answer (H named, no height).
 */
export function selectInputs(utxos: Utxo[], need: number, exclude?: ReadonlySet<string>, height?: number, pqHeight: number | null = PQ_HEIGHT): Selection | null {
  const rules = rulesAt({ height, pqHeight });
  if ("error" in rules) throw new RangeError(`selectInputs: ${rules.error}`);
  return select(utxos, need, exclude, rules.pq);
}

/** selectInputs under known rules: `pq` when the rules from H bind the transaction. */
function select(utxos: Utxo[], need: number, exclude: ReadonlySet<string> | undefined, pq: boolean): Selection | null {
  const take = (pool: Utxo[]): Selection | null => {
    const inputs: { txid: string; vout: number; value: number }[] = []; let total = 0;
    for (const x of [...pool].sort((a, b) => Number(b.value) - Number(a.value))) {
      const v = Number(x.value); total += v;
      if (!Number.isSafeInteger(total)) return null;
      inputs.push({ txid: x.txid, vout: Number(x.vout), value: v });
      if (inputs.length > MAX_TX_INPUTS) return null;
      if (total >= need) return { inputs, total };
    }
    return null;
  };
  return inPools(spendable(utxos, exclude, pq), take);
}

/** selectInputs' two pools in its order: the coins that are not block rewards, then every coin. */
function inPools<T>(coins: Utxo[], take: (pool: Utxo[]) => T | null): T | null {
  return take(coins.filter((x) => !x.coinbase)) ?? take(coins);
}

/** The coins selectInputs may spend, each once. */
function spendable(utxos: Utxo[], exclude: ReadonlySet<string> | undefined, pq: boolean): Utxo[] {
  const seen = new Set<string>();
  return utxos.filter((x) => {
    // maturity gate: an immature/0-conf coin is unspendable. Use Number.isFinite so a hostile RPC
    // returning confirmations:"abc"→NaN or "1e9999"→Infinity (NaN<1 and Infinity<1 are both false)
    // can't slip an unconfirmed coin past the filter (audit L4).
    const c = Number(x.confirmations ?? 0);
    if (!Number.isFinite(c) || c < 1) return false;
    // From H a block reward is spent from the block COINBASE_MATURITY after its own: with the next block at tip + 1 and
    // confirmations tip - height + 1, that is COINBASE_MATURITY confirmations.
    if (pq && x.coinbase && c < COINBASE_MATURITY) return false;
    const v = Number(x.value);
    if (!Number.isFinite(v) || v <= 0 || !Number.isSafeInteger(v)) return false;
    const key = `${strip0x(String(x.txid).toLowerCase())}:${Number(x.vout)}`;
    if (exclude && (exclude.has(key) || exclude.has(`0x${key}`))) return false;
    if (seen.has(key)) return false; seen.add(key);
    return true;
  });
}

/** Exact serialized byte size of a tx (deterministic: no scripts/witness). */
export function txSize(tx: Tx): number { return serialize(tx).length; }

// ── node-submit JSON (serde external tagging; hashes as byte arrays) ──
const bytesArr = (hex: string): number[] => Array.from(hb(hex));
/**
 * Encode a u64 field for the node's serde-JSON submit shape. The node parses these from a BARE JSON
 * integer (serde u64: full precision, but rejects strings); JS Numbers lose precision above 2^53 and
 * JSON cannot emit a bigint as a bare literal. So a value beyond MAX_SAFE_INTEGER cannot be submitted
 * faithfully: REFUSE it loudly rather than `Number()`-truncating, which would make the SUBMITTED json
 * differ from the SIGNED bytes (the sig/txid commit to the exact u64). Mirrors the codec u64 guard.
 * At CSD emission rates 2^53 sats (~90M CSD) is unreachable for years; >2^53-sat single outputs are a
 * documented limit, not a silent corruption. (Confirms/closes finding C-S2/A2, 2026-06-08 baseline.)
 */
function u64Json(v: number | bigint, field: string): number {
  if (typeof v === "number" && !Number.isInteger(v)) throw new Error(`${field} must be an integer, got ${v}`);
  const n = typeof v === "bigint" ? v : BigInt(v);
  if (n < 0n) throw new Error(`${field} must be non-negative, got ${v}`);
  if (n > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(`${field}=${v} exceeds JSON-safe u64 range (2^53-1); cannot submit without value corruption`);
  return Number(n);
}
function appToJson(app: App): unknown {
  if (app.type === "None") return "None";
  if (app.type === "Propose") return { Propose: { domain: app.domain, payload_hash: bytesArr(app.payloadHash), uri: app.uri, expires_epoch: u64Json(app.expiresEpoch, "expires_epoch") } };
  return { Attest: { proposal_id: bytesArr(app.proposalId), score: app.score, confidence: app.confidence } };
}
/** The node's serde-JSON submit shape (hashes as byte arrays). These bytes must match the SIGNED tx. */
export interface NodeTxJson {
  version: number; locktime: number; app: unknown;
  inputs: { prevout: { txid: number[]; vout: number }; script_sig: number[] }[];
  outputs: { value: number; script_pubkey: number[] }[];
}
export function txToNodeJson(tx: Tx): NodeTxJson {
  return {
    version: tx.version, locktime: tx.locktime, app: appToJson(tx.app),
    inputs: tx.inputs.map((i) => ({ prevout: { txid: bytesArr(i.prevTxid), vout: i.vout }, script_sig: bytesArr(i.scriptSig) })),
    outputs: tx.outputs.map((o) => ({ value: u64Json(o.value, "output.value"), script_pubkey: bytesArr(o.scriptPubkey) })),
  };
}

export interface Signed { tx: Tx; txid: string; sighash: string; nodeJson: NodeTxJson }

/**
 * What signs a transaction for one address. `addr` is the address whose coins a builder spends and to which it pays
 * change: an input, never derived from a key, since a bound address signs with a key that does not hash to it.
 * `signInputs` gets sighash(tx) as 0x hex and the number of inputs, every one a coin of `addr`, and returns each
 * input's signature area as 0x hex, in input order. csd-slh's slhTxSigner is the post-quantum one. The Verified
 * builders take a signer and check every coin's owner against `addr` by their verifier; signTx takes the caller's word.
 */
export interface TxSigner {
  readonly addr: string;
  signInputs(digest: string, inputs: number): readonly string[];
  /** The byte lengths of the areas it writes, on the first input and on every later one, where they are fixed
   *  (csd-slh's: 7,889 and 1). A builder computing a fee from H reads them; a signer that names none is asked once. */
  readonly areaBytes?: readonly [number, number];
}

/** The signer of a 32-byte secp256k1 key: its own address, and the same 99-byte area (signature and key) on every
 *  input. Throws on a key that is not a valid secp256k1 secret. */
export function curveSigner(priv: string): TxSigner {
  return {
    addr: addrFromPriv(priv),
    areaBytes: [SCRIPTSIG_OLD_BYTES, SCRIPTSIG_OLD_BYTES],
    signInputs(digest, inputs) {
      const { sig64, pub33 } = signDigest(digest, priv);
      const ss = buildScriptSig(sig64, pub33);
      return Array.from({ length: inputs }, () => ss);
    },
  };
}

const AREA_HEX = /^0x(?:[0-9a-fA-F]{2})*$/;

/** Sign an already-constructed tx with `key`: a secp256k1 key (the curve signer) or a TxSigner. One sighash signs every
 *  input (CSD blanks every input). Throws when the signer does, or returns anything but one 0x-hex area per input. */
export function signTx(tx: Tx, key: string | TxSigner): Signed {
  const signer = typeof key === "string" ? curveSigner(key) : key;
  const sh = sighash(tx);
  const areas: unknown = signer.signInputs(sh, tx.inputs.length);
  if (!Array.isArray(areas) || areas.length !== tx.inputs.length || !areas.every((a) => typeof a === "string" && AREA_HEX.test(a)))
    throw new Error(`the signer must return one 0x-hex signature area for each of the ${tx.inputs.length} inputs`);
  const signed: Tx = { ...tx, inputs: tx.inputs.map((i, n) => ({ ...i, scriptSig: areas[n] as string })) };
  return { tx: signed, txid: txid(signed), sighash: sh, nodeJson: txToNodeJson(signed) };
}

/** Who signs a Verified builder's transaction: `priv`, a 32-byte secp256k1 key whose curve signer is the default, or `signer`.
 *  Exactly one of the two. */
export type SignWith = { priv: string; signer?: undefined } | { signer: TxSigner; priv?: undefined };

/** The signer a builder uses and the owner it requires of every coin, or why there is none. A supplied signer's coins
 *  must pay its own address (canonical); the curve key of `priv` requires none, as the node checks its coins against
 *  that key. A bad `priv` throws here, as addrFromPriv always has. */
function signerOf(p: SignWith): { signer: TxSigner; owner: string | undefined; areaBytes?: unknown } | { error: string } {
  const { priv, signer } = p as { priv?: unknown; signer?: unknown };
  if (priv !== undefined && signer !== undefined) return { error: "pass priv or signer, not both" };
  if (signer === undefined) {
    if (typeof priv !== "string") return { error: "a builder needs priv (a secp256k1 key) or signer" };
    const curve = curveSigner(priv);
    return { signer: curve, owner: undefined, areaBytes: curve.areaBytes };
  }
  const s = signer as Partial<TxSigner> | null;
  const sign = s?.signInputs, addr = s?.addr, areaBytes: unknown = s?.areaBytes;
  if (typeof sign !== "function") return { error: "signer.signInputs must be a function" };
  const owner = typeof addr === "string" && isValidAddr(addr) ? addrFromScriptPubkey(addr) : null;
  if (typeof addr !== "string" || owner === null) return { error: "signer.addr must be a 0x… 20-byte address" };
  // `p.signer`, its `signInputs`, its `addr` and its `areaBytes` are read here once: the coins' owners are checked
  // against `owner`, the change is paid to `addr` and the signer's method runs with its own object as `this`, whatever
  // any of them reads later.
  return { signer: { addr, signInputs: (digest, inputs) => sign.call(s, digest, inputs) }, owner, areaBytes };
}

/** `warning`, from H only: the fee pays the rules' floor but not a node's default price (csd-codec nodeFeeFloor), so
 *  a node at that price does not pass the transaction on. */
export interface BuildResult extends Partial<Signed> { ok: boolean; error?: string; change?: number; inTotal?: number; fee?: number; warning?: string }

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
function validateOuts(outs: TxOutput[], fee: number | undefined, maxFee: number | undefined, pq: boolean, computed: boolean): { sumOut: number } | BuildResult {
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
  return { sumOut };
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

function assemble(sel: Selection, total: number, outs: TxOutput[], sumOut: number, fee: number, app: App, signer: TxSigner, maxFee: number | undefined, pq: boolean): BuildResult {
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
function selectAndAssemble(utxos: Utxo[], outs: TxOutput[], fee: number, app: App, key: { priv: string }, maxFee: number | undefined, pq: boolean): BuildResult {
  const v = validateOuts(outs, fee, maxFee, pq, false);
  if ("ok" in v) return v;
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

/** Callback that verifies the REAL value of each selected input against the chain (fail-closed). */
// M1: the verifier may name an offending input (`badInput`) so the caller can exclude exactly that
// coin and retry, instead of the whole selection being bricked by one unreachable/forged/
// unrepresentable source.
// With a `signer`, the verifier must also name each input's owner (`owners`, the address its coin pays, in input order),
// as csd-client verifyInputValues does: the Verified builders spend only coins of `signer.addr`.
export type InputVerifier = (inputs: { txid: string; vout: number }[]) => Promise<{ ok: boolean; total: number; badInput?: { txid: string; vout: number }; owners?: string[] }>;

/** Max exclude-and-retry rounds when the verifier names bad inputs (mirrors the wallet's node.ts). */
const MAX_SELECT_ROUNDS = 3;

/** Shared select + verify with exclude-and-retry. `pick` selects by reported values from the coins not excluded.
 *  Returns the selection + VERIFIED total, or an error. With `owner` (a signer's address, canonical), every selected
 *  coin must pay it by the verifier's `owners`: a coin of another address is excluded like an unverifiable one, and a
 *  verifier that names no owners signs nothing. */
async function selectAndVerify(
  pick: (exclude: ReadonlySet<string>) => Selection | null,
  verify: InputVerifier,
  owner: string | undefined,
): Promise<{ sel: Selection; total: number } | { error: string }> {
  const exclude = new Set<string>();
  let foreign = 0;
  for (let round = 0; ; round++) {
    const sel = pick(exclude);          // selection by REPORTED values
    // M1 QC: after exclusions a short remainder must not report a bare "insufficient confirmed
    // balance": the user's displayed balance contradicts it. Name the excluded coins.
    if (!sel) return { error: exclude.size > 0
      ? `insufficient verifiable balance for outputs + fee: ${exclude.size - foreign} coin(s) could not be verified against the chain and ${foreign} pay another address than the signer's; all were excluded`
      : "insufficient confirmed balance for outputs + fee" };
    let verified: Awaited<ReturnType<InputVerifier>>;
    try { verified = await verify(sel.inputs); } catch { return { error: "input-value verification threw (fail-closed)" }; }
    let bad = verified.badInput;
    if (verified.ok) {
      if (owner === undefined) return { sel, total: verified.total };
      const owners: unknown = verified.owners;
      if (!Array.isArray(owners) || owners.length !== sel.inputs.length)
        return { error: "the verifier named no owner for each selected coin: a signer spends only coins of its own address (csd-client verifyInputValues names them). Nothing was signed." };
      const i = owners.findIndex((o) => addrFromScriptPubkey(o) !== owner);
      if (i < 0) return { sel, total: verified.total };
      bad = sel.inputs[i]!;
      foreign++;
      if (round >= MAX_SELECT_ROUNDS - 1) return { error: `coin ${bad.txid}:${bad.vout} pays ${String(owners[i])}, not the signer's address ${owner}: a signer spends only coins of its own address. Nothing was signed.` };
    } else if (!bad || round >= MAX_SELECT_ROUNDS - 1) {
      return { error: "could not verify selected input values against the chain (fail-closed: refusing to risk a fee-burn)" };
    }
    exclude.add(`${String(bad.txid).toLowerCase()}:${Number(bad.vout)}`);
  }
}

/** The Verified builders' common path: select by reported values, verify, assemble from the verified total. With
 *  no `fee` (a send or a key record from H) the fee is computedFee's. */
async function verifiedBuild(
  p: { utxos: Utxo[]; verify: InputVerifier }, outs: TxOutput[], sumOut: number, fee: number | undefined, app: App,
  so: { signer: TxSigner; owner: string | undefined; areaBytes?: unknown }, maxFee: number | undefined, pq: boolean,
): Promise<BuildResult> {
  if (fee === undefined) return computedFee(p, outs, sumOut, app, so, maxFee, pq);
  const need = needOf(outs, sumOut, fee, pq);
  let sv = await selectAndVerify((ex) => select(p.utxos, need, ex, pq), p.verify, so.owner);
  if ("error" in sv) return { ok: false, error: sv.error };
  if (strandedChange(sv.total, outs, sumOut, fee, maxFee, pq)) {
    const more = await selectAndVerify((ex) => select(p.utxos, need + MIN_OUTPUT_VALUE, ex, pq), p.verify, so.owner);
    if (!("error" in more)) sv = more;
  }
  return assemble(sv.sel, sv.total, outs, sumOut, fee, app, so.signer, maxFee, pq);
}

const DRY_DIGEST = `0x${"00".repeat(32)}`;

const isLength = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

/** The signature areas' lengths a signer writes, on a first input and on a later one: the ones it names
 *  (TxSigner.areaBytes), else measured once by asking it for two areas over a digest of zeros, which signs no
 *  transaction. */
function areasOf(so: { signer: TxSigner; areaBytes?: unknown }): readonly [number, number] | { error: string } {
  if (so.areaBytes !== undefined) {
    const a = so.areaBytes;
    if (!Array.isArray(a) || a.length !== 2 || !isLength(a[0]) || !isLength(a[1])) return { error: "signer.areaBytes must be two byte lengths, the first input's and a later one's" };
    return [a[0], a[1]];
  }
  let a: unknown;
  try { a = so.signer.signInputs(DRY_DIGEST, 2); }
  catch (e) { return { error: `no transaction was signed: the signer failed to give its areas' lengths (${e instanceof Error ? e.message : String(e)})` }; }
  if (!Array.isArray(a) || a.length !== 2 || !a.every((x) => typeof x === "string" && AREA_HEX.test(x)))
    return { error: "the signer must return one 0x-hex signature area for each of the 2 inputs asked for its areas' lengths" };
  return [(a[0].length - 2) / 2, (a[1].length - 2) / 2];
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
): Promise<BuildResult> {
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
  if ("error" in sv) {
    if (sv.error !== "insufficient confirmed balance for outputs + fee") return { ok: false, error: sv.error };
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
  if (!r.ok || r.tx === undefined) return r;
  const price = nodeFeeFloor(serialize(r.tx).length);
  if ((r.fee ?? 0) < price)
    return { ok: false, error: `the computed fee ${r.fee} does not pay a node's default price ${price} for the signed transaction's bytes (its signer's areas differ from the lengths it was computed for); pass fee. No transaction was returned.` };
  return r;
}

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
export async function buildSendVerified(p: { outputs: { to: string; value: number }[]; fee?: number; utxos: Utxo[]; verify: InputVerifier; maxFee?: number } & BuildAt & SignWith): Promise<BuildResult> {
  const rules = rulesAt(p);
  if ("error" in rules) return { ok: false, error: rules.error };
  if (!p.outputs?.length) return { ok: false, error: "at least one output required" };
  for (const o of p.outputs) if (!(Number(o.value) > 0)) return { ok: false, error: "each send amount must be positive" };
  const outs: TxOutput[] = p.outputs.map((o) => ({ value: Number(o.value), scriptPubkey: String(o.to) }));
  const v = validateOuts(outs, p.fee, p.maxFee, rules.pq, rules.pq);
  if ("ok" in v) return v;
  const so = signerOf(p);
  if ("error" in so) return { ok: false, error: so.error };
  return verifiedBuild(p, outs, v.sumOut, p.fee, { type: "None" }, so, p.maxFee, rules.pq);
}

/**
 * @deprecated Use `buildSendVerified`. This builder trusts the RPC-reported UTXO values, so an RPC that
 * under-reports a coin makes the change too small and the difference is burned as fee.
 *
 * Build + sign a 1→many transfer (None app). Change → sender.
 * `maxFee` (optional) overrides the generous max-fee backstop: pass it only to deliberately
 * authorize a fee above the default cap (default: max(1 CSD, 10% of inputs)).
 */
export function buildSend(p: { outputs: { to: string; value: number }[]; fee: number; utxos: Utxo[]; priv: string; maxFee?: number } & BuildAt): BuildResult {
  const rules = rulesAt(p);
  if ("error" in rules) return { ok: false, error: rules.error };
  if (!p.outputs?.length) return { ok: false, error: "at least one output required" };
  for (const o of p.outputs) if (!(Number(o.value) > 0)) return { ok: false, error: "each send amount must be positive" };
  const outs: TxOutput[] = p.outputs.map((o) => ({ value: Number(o.value), scriptPubkey: String(o.to) }));
  return selectAndAssemble(p.utxos, outs, p.fee, { type: "None" }, p, p.maxFee, rules.pq);
}

// Consensus fact F4: a Propose/Attest tx's value outputs are UNRESTRICTED: one tx can carry an
// app payload AND pay arbitrary addresses. That is the chain's native delivery-versus-payment
// kernel (a CairnX "fill" = an Attest whose same tx pays the seller; a fee-bearing record = a
// Propose whose same tx pays the treasury). `outputs` makes that shape first-class so consumers
// stop re-implementing the validate→select→change→sign pipeline (and silently losing this
// file's hardening, e.g. the feerate floor).
const valueOuts = (outputs?: { to: string; value: number }[]): TxOutput[] | { error: string } => {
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

/** Build + sign a Propose. Optional `outputs` ride in the SAME tx (atomic payment + record). `maxFee` overrides the backstop.
 *  The record builders take the caller's fee at every height: at least MIN_FEE_PROPOSE (MIN_FEE_ATTEST) below H, at
 *  least the rules' floor from H (csd-codec rulesFeeFloor). A `cairnx:v1` record pays the convention's minimum,
 *  cairnx-core CONVENTION_MIN_FEE_PROPOSE (CONVENTION_MIN_FEE_ATTEST), which these builders do not check. */
export function buildPropose(p: { domain: string; payloadHash: string; uri: string; expiresEpoch: number; fee: number; utxos: Utxo[]; priv: string; outputs?: { to: string; value: number }[]; maxFee?: number } & BuildAt): BuildResult {
  const rules = rulesAt(p);
  if ("error" in rules) return { ok: false, error: rules.error };
  if (!rules.pq && p.fee < MIN_FEE_PROPOSE) return { ok: false, error: `propose fee must be ≥ ${MIN_FEE_PROPOSE} (0.25 CSD)` };
  const capErr = proposeCapError(p.domain, p.uri);
  if (capErr) return { ok: false, error: capErr };
  const outs = valueOuts(p.outputs);
  if ("error" in outs) return { ok: false, error: outs.error };
  return selectAndAssemble(p.utxos, outs, p.fee, { type: "Propose", domain: p.domain, payloadHash: p.payloadHash, uri: p.uri, expiresEpoch: p.expiresEpoch }, p, p.maxFee, rules.pq);
}

/**
 * Build + sign an Attest (fee = weight). Optional `outputs` ride in the SAME tx (atomic DvP). The fee is the caller's,
 * as buildPropose's.
 * Here the fee IS the user's deliberate attestation weight (stake) and is the SIGNED fee, so the
 * default backstop is the generous max(explicit weight, cap): the explicit weight is always
 * honored as intent, and any larger implied burn (e.g. from an under-reporting RPC) is still caught
 * at the RPC-facing layers that compute change from verified values. Pass `maxFee` to tighten/raise.
 */
export function buildAttest(p: { proposalId: string; score: number; confidence: number; fee: number; utxos: Utxo[]; priv: string; outputs?: { to: string; value: number }[]; maxFee?: number } & BuildAt): BuildResult {
  const rules = rulesAt(p);
  if ("error" in rules) return { ok: false, error: rules.error };
  if (!rules.pq && p.fee < MIN_FEE_ATTEST) return { ok: false, error: `attest fee must be ≥ ${MIN_FEE_ATTEST} (0.05 CSD)` };
  // REJECT (don't silently `>>>0`-wrap) out-of-range score/confidence: a wrap changes the caller's
  // intent into different signed bytes (e.g. CairnX's CONF_TOKEN_FILL=1_000_000 marker must commit
  // exactly). The codec u32 guard would also catch it now, but failing here gives a clear field name.
  if (!Number.isSafeInteger(p.score) || p.score < 0 || p.score > 0xffff_ffff) return { ok: false, error: `score ${p.score} out of u32 range` };
  if (!Number.isSafeInteger(p.confidence) || p.confidence < 0 || p.confidence > 0xffff_ffff) return { ok: false, error: `confidence ${p.confidence} out of u32 range` };
  const outs = valueOuts(p.outputs);
  if ("error" in outs) return { ok: false, error: outs.error };
  // The attest weight is deliberate; default the cap to honor it (never block the user's own stake),
  // while still allowing an explicit override to tighten it.
  const maxFee = p.maxFee !== undefined ? p.maxFee : Math.max(p.fee, MAX_FEE_BACKSTOP);
  return selectAndAssemble(p.utxos, outs, p.fee, { type: "Attest", proposalId: p.proposalId, score: p.score, confidence: p.confidence }, p, maxFee, rules.pq);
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
  return proposeVerified(p, false);
}

type ProposeArgs<Fee> = { domain: string; payloadHash: string; uri: string; expiresEpoch: number; fee: Fee; utxos: Utxo[]; verify: InputVerifier; outputs?: { to: string; value: number }[]; maxFee?: number } & BuildAt & SignWith;

/** buildProposeVerified; with `computed` (the key record), from H a fee left undefined is computedFee's. */
async function proposeVerified(p: ProposeArgs<number | undefined>, computed: boolean): Promise<BuildResult> {
  const rules = rulesAt(p);
  if ("error" in rules) return { ok: false, error: rules.error };
  if (!rules.pq && (p.fee as number) < MIN_FEE_PROPOSE) return { ok: false, error: `propose fee must be ≥ ${MIN_FEE_PROPOSE} (0.25 CSD)` };
  const capErr = proposeCapError(p.domain, p.uri);
  if (capErr) return { ok: false, error: capErr };
  const outs = valueOuts(p.outputs);
  if ("error" in outs) return { ok: false, error: outs.error };
  const v = validateOuts(outs, p.fee, p.maxFee, rules.pq, computed && rules.pq);
  if ("ok" in v) return v;
  const so = signerOf(p);
  if ("error" in so) return { ok: false, error: so.error };
  return verifiedBuild(p, outs, v.sumOut, p.fee, { type: "Propose", domain: p.domain, payloadHash: p.payloadHash, uri: p.uri, expiresEpoch: p.expiresEpoch }, so, p.maxFee, rules.pq);
}

/**
 * F9-C: the input-value-VERIFIED Attest (fee = weight, the caller's, as buildPropose's). Mirrors buildProposeVerified; the attest weight is
 * the user's deliberate stake so the default backstop honors it (max(weight, backstop)), while change is
 * still computed from the RPC-VERIFIED input total so a lying RPC can't burn the surplus. Optional `outputs`
 * ride in the SAME tx (atomic DvP). Same score/confidence + fee-floor checks as the pure `buildAttest`.
 */
export async function buildAttestVerified(p: { proposalId: string; score: number; confidence: number; fee: number; utxos: Utxo[]; verify: InputVerifier; outputs?: { to: string; value: number }[]; maxFee?: number } & BuildAt & SignWith): Promise<BuildResult> {
  const rules = rulesAt(p);
  if ("error" in rules) return { ok: false, error: rules.error };
  if (!rules.pq && p.fee < MIN_FEE_ATTEST) return { ok: false, error: `attest fee must be ≥ ${MIN_FEE_ATTEST} (0.05 CSD)` };
  if (!Number.isSafeInteger(p.score) || p.score < 0 || p.score > 0xffff_ffff) return { ok: false, error: `score ${p.score} out of u32 range` };
  if (!Number.isSafeInteger(p.confidence) || p.confidence < 0 || p.confidence > 0xffff_ffff) return { ok: false, error: `confidence ${p.confidence} out of u32 range` };
  const outs = valueOuts(p.outputs);
  if ("error" in outs) return { ok: false, error: outs.error };
  const maxFee = p.maxFee !== undefined ? p.maxFee : Math.max(p.fee, MAX_FEE_BACKSTOP);
  const v = validateOuts(outs, p.fee, maxFee, rules.pq, false);
  if ("ok" in v) return v;
  const so = signerOf(p);
  if ("error" in so) return { ok: false, error: so.error };
  return verifiedBuild(p, outs, v.sumOut, p.fee, { type: "Attest", proposalId: p.proposalId, score: p.score, confidence: p.confidence }, so, maxFee, rules.pq);
}

/** The next block's height and K, the height key records count from (null while the node names none). */
export interface KeyRecordNext { height: number; keyRecordsFrom: number | null }

/**
 * Whether a key record made now can bind: only when K is named and the next block is at or above it. A record mined
 * below K binds nobody and its fee is gone all the same, as the node's own wallet refuses (src/cli/wallet.rs,
 * key_records_count_now). A named K is above 0: the node's /rules gives null while K is unnamed, so a 0 is a null read
 * as a number. buildKeyRecordVerified makes this check before it selects a coin; a caller that assembles and signs a
 * key record itself makes it before signing.
 */
export function keyRecordTiming(next: KeyRecordNext): { ok: true } | { ok: false; error: string } {
  if (!next || !isHeight(next.height) || !(next.keyRecordsFrom === null || isHeight(next.keyRecordsFrom)))
    return { ok: false, error: "key record: next.height must be the next block's height and next.keyRecordsFrom a height or null" };
  if (next.keyRecordsFrom === 0)
    return { ok: false, error: "next.keyRecordsFrom is 0, which no node names (an unnamed height reads as null): a record made now may bind nothing. Nothing was signed." };
  if (next.keyRecordsFrom === null)
    return { ok: false, error: "no height that key records count from is named, so a record made now may bind nothing. Nothing was signed." };
  if (next.height < next.keyRecordsFrom)
    return { ok: false, error: `key records count from block ${next.keyRecordsFrom} and the next block is ${next.height}: a record made now would bind nothing. Nothing was signed.` };
  return { ok: true };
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
 * Signs nothing unless keyRecordTiming(next) passes. The rules are those of the block at `next.height` (BuildAt, with
 * `pqHeight`). `fee` defaults to MIN_FEE_PROPOSE, the fee of any Propose, below the fork height, and from it to a node's
 * default price for the record's own bytes (computedFee). `expiresEpoch` defaults to
 * keyRecordExpiry(next.height); a value the caller gives must be from the next block's epoch (the node refuses a record
 * expiring before the epoch of its block, src/state/app_state.rs) to KEY_RECORD_EXPIRY_MAX (above 32 bits the record
 * binds nothing).
 */
export async function buildKeyRecordVerified(p: {
  pub32: string; expiresEpoch?: number; next: KeyRecordNext; pqHeight?: number | null;
  fee?: number; utxos: Utxo[]; verify: InputVerifier; maxFee?: number;
} & SignWith): Promise<BuildResult> {
  const timing = keyRecordTiming(p.next);
  if (!timing.ok) return timing;
  const at: BuildAt = { height: p.next.height, ...(p.pqHeight === undefined ? {} : { pqHeight: p.pqHeight }) };
  const rules = rulesAt(at);
  if ("error" in rules) return { ok: false, error: rules.error };
  const expiresEpoch = p.expiresEpoch === undefined ? keyRecordExpiry(p.next.height) : p.expiresEpoch;
  const from = epochOf(p.next.height);
  if (!Number.isSafeInteger(expiresEpoch) || expiresEpoch < from || expiresEpoch > KEY_RECORD_EXPIRY_MAX)
    return { ok: false, error: `key record expiry ${expiresEpoch} must be an integer from the next block's epoch ${from} to ${KEY_RECORD_EXPIRY_MAX}` };
  let payloadHash: string;
  try { payloadHash = keyCommitment(p.pub32); } catch { return { ok: false, error: "key record: pub32 must be 0x and 64 lower-case hex digits" }; }
  const fee = p.fee === undefined && !rules.pq ? MIN_FEE_PROPOSE : p.fee;
  return proposeVerified({
    domain: KEY_RECORD_DOMAIN, payloadHash, uri: KEY_RECORD_URI, expiresEpoch, fee, ...at,
    utxos: p.utxos, verify: p.verify, ...(p.maxFee === undefined ? {} : { maxFee: p.maxFee }),
    ...({ priv: p.priv, signer: p.signer } as SignWith),
  }, true);
}

export type { Tx, TxInput, TxOutput, App } from "@inversealtruism/csd-codec";
