// The node's transaction rules as a pure verifier: what mempool admission decides with state/utxo.rs
// (validate_tx_structure_noncoinbase, validate_tx_inputs_outputs before H or check_inputs_pq from H, enforce_app_fee_floor,
// validate_app_sanity), in its order, one reason per refusal. Left to the caller: a record's expires_epoch against the
// block's epoch (it needs only the height) and an attestation's record, both outside those functions, so a comparison
// with the node's validate_tx_for_mempool filters them.
import {
  COINBASE_MATURITY, KEY_RECORD_DOMAIN, MAX_DOMAIN_BYTES, MAX_TX_BYTES, MAX_TX_INPUTS, MAX_TX_OUTPUTS, MAX_URI_BYTES, MIN_FEE_ATTEST,
  MIN_FEE_PROPOSE, MIN_OUTPUT_VALUE, rulesFeeFloor, SCRIPTSIG_NEW_BYTES, SCRIPTSIG_OLD_BYTES, SCRIPTSIG_OLD_TAG,
  SCRIPTSIG_SAME_BYTES, TX_VERSION, hb, hbFixed, hx, isCoinbaseInput, isHeight, isKeyRecordsFrom, isPqHeight, keyRecordCommitment, rustTrim, serialize,
  sighash, utf8ToBytes, type App, type Tx,
} from "@inversealtruism/csd-codec";
import { addrFromPub, keyCommitment, newAddress, parseScriptSig, verifyDigest } from "@inversealtruism/csd-crypto";
import { parseSigArea } from "./sigarea.js";
import { verifyTxDigest } from "./sign.js";

/** Every reason verifyTx refuses for, one per refusal the node makes, grouped by the node's stages. The package
 *  README's table gives each one's rule. */
export const TX_REFUSALS = [
  // Mempool admission, and a block for every transaction after its first.
  "coinbase",
  // validate_tx_structure_noncoinbase.
  "version", "no-inputs", "no-outputs", "too-large", "too-many-inputs", "too-many-outputs", "area-length", "output-below-floor",
  "duplicate-input",
  // The coins and, from H, the fee floor: validate_tx_inputs_outputs before H, check_inputs_pq from H.
  "missing-coin", "immature-reward", "value-overflow", "outputs-exceed-inputs", "fee-below-floor",
  // The signature areas, input by input.
  "old-sig-tag", "old-pub-tag", "old-key-prefix", "pubkey-hash-mismatch", "bad-ecdsa-signature", "bad-slh-signature",
  "key-not-committed", "old-form-on-bound-address", "first-input-form", "later-input-not-old", "later-input-not-same",
  // enforce_app_fee_floor before H.
  "fee-below-propose-floor", "fee-below-attest-floor",
  // validate_app_sanity.
  "domain-empty", "uri-empty", "domain-too-long", "uri-too-long", "domain-chars", "uri-chars", "expiry-too-large",
  "payload-hash-zero", "key-topic-not-key-record", "proposal-id-zero",
] as const;
export type TxRefusal = (typeof TX_REFUSALS)[number];

/** The coin an input spends: its owner's 20-byte address (0x and lower-case hex), its value, whether it is a block
 *  reward and the height of its block. */
export interface SpentCoin { readonly address: string; readonly value: bigint; readonly coinbase: boolean; readonly height: number }

/**
 * Where a transaction is judged. `height`: the block it is judged for (a waiting transaction: the next block).
 * `pqHeight`: H, null while unnamed (csd-codec isPqHeight). `keyRecordsFrom`: K, the height key records count from,
 * null while unnamed and named whenever H is (csd-codec isKeyRecordsFrom); from H a record in the key topic is refused
 * unless its transaction's locktime is K. `coins[i]`: the coin input i spends, null when there is
 * none. `keys`: for each address that has a key record at this place in the chain, keyed by the address as a coin
 * writes it, the record's commitment (0x and 64 lower-case hex digits); read from H only.
 */
