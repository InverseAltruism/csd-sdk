// The Scanner's transaction and proof reading: with verifyInclusion on, a transaction's outputs, author and place bound
// to the node's raw body and to a header's merkle root, at a depth the indexer does not supply (scanner.ts header, rules
// (1) to (3)); from H, with rawTxAt, its fee bound to the coins its inputs spend (CONVENTION section 42). Every failure
// throws; nothing here caches.
import { isCoinbaseInput, verifyMerkleProof, txid as codecTxid, type App, type Tx } from "@inversealtruism/csd-codec";
import { recordAuthor } from "@inversealtruism/csd-crypto";
import { feeOfTx, isIndex } from "@inversealtruism/cairnx-core";
import { SourceError } from "./errors.js";

// The 0x-addr a raw scriptPubkey pays (codec form: 40 hex, 0x optional), else null.
export const addrOfScriptPubkey = (spk: unknown): string | null => {
  const a = String(spk ?? "").toLowerCase().replace(/^0x/, "");
  return /^[0-9a-f]{40}$/.test(a) ? "0x" + a : null;
};

/** `body` is set only with verifyInclusion on: the node's txid-bound app payload and the author of its raw tx. `fee` is
 *  set from H only, and only when the Scanner has rawTxAt (feeFromH). */
export interface TxInfo { pos: number; height: number; outputs: { addr: string; value: number }[]; body?: { app: App; signer: string }; fee?: string }

/** Whether a record at `height` carries a fee the Scanner proves: from H, H being ScanOptions.pqHeight. Below H the node
 *  refused every record under the convention's minimum, so a record there needs none (CONVENTION section 42). */
export const feeFromH = (height: number, pqHeight: number | null): boolean => pqHeight !== null && height >= pqHeight;

/** The raw transaction `txid` names, read with rawTxAt and bound by its recomputed txid. */
async function rawTxOf(rawTxAt: (txid: string) => Promise<Tx>, txid: string, what: string): Promise<Tx> {
  const tx = await rawTxAt(txid);
  if (codecTxid(tx).toLowerCase() !== txid.toLowerCase()) throw new Error(`F4: ${what} ${txid} recomputes to a different txid (forged body)`);
  return tx;
}

/** The fee of `rawTx` (cairnx-core feeOfTx): the value of the coin each input spends, read from its source transaction
 *  once that recomputes to the input's prevTxid (`known` holds sources already read), less the outputs. A source that
 *  cannot be read or bound, a coin it does not hold, or a coinbase input throws: the record is left for a later scan,
 *  never given a fee from part of its inputs. */
export async function provenFee(rawTxAt: (txid: string) => Promise<Tx>, txid: string, rawTx: Tx, known: ReadonlyMap<string, Tx> = new Map()): Promise<string> {
  const values: (number | bigint)[] = [];
  for (const [i, input] of rawTx.inputs.entries()) {
    if (isCoinbaseInput(input)) throw new Error(`F4: tx ${txid} input ${i} is a coinbase input`);
    const id = input.prevTxid.toLowerCase(), source = known.get(id) ?? (await rawTxOf(rawTxAt, id, `source tx of ${txid}:`));
    const coin = source.outputs[input.vout];
    if (coin === undefined) throw new Error(`F4: tx ${txid} input ${i} spends output ${input.vout} of ${id}, which it does not hold`);
    values.push(coin.value);
  }
  return feeOfTx(rawTx, values);
}

/** With verifyInclusion off and rawTxAt given: the fee of `txid`, its raw body bound by its recomputed txid. */
export async function feeOfRaw(rawTxAt: (txid: string) => Promise<Tx>, txid: string): Promise<string> {
  return provenFee(rawTxAt, txid, await rawTxOf(rawTxAt, txid, "raw tx for"));
}

/** A merkle proof as csd-indexer's /tx/:id/merkle-proof answers it. */
export interface MerkleProofAnswer { block_height: number; pos: number; merkle: string[]; merkle_root: string }

/** What verifyTx reads: the Scanner's three sources (ScanOptions) and, per scan, its depth reference and depth. */
export interface ProofSources {
  readonly rawTxAt: (txid: string) => Promise<Tx>;
  readonly merkleProofAt: (txid: string) => Promise<MerkleProofAnswer>;
  readonly headerMerkleAt: (height: number) => Promise<string>;
  readonly depthTip: number;
  readonly confDepth: number;
  readonly pqHeight: number | null;
}

