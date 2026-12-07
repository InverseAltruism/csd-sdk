// The block bind: a served block body is the block only when every tx, rebuilt from its body, hashes into the
// merkle root of a header the client verified itself, and every tx is served as the node writes it. The one
// implementation the light client and every consumer that reads block bodies (site, wallet, cairn-sdk) share.
import {
  COINBASE_FIXED_BYTES_PQ, COINBASE_VERSION_PQ, HEADER_VERSION_PQ, MAX_COINBASE_SCRIPTSIG_BYTES_PQ, PQ_HEIGHT, hb, hx, isCoinbaseInput, isHeight,
  isPqHeight, merkleRoot, sigTreeRoot,
  txid as codecTxid, u64, type Tx, type TxInput,
} from "@inversealtruism/csd-codec";
import { parseJsonExact, rpcTxToTx, type RpcTxJson } from "@inversealtruism/csd-client";
import type { VerifiedHeader } from "./index.js";

/** A scriptSig as served. The txid and the merkle root do not commit it, so it attributes nothing on its own:
 *  csd-crypto `authorOf` binds it to the coin the input spends. */
export type UnprovenScriptSig = string & { readonly unproven: "scriptSig is not committed by the txid" };
export type BoundTxBody = Omit<Tx, "inputs"> & { inputs: (Omit<TxInput, "scriptSig"> & { scriptSig: UnprovenScriptSig })[] };

/** One tx of a bound block: its position, its txid re-derived from the body, the body as a codec Tx, and the
 *  node JSON it was rebuilt from, whose `txid` field is that txid. Fields of the JSON outside `RpcTxJson` are as
 *  served and committed by nothing. */
export interface BoundTx { pos: number; txid: string; tx: BoundTxBody; json: RpcTxJson }

export type BlockBind =
  | { ok: true; txs: BoundTx[] }
  | { ok: false; kind: "malformed" | "duplicate-txid" | "body-mismatch"; reason: string };

// The node writes a tx's `txid` as the id its body hashes to and every hash, address and script as 0x and lower-case
// hex. The txid commits no `txid` field, the codec also reads a hex field without 0x or in upper case, and rpcTxToTx
// rebuilds any app type other than None and Propose as an Attest, to the same bytes: such a body matches the merkle
// root while a consumer that reads the served text (verifyTxInclusion returns it) is told another id or drops a record.
/** An address as the node writes it: 0x and 40 lower-case hex digits. */
export const ADDR = /^0x[0-9a-f]{40}$/;
/** A hash as the node writes it (a txid among them): 0x and 64 lower-case hex digits. */
export const HASH = /^0x[0-9a-f]{64}$/;
const BYTES = /^0x(?:[0-9a-f]{2})*$/;
const offForm = (v: unknown, form: RegExp): boolean => typeof v !== "string" || !form.test(v);

/** The first field of a tx that rebuilt without error to the txid `id` which the node would not have written so, or
 *  null. */
function nonCanonicalField(j: RpcTxJson, id: string): string | null {
  if (j.txid !== id) return "txid";
  for (const [k, i] of j.inputs.entries()) {
    if (offForm(i.prev_txid, HASH)) return `inputs[${k}].prev_txid`;
    if (offForm(i.script_sig, BYTES)) return `inputs[${k}].script_sig`;
  }
  for (const [k, o] of j.outputs.entries()) if (offForm(o.script_pubkey, ADDR)) return `outputs[${k}].script_pubkey`;
  const app = j.app, type: unknown = app.type;
  if (app.type === "Propose") return offForm(app.payload_hash, HASH) ? "app.payload_hash" : null;
  if (app.type === "Attest") return offForm(app.proposal_id, HASH) ? "app.proposal_id" : null;
  return type === "None" ? null : "app.type";
}

/** Throws unless `h` is H as a node build can have it (csd-codec isPqHeight). */
export function checkPqHeight(h: unknown, who: string): asserts h is number | null {
  if (!isPqHeight(h)) throw new Error(`${who}: H must be a height above 0 or null, not ${String(h)}`);
}

/** Why a block of height `height`, at or above H, breaks the coinbase rule of H, or null: the first tx is a coinbase of
 *  version 1 whose signature area is 41 to 256 bytes, starts with the height (8 bytes, little-endian) and the version
 *  byte, and then carries the signature root of the block's other transactions. The merkle root commits the coinbase,
 *  so through this root the verified header fixes every signature area of the block, which the txids leave out. */