export interface VerifyTxContext {
  readonly height: number;
  readonly pqHeight: number | null;
  readonly keyRecordsFrom: number | null;
  readonly coins: readonly (SpentCoin | null)[];
  readonly keys: ReadonlyMap<string, string>;
}

export type TxVerdict = { ok: true; fee: bigint } | { ok: false; code: TxRefusal };

const U64_MAX = (1n << 64n) - 1n;
const U32_MAX = 0xffff_ffffn;
const ADDR = /^0x[0-9a-f]{40}$/, COMMITMENT = /^0x[0-9a-f]{64}$/;
const refuse = (code: TxRefusal): TxVerdict => ({ ok: false, code });

const isCoin = (c: unknown): c is SpentCoin => {
  const k = c as SpentCoin;
  return typeof k === "object" && k !== null && typeof k.address === "string" && ADDR.test(k.address) && typeof k.value === "bigint" &&
    k.value >= 0n && k.value <= U64_MAX && typeof k.coinbase === "boolean" && isHeight(k.height);
};

function checkContext(tx: Tx, ctx: VerifyTxContext): void {
  if (!isHeight(ctx?.height)) throw new Error("verifyTx: ctx.height must be a non-negative safe integer");
  if (!isPqHeight(ctx.pqHeight)) throw new Error("verifyTx: ctx.pqHeight must be null or a height above 0");
  if (!isKeyRecordsFrom(ctx.keyRecordsFrom)) throw new Error("verifyTx: ctx.keyRecordsFrom must be null or a height from 1 to 2^32 - 1");
  if (ctx.pqHeight !== null && (ctx.keyRecordsFrom === null || ctx.keyRecordsFrom > ctx.pqHeight))
    throw new Error("verifyTx: a named ctx.pqHeight needs ctx.keyRecordsFrom named and at most it");
  if (!Array.isArray(ctx.coins) || ctx.coins.length !== tx.inputs.length) throw new Error("verifyTx: ctx.coins must hold one entry per input");
  for (const c of ctx.coins) if (c !== null && !isCoin(c)) throw new Error("verifyTx: a coin is { address: 0x and 40 lower-case hex digits, value: a u64 bigint, coinbase: boolean, height }, or null");
  if (typeof ctx.keys?.get !== "function") throw new Error("verifyTx: ctx.keys must be a map of address to commitment");
}

function boundTo(keys: ReadonlyMap<string, string>, addr: string): string | undefined {
  const c = keys.get(addr);
  if (c !== undefined && (typeof c !== "string" || !COMMITMENT.test(c))) throw new Error(`verifyTx: the commitment of ${addr} must be 0x and 64 lower-case hex digits`);
  return c;
}

function structureRefusal(tx: Tx, areas: Uint8Array[], size: number, pq: boolean): TxRefusal | null {
  if (pq && tx.version !== TX_VERSION) return "version";
  if (tx.inputs.length === 0) return "no-inputs";
  if (tx.outputs.length === 0) return "no-outputs";
  if (size > MAX_TX_BYTES) return "too-large";
  if (tx.inputs.length > MAX_TX_INPUTS) return "too-many-inputs";
  if (tx.outputs.length > MAX_TX_OUTPUTS) return "too-many-outputs";
  for (const a of areas) {
    if (a.length !== SCRIPTSIG_OLD_BYTES && !(pq && (a.length === SCRIPTSIG_NEW_BYTES || a.length === SCRIPTSIG_SAME_BYTES))) return "area-length";
  }
  if (pq && tx.outputs.some((o) => BigInt(o.value) < BigInt(MIN_OUTPUT_VALUE))) return "output-below-floor";
  const seen = new Set<string>();
  for (const i of tx.inputs) {
    const op = `${i.prevTxid}:${i.vout}`;
    if (seen.has(op)) return "duplicate-input";
    seen.add(op);
  }
  return null;
}

/** The sum of the outputs, or null past 2^64 - 1. */
function outputSum(tx: Tx): bigint | null {
  let sum = 0n;
  for (const o of tx.outputs) if ((sum += BigInt(o.value)) > U64_MAX) return null;
  return sum;
}