// Output binding, gated by verifyInclusion. Demotes the indexer to a
// data source for payments by binding every output to consensus, fail-CLOSED on any gap:
//   (1) conf-depth gate: the tx must be ≥ confDepth below the tip, too-shallow txs
//       (reorg-exposed) don't feed a payment/fee check.
//   (2) txid-recompute BIND: fetch the RAW tx, recompute its txid with the consensus codec, and
//       require it == the expected txid. This binds the OUTPUTS to the txid (the indexer's decoded
//       outputs are otherwise unbound, a real merkle-provable txid could carry fabricated outputs).
//   (3) merkle inclusion: fold the txid via /tx/:id/merkle-proof and require the proof's root == the
//       header merkle at that height (headerMerkleAt). So the txid is mined in a sufficiently deep block
//       of the chain the header source follows.
// Any failure THROWS → the scan surfaces it rather than resolve from unverified payment data.
export async function verifyTx(s: ProofSources, txid: string, height: number, indexerOutputs: { addr: string; value: number }[]): Promise<TxInfo> {
  // (2) txid-recompute bind → authoritative outputs from the raw tx, not the indexer's decode.
  const rawTx = await s.rawTxAt(txid);
  if (codecTxid(rawTx).toLowerCase() !== txid.toLowerCase())
    throw new Error(`F4: raw tx for ${txid} recomputes to a different txid (forged body)`);
  // The proposer or attester is the owner of the coin input 0 spends (recordAuthor, below). The txid strips
  // scriptSigs, so the signature alone could be any key's; the coin's script_pubkey is read from its source tx, which
  // the input's prevTxid commits once that tx recomputes to it: one more node read per record verified, cached with
  // its TxInfo. A coinbase input spends no coin, so nothing is read for it.
  const in0 = rawTx.inputs[0];
  let source: Tx | null = null;
  if (in0 && !isCoinbaseInput(in0)) {
    source = await s.rawTxAt(in0.prevTxid);
    if (codecTxid(source).toLowerCase() !== in0.prevTxid.toLowerCase())
      throw new Error(`F4: source tx ${in0.prevTxid} of ${txid} recomputes to a different txid (forged body)`);
  }
  const outputs: { addr: string; value: number }[] = [];
  // NOTE: deliberately NOT shared with tx()'s output loop, tx() enforces strict `typeof value === "number"`
  // on indexer JSON while this loop must accept the codec's number|bigint, and scriptPubkey is 0x-optional.
  for (const o of rawTx.outputs) {
    const v = Number(o.value);
    if (!Number.isSafeInteger(v) || v < 0) continue;
    const addr = addrOfScriptPubkey(o.scriptPubkey);
    if (!addr) continue;
    outputs.push({ addr, value: v });
  }
  // (3) merkle inclusion against the header source's merkle root.
  const proof = await s.merkleProofAt(txid);
  const verifiedRoot = await s.headerMerkleAt(proof.block_height);
  if (String(verifiedRoot).toLowerCase().replace(/^0x/, "") !== String(proof.merkle_root).toLowerCase().replace(/^0x/, ""))
    throw new Error(`F4: tx ${txid} merkle root != header merkle at ${proof.block_height}`);
  // proof.pos becomes the event's position, which resolve() orders a block by (CONVENTION section 33.4).
  if (!isIndex(proof.pos))
    throw new SourceError("SOURCE_MALFORMED", `F4: tx ${txid} merkle proof has a position that is not a safe integer >= 0 (${String(proof.pos)})`);
  if (!verifyMerkleProof(txid, proof.pos, proof.merkle, proof.merkle_root))
    throw new Error(`F4: tx ${txid} does not merkle-prove into block ${proof.block_height}`);
  // (1) conf-depth gate, AFTER verification, on operands the indexer does not supply. A gate on the
  // indexer-claimed height against the indexer-fed tip would pass a lying indexer that claims a deep height
  // and proves a near-tip block, and a NaN claimed height (NaN < confDepth is false). Neither operand comes
  // from the indexer: depth = verifiedTip - proof.block_height (the merkle-proven
  // height, trusted by the checks just above), and the indexer's own claimed height MUST equal the proven
  // one (else it is lying about where the tx sits). isSafeInteger guards NaN/Infinity on every operand.
  if (!Number.isSafeInteger(proof.block_height) || proof.block_height < 0)
    throw new Error(`F4: tx ${txid} merkle proof has a non-integer block_height ${proof.block_height}`);
  if (height !== proof.block_height)
    throw new Error(`F4: tx ${txid} indexer-claimed height ${height} != merkle-proven height ${proof.block_height} (indexer misreporting)`);
  const depth = s.depthTip - proof.block_height;
  if (!Number.isSafeInteger(depth) || depth < s.confDepth)
    throw new Error(`F4: tx ${txid} verified at ${proof.block_height} is shallower than confDepth ${s.confDepth} (verified tip ${s.depthTip})`);
  // The author is read by the rule of the height the merkle proof proves.
  const signer = recordAuthor(rawTx, source, { height: proof.block_height, pqHeight: s.pqHeight });
  if (!signer) throw new Error(`F4: tx ${txid} has no author: input 0 at height ${proof.block_height} is a coinbase, spends an output its source does not hold, or, below the fork height, is not signed in the 99-byte form by the coin's owner (node misreporting)`);
  // The divergence signal: with verifyInclusion on this is the exact tell that the indexer fed
  // outputs the consensus-bound recompute rejected. Compare the full {addr,value} multiset, not just the
  // count, so a same-count value/addr substitution is also caught. The verified `outputs` win regardless.
  const fp = (os: { addr: string; value: number }[]) => os.map((o) => `${o.addr}:${o.value}`).sort().join(",");
  if (fp(indexerOutputs) !== fp(outputs))
    console.warn(`F4: indexer decode for ${txid} differs from the consensus-bound outputs (indexer=${indexerOutputs.length} verified=${outputs.length}). Using verified outputs; the indexer is lying or buggy`);
  const info: TxInfo = { pos: proof.pos, height: proof.block_height, outputs, body: { app: rawTx.app, signer } };
  if (!feeFromH(proof.block_height, s.pqHeight)) return info;
  return { ...info, fee: await provenFee(s.rawTxAt, txid, rawTx, source === null ? undefined : new Map([[in0!.prevTxid.toLowerCase(), source]])) };
}
