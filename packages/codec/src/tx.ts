// Transaction types + the consensus bincode codec (fixint, little-endian).
//
// Encoding rules (verified against types/mod.rs + codec/mod.rs, golden-vector-gated):
//   u32/u64           → 4/8 raw LE bytes
//   Vec<T>            → u64 LE length prefix, then elements (fixint mode → NOT varint)
//   serde_bytes       → u64 LE length, then raw bytes (the script_sig)
//   [u8;N] fixed      → N raw bytes, no length prefix (Hash32/Hash20)
//   externally-tagged → u32 LE variant index, then fields in declaration order (AppPayload)
//   String            → u64 LE length, then UTF-8 bytes
// Field order is frozen: Transaction{version,inputs,outputs,locktime,app}.
//
//   txid    = sha256d(bincode(stripped_tx))
//   wtxid   = sha256d(bincode(tx)), every signature area inside
//   sighash = sha256d( tagged_hash("CSD_SIG_V1", bincode(stripped_tx) ‖ CHAIN_ID_HASH) )
import { sha256 } from "@noble/hashes/sha256";
import { concatBytes, utf8ToBytes } from "@noble/hashes/utils";
import { hb, hx, hbFixed, u32, u64, lenBytes, sha256d, utf8Strict } from "./bytes.js";
import { CHAIN_ID_HASH, MAX_TX_BYTES, MAX_TX_INPUTS, MAX_TX_OUTPUTS } from "./params.js";
import { deserializeHeader, HEADER_BYTES, type BlockHeader } from "./header.js";

export type App =
  | { type: "None" }
  | { type: "Propose"; domain: string; payloadHash: string; uri: string; expiresEpoch: number | bigint }
  | { type: "Attest"; proposalId: string; score: number; confidence: number };

export interface TxInput { prevTxid: string; vout: number; scriptSig: string }
export interface TxOutput { value: number | bigint; scriptPubkey: string }
export interface Tx { version: number; inputs: TxInput[]; outputs: TxOutput[]; locktime: number; app: App }

/** The coinbase input sentinel (prevTxid all-zero, vout 0xffffffff). Exported (Plan 57 B4) so
 *  scanners/tools stop re-typing the literals; the u32 writer's bounds-reject exists precisely
 *  because vout=-1 would forge COINBASE_VOUT. */
export const COINBASE_TXID = "0x" + "00".repeat(32);
export const COINBASE_VOUT = 0xffffffff;
export const isCoinbaseInput = (i: TxInput): boolean => i.prevTxid === COINBASE_TXID && i.vout === COINBASE_VOUT;

/** Strip script_sig from every non-coinbase input (the txid/sighash preimage). */
export function strippedTx(tx: Tx): Tx {
  return { ...tx, inputs: tx.inputs.map((i) => (isCoinbaseInput(i) ? i : { ...i, scriptSig: "0x" })) };
}

function serializeApp(app: App): Uint8Array {
  if (app.type === "None") return u32(0);
  if (app.type === "Propose")
    return concatBytes(u32(1), lenBytes(utf8Strict(app.domain, "Propose domain")), hbFixed(app.payloadHash, 32), lenBytes(utf8Strict(app.uri, "Propose uri")), u64(app.expiresEpoch));
  return concatBytes(u32(2), hbFixed(app.proposalId, 32), u32(app.score), u32(app.confidence));
}

/** Consensus bincode serialization of a transaction (as-is — does NOT strip). */
export function serialize(tx: Tx): Uint8Array {
  const parts: Uint8Array[] = [u32(tx.version), u64(tx.inputs.length)];
  for (const i of tx.inputs) parts.push(hbFixed(i.prevTxid, 32), u32(i.vout), lenBytes(hb(i.scriptSig)));
  parts.push(u64(tx.outputs.length));
  for (const o of tx.outputs) parts.push(u64(o.value), hbFixed(o.scriptPubkey, 20));
  parts.push(u32(tx.locktime), serializeApp(tx.app));
  return concatBytes(...parts);
}

/** txid = sha256d(bincode(stripped_tx)). */
export function txid(tx: Tx): string { return hx(sha256d(serialize(strippedTx(tx)))); }

/** The hash of a whole transaction, every signature area inside it: sha256d(serialize(tx)), the node's wtxid. Two
 *  signatures over one body share a txid and differ here. */