function coinbaseRuleBreach(txs: BoundTx[], height: number): string | null {
  const cb = txs[0]?.tx;
  if (!cb || cb.inputs.length !== 1 || !isCoinbaseInput(cb.inputs[0]!)) return "tx 0 is not a coinbase";
  if (cb.version !== 1) return `the coinbase's version is ${cb.version}, not 1`;
  const area = hb(cb.inputs[0]!.scriptSig);
  if (area.length < COINBASE_FIXED_BYTES_PQ || area.length > MAX_COINBASE_SCRIPTSIG_BYTES_PQ)
    return `the coinbase's signature area is ${area.length} bytes, not ${COINBASE_FIXED_BYTES_PQ} to ${MAX_COINBASE_SCRIPTSIG_BYTES_PQ}`;
  if (hx(area.subarray(0, 8)) !== hx(u64(height))) return "the coinbase's signature area does not start with the block's height";
  if (area[8] !== COINBASE_VERSION_PQ) return `the coinbase's version byte is ${area[8]}, not ${COINBASE_VERSION_PQ}`;
  if (hx(area.subarray(9, COINBASE_FIXED_BYTES_PQ)) !== sigTreeRoot(txs.map((t) => t.tx as Tx)))
    return "the coinbase's signature root is not the root of the served transactions";
  return null;
}

/** Bind already-parsed node txs to a verified header's merkle root. A tx not served as the node writes it (its `txid`
 *  present and the id its body hashes to, every hash, address and script as 0x and lower-case hex, the app type None,
 *  Propose or Attest) is refused as body-mismatch. `pqHeight` is H, the fork height (csd-codec PQ_HEIGHT when omitted,
 *  null while unnamed): from H the header's version must be 2 (else malformed) and the block must keep the coinbase
 *  rule of H (coinbaseRuleBreach), else body-mismatch. Without H a served signature area is committed by nothing
 *  (UnprovenScriptSig). A verified height that is not a height is malformed. Throws on an H checkPqHeight refuses. */
export function bindBlockTxs(txs: unknown, verified: VerifiedHeader, pqHeight: number | null = PQ_HEIGHT): BlockBind {
  checkPqHeight(pqHeight, "bindBlockTxs");
  const h = verified?.height;
  if (!isHeight(h)) return { ok: false, kind: "malformed", reason: `the verified header's height ${String(h)} is not a height` };
  const pq = pqHeight !== null && h >= pqHeight;
  if (pq && verified.header?.version !== HEADER_VERSION_PQ)
    return { ok: false, kind: "malformed", reason: `block ${h}: header version ${String(verified.header?.version)}, and from the fork height it must be ${HEADER_VERSION_PQ}` };
  if (!Array.isArray(txs)) return { ok: false, kind: "malformed", reason: `block ${h}: the body has no tx list` };
  const out: BoundTx[] = [];
  for (let pos = 0; pos < txs.length; pos++) {
    const j = txs[pos] as RpcTxJson;
    // A tx served without `app` is rebuilt as app None: the merkle compare below still decides, and a tx with
    // the field dropped does not make the whole block unreadable.
    const json = j && typeof j === "object" && !j.app ? { ...j, app: { type: "None" as const } } : j;
    let tx: Tx, id: string;
    try { tx = rpcTxToTx(json); id = codecTxid(tx); }
    catch (e) { return { ok: false, kind: "malformed", reason: `block ${h}: tx ${pos} does not decode (${(e as Error)?.message ?? e})` }; }
    const field = nonCanonicalField(json, id);
    if (field !== null) return { ok: false, kind: "body-mismatch", reason: `block ${h}: tx ${pos} serves ${field} not as the node writes it` };
    out.push({ pos, txid: id, tx: tx as BoundTxBody, json });
  }
  const ids = out.map((t) => t.txid.toLowerCase());
  // merkleRoot pairs an odd last node with itself, so a body that repeats its last tx hashes to the honest root
  // (CVE-2012-2459); a valid block holds each txid once.
  if (new Set(ids).size !== ids.length)
    return { ok: false, kind: "duplicate-txid", reason: `block ${h} repeats a txid (a malleated body)` };
  if (merkleRoot(ids).toLowerCase() !== String(verified.header.merkle).toLowerCase())
    return { ok: false, kind: "body-mismatch", reason: `block ${h} does not match its verified merkle root` };
  if (pq) {
    const breach = coinbaseRuleBreach(out, h);
    if (breach !== null) return { ok: false, kind: "body-mismatch", reason: `block ${h}: ${breach}` };
  }
  return { ok: true, txs: out };
}

/** Bind a node `/block` response body, as text, to a header the caller verified (PoW, LWMA, links), with H as
 *  bindBlockTxs takes it. The text is parsed with parseJsonExact, so a u64 above 2^53 keeps its exact value through the
 *  txid recompute. */
export function bindBlockBody(bodyText: string, verified: VerifiedHeader, pqHeight: number | null = PQ_HEIGHT): BlockBind {
  checkPqHeight(pqHeight, "bindBlockBody");
  let body: unknown;
  try { body = parseJsonExact(bodyText); }
  catch (e) { return { ok: false, kind: "malformed", reason: `block ${verified.height}: the body is not JSON (${(e as Error)?.message ?? e})` }; }
  const b = body as { ok?: unknown; txs?: unknown } | null;
  if (!b || typeof b !== "object" || b.ok === false) return { ok: false, kind: "malformed", reason: `block ${verified.height}: the node returned no block` };
  return bindBlockTxs(b.txs, verified, pqHeight);
}