/** One 99-byte area against the coin's address: its layout, from H its key's first byte, its key's hash, then its
 *  signature. `parseSigArea` decides the layout; the first byte only tells the node's two refusals of it apart. */
function oldFormRefusal(area: Uint8Array, addr: string, digest: () => string, pq: boolean): TxRefusal | null {
  const old = parseSigArea(area)?.form === "old" ? parseScriptSig(hx(area)) : null;
  if (!old) return area[0] !== SCRIPTSIG_OLD_TAG ? "old-sig-tag" : "old-pub-tag";
  const key0 = hb(old.pub33)[0];
  if (pq && key0 !== 2 && key0 !== 3) return "old-key-prefix";
  if (addrFromPub(old.pub33) !== addr) return "pubkey-hash-mismatch";
  return verifyDigest(old.sig64, old.pub33, digest()) ? null : "bad-ecdsa-signature";
}

function inputsBeforeH(tx: Tx, areas: Uint8Array[], coins: readonly (SpentCoin | null)[], digest: () => string): TxVerdict {
  let inSum = 0n;
  for (let i = 0; i < areas.length; i++) {
    const coin = coins[i];
    if (!coin) return refuse("missing-coin");
    const r = oldFormRefusal(areas[i]!, coin.address, digest, false);
    if (r) return refuse(r);
    if ((inSum += coin.value) > U64_MAX) return refuse("value-overflow");
  }
  const outSum = outputSum(tx);
  if (outSum === null) return refuse("value-overflow");
  if (outSum > inSum) return refuse("outputs-exceed-inputs");
  return { ok: true, fee: inSum - outSum };
}

/** From H: every coin and the fee floor before any signature; then by address, in input order, the first input in a
 *  full form and the later ones in the form it fixes. */
function inputsFromH(tx: Tx, areas: Uint8Array[], ctx: VerifyTxContext, size: number, digest: () => string): TxVerdict {
  let inSum = 0n;
  const coins: SpentCoin[] = [];
  for (const coin of ctx.coins) {
    if (!coin) return refuse("missing-coin");
    if (coin.coinbase && ctx.height - coin.height < COINBASE_MATURITY) return refuse("immature-reward");
    if ((inSum += coin.value) > U64_MAX) return refuse("value-overflow");
    coins.push(coin);
  }
  const outSum = outputSum(tx);
  if (outSum === null) return refuse("value-overflow");
  if (outSum > inSum) return refuse("outputs-exceed-inputs");
  const fee = inSum - outSum;
  if (fee < BigInt(rulesFeeFloor(size))) return refuse("fee-below-floor");

  const first = new Map<string, "old" | "new">();
  for (let i = 0; i < areas.length; i++) {
    const addr = coins[i]!.address, area = areas[i]!, form = first.get(addr), parsed = parseSigArea(area);
    if (form === undefined) {
      const bound = boundTo(ctx.keys, addr);
      if (parsed?.form === "new") {
        const pub = hx(parsed.pub);
        if (bound !== undefined && keyCommitment(pub) !== bound) return refuse("key-not-committed");
        if (bound === undefined && newAddress(pub) !== addr) return refuse("pubkey-hash-mismatch");
        if (!verifyTxDigest(hb(digest()), parsed.sig, parsed.pub)) return refuse("bad-slh-signature");
        first.set(addr, "new");
      } else if (area.length === SCRIPTSIG_OLD_BYTES) {
        if (bound !== undefined) return refuse("old-form-on-bound-address");
        const r = oldFormRefusal(area, addr, digest, true);
        if (r) return refuse(r);
        first.set(addr, "old");
      } else {
        return refuse("first-input-form");
      }
    } else if (form === "old") {
      if (area.length !== SCRIPTSIG_OLD_BYTES) return refuse("later-input-not-old");
      const r = oldFormRefusal(area, addr, digest, true);
      if (r) return refuse(r);
    } else if (parsed?.form !== "same") {
      return refuse("later-input-not-same");
    }
  }
  return { ok: true, fee };
}