export function wtxid(tx: Tx): string { return hx(sha256d(serialize(tx))); }

function treeHash(leaves: Uint8Array[]): Uint8Array {
  if (leaves.length === 0) return sha256(new Uint8Array(0));
  if (leaves.length === 1) return leaves[0]!;
  let k = 1;
  while (k * 2 < leaves.length) k *= 2;
  return sha256(concatBytes(Uint8Array.of(1), treeHash(leaves.slice(0, k)), treeHash(leaves.slice(k))));
}

/** RFC 9162's Merkle Tree Hash over `entries`: a leaf is SHA-256(0x00 || entry), a pair SHA-256(0x01 || left || right),
 *  the split at the largest power of two below the count, an odd entry never doubled, the empty tree SHA-256 of
 *  nothing. The node's signature tree. */
export function sigTreeRootOfEntries(entries: Uint8Array[]): string {
  return hx(treeHash(entries.map((e) => sha256(concatBytes(Uint8Array.of(0), e)))));
}

/** The signature root a coinbase carries from H: the tree over the wtxid of every transaction after the coinbase, in
 *  block order (`txs[0]` is the coinbase and is left out, since it holds the root). Throws on a transaction the codec
 *  cannot encode. */
export function sigTreeRoot(txs: Tx[]): string {
  return sigTreeRootOfEntries(txs.slice(1).map((tx) => hb(wtxid(tx))));
}

/** tagged_hash(tag, msg) = sha256( sha256(tag) ‖ sha256(tag) ‖ msg ) — the frozen CSD construction. */
export function taggedHash(tag: string, msg: Uint8Array): Uint8Array {
  const t = sha256(utf8ToBytes(tag));
  return sha256(concatBytes(t, t, msg));
}

/** sighash = sha256d( tagged_hash("CSD_SIG_V1", bincode(stripped_tx) ‖ CHAIN_ID_HASH) ). */
export function sighash(tx: Tx): string {
  return hx(sha256d(taggedHash("CSD_SIG_V1", concatBytes(serialize(strippedTx(tx)), CHAIN_ID_HASH))));
}

// ── deserialize (inverse of serialize) — for the light client / explorer reading raw bytes ──
class Reader {
  private o = 0;
  constructor(private readonly b: Uint8Array, private readonly dv = new DataView(b.buffer, b.byteOffset, b.byteLength)) {}
  // Bounds-check before the DataView read so a truncated body throws the codec's documented error
  // (not a native RangeError) — uniform failure mode for untrusted-bytes callers (audit L16).
  u32(): number { if (this.o + 4 > this.b.length) throw new Error("unexpected end of bytes"); const v = this.dv.getUint32(this.o, true); this.o += 4; return v; }
  u64(): bigint { if (this.o + 8 > this.b.length) throw new Error("unexpected end of bytes"); const v = this.dv.getBigUint64(this.o, true); this.o += 8; return v; }
  take(n: number): Uint8Array { const v = this.b.subarray(this.o, this.o + n); if (v.length !== n) throw new Error("unexpected end of bytes"); this.o += n; return v; }
  vec(): Uint8Array { return this.take(Number(this.u64())); }
  fixedHex(n: number): string { return hx(this.take(n)); }
  // fatal:true REJECTS invalid UTF-8 in domain/uri exactly as the Rust node's bincode read_string and
  // the Python reference do. ignoreBOM:true is LOAD-BEARING: without it TextDecoder strips a leading
  // U+FEFF, so serialize(deserialize(x)) != x and the re-derived txid/sighash diverge from the node
  // (MF-16). With ignoreBOM the BOM is preserved as content, restoring the byte round-trip (NEW-2/L10).
  str(): string { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(this.vec()); }
  get offset(): number { return this.o; }
  get length(): number { return this.b.length; }
}

function readApp(r: Reader): App {
  const tag = r.u32();
  if (tag === 0) return { type: "None" };
  if (tag === 1) return { type: "Propose", domain: r.str(), payloadHash: r.fixedHex(32), uri: r.str(), expiresEpoch: r.u64() };
  if (tag === 2) return { type: "Attest", proposalId: r.fixedHex(32), score: r.u32(), confidence: r.u32() };
  throw new Error(`unknown AppPayload variant ${tag}`);
}

// One transaction from `r`; `limits` refuses an input or output count above the node's caps before its read loop.
function readTx(r: Reader, limits: boolean): Tx {
  const version = r.u32();
  const nIn = Number(r.u64());
  if (limits && nIn > MAX_TX_INPUTS) throw new Error(`too many inputs (${nIn} > MAX_TX_INPUTS=${MAX_TX_INPUTS})`);
  const inputs: TxInput[] = [];
  for (let i = 0; i < nIn; i++) inputs.push({ prevTxid: r.fixedHex(32), vout: r.u32(), scriptSig: hx(r.vec()) });
  const nOut = Number(r.u64());
  if (limits && nOut > MAX_TX_OUTPUTS) throw new Error(`too many outputs (${nOut} > MAX_TX_OUTPUTS=${MAX_TX_OUTPUTS})`);
  const outputs: TxOutput[] = [];
  for (let i = 0; i < nOut; i++) outputs.push({ value: r.u64(), scriptPubkey: r.fixedHex(20) });
  const locktime = r.u32();
  const app = readApp(r);
  return { version, inputs, outputs, locktime, app };
}

/**
 * Parse consensus bincode bytes back into a Tx (mirror of `serialize`). Enforces the SAME limits the
 * Rust node does at the mempool boundary (MAX_TX_BYTES / MAX_TX_INPUTS / MAX_TX_OUTPUTS) and rejects
 * trailing bytes, so decoding untrusted bytes (e.g. from a gateway) can't be coerced into an
 * over-allocation, and a non-canonical encoding doesn't parse "successfully" (finding C-S1). The
 * length caps are checked BEFORE the read loops so a forged huge count is rejected immediately.
 */
export function deserialize(bytes: Uint8Array): Tx {
  if (bytes.length > MAX_TX_BYTES) throw new Error(`tx too large (${bytes.length} > MAX_TX_BYTES=${MAX_TX_BYTES})`);
  const r = new Reader(bytes);
  const tx = readTx(r, true);
  if (r.offset !== bytes.length) throw new Error(`trailing bytes after tx (${bytes.length - r.offset} extra) — non-canonical encoding`);
  return tx;
}

/** A block: its header and its transactions, the coinbase first (the node's types::Block). */
export interface Block { header: BlockHeader; txs: Tx[] }

/**
 * Parse a block's consensus bytes: the 84-byte header, a u64 count, then each transaction as `deserialize` reads one.
 * Trailing bytes are refused. No size or count limit applies here, as none applies in the node's decode of a block: a
 * transaction over MAX_TX_BYTES or its counts decodes and is refused by the transaction rules after (csd-slh
 * verifyTx), and the block's size is judged on its bytes (MAX_BLOCK_BYTES, MAX_BLOCK_BYTES_PQ, and from H
 * blockBytesWithoutSignatures against MAX_BLOCK_BYTES_WITHOUT_SIGNATURES_PQ). Throws on bytes that are no block.
 */
export function deserializeBlock(bytes: Uint8Array): Block {
  const r = new Reader(bytes);
  const header = deserializeHeader(r.take(HEADER_BYTES));
  const n = Number(r.u64());
  const txs: Tx[] = [];
  // Each transaction reads at least 28 bytes, so a forged count ends in "unexpected end of bytes", not a long loop.
  for (let i = 0; i < n; i++) txs.push(readTx(r, false));
  if (r.offset !== bytes.length) throw new Error(`trailing bytes after block (${bytes.length - r.offset} extra)`);
  return { header, txs };
}

/** The size of `block` without its signatures, the node's crypto::block_bytes_without_signatures: `bytes`, the block's
 *  size in the consensus encoding, less the signature area of every input of every transaction after the coinbase,
 *  each area emptied to its 8-byte length. The coinbase stays whole. Throws when `bytes` is not a safe integer at
 *  least the signature bytes it takes away, which no encoded block is. */
export function blockBytesWithoutSignatures(block: Block, bytes: number): number {
  let signatures = 0;
  for (const tx of block.txs.slice(1)) for (const i of tx.inputs) signatures += hb(i.scriptSig).length;
  if (!Number.isSafeInteger(bytes) || bytes < signatures) throw new Error(`blockBytesWithoutSignatures: ${bytes} is not the size of a block with ${signatures} signature bytes`);
  return bytes - signatures;
}