function feeRefusalBeforeH(app: App, fee: bigint): TxRefusal | null {
  if (app.type === "Propose" && fee < BigInt(MIN_FEE_PROPOSE)) return "fee-below-propose-floor";
  if (app.type === "Attest" && fee < BigInt(MIN_FEE_ATTEST)) return "fee-below-attest-floor";
  return null;
}

const isZero = (hash: string): boolean => hbFixed(hash, 32).every((b) => b === 0);
const bytesOf = (s: string): number => utf8ToBytes(s).length;
// Tested on UTF-16 code units, which is the node's test on UTF-8 bytes: a code unit at or above 0x80 is a character
// whose every UTF-8 byte is at or above 0x80, outside the topic's set and inside the text's.
const TOPIC = /^[A-Za-z0-9._:/-]*$/;
const textOk = (s: string): boolean => {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c !== 9 && c !== 10 && (c < 0x20 || c === 0x7f)) return false;
  }
  return true;
};

function payloadRefusal(tx: Tx, pq: boolean, keyRecordsFrom: number | null): TxRefusal | null {
  const app = tx.app;
  if (app.type === "Attest") return isZero(app.proposalId) ? "proposal-id-zero" : null;
  if (app.type !== "Propose") return null;
  if (pq ? app.domain === "" : rustTrim(app.domain) === "") return "domain-empty";
  if (pq ? app.uri === "" : rustTrim(app.uri) === "") return "uri-empty";
  if (bytesOf(app.domain) > MAX_DOMAIN_BYTES) return "domain-too-long";
  if (bytesOf(app.uri) > MAX_URI_BYTES) return "uri-too-long";
  if (pq && !TOPIC.test(app.domain)) return "domain-chars";
  if (pq && !textOk(app.uri)) return "uri-chars";
  if (pq && BigInt(app.expiresEpoch) > U32_MAX) return "expiry-too-large";
  if (isZero(app.payloadHash)) return "payload-hash-zero";
  if (pq && app.domain === KEY_RECORD_DOMAIN && keyRecordCommitment(tx, keyRecordsFrom) === null) return "key-topic-not-key-record";
  return null;
}

/**
 * The node's verdict on `tx`, offered for the block at `ctx.height`: `{ ok: true, fee }` when its transaction rules
 * admit it, else the first refusal in mempool admission's order. Before H each input is checked with its signature in
 * turn; from H every coin and the fee floor come before any signature. A block from H checks signatures after its
 * other rules, so a transaction refused for a signature and a later rule is refused there for the later one; the
 * verdict is the same. Outpoints are compared as bytes, whatever the spelling of their txids. Throws on a `tx` the
 * codec cannot encode and on a malformed `ctx`.
 */
export function verifyTx(tx: Tx, ctx: VerifyTxContext): TxVerdict {
  const size = serialize(tx).length;
  checkContext(tx, ctx);
  const t: Tx = { ...tx, inputs: tx.inputs.map((i) => ({ ...i, prevTxid: hx(hbFixed(i.prevTxid, 32)) })) };
  if (t.inputs.length === 1 && isCoinbaseInput(t.inputs[0]!)) return refuse("coinbase");
  const pq = ctx.pqHeight !== null && ctx.height >= ctx.pqHeight;
  const areas = t.inputs.map((i) => hb(i.scriptSig));
  const structure = structureRefusal(t, areas, size, pq);
  if (structure) return refuse(structure);
  let digest: string | undefined;
  const sigDigest = (): string => (digest ??= sighash(t));
  const io = pq ? inputsFromH(t, areas, ctx, size, sigDigest) : inputsBeforeH(t, areas, ctx.coins, sigDigest);
  if (!io.ok) return io;
  const feeRefusal = pq ? null : feeRefusalBeforeH(t.app, io.fee);
  if (feeRefusal) return refuse(feeRefusal);
  const payload = payloadRefusal(t, pq, ctx.keyRecordsFrom);
  return payload ? refuse(payload) : io;
}
