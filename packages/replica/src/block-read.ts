// One block answer bound: its header hashed and equal to the hash served, its prev equal to the block before when
// that is known, its body bound to the header's merkle root (csd-light bindBlockTxs), and the author of each picked
// transaction bound by csd-crypto recordAuthor to the owner of the coin its first input spends, read from the source
// transaction once its txid is recomputed (CONVENTION section 33.5); below the fork height H, or while it is null, the
// first input must also carry that owner's 99-byte signature. The source transaction is the block answer's
// `spent_tx` field when the answer carries one (P3; our hosted route does not serve it yet) and it hashes to the
// spent id, else the session's /tx/:id, unless the reader keeps the sources it read (keptSources, one per hosted
// source). From H, the fee of each picked transaction is bound the same way (CONVENTION
// section 42): the value of the coin every input spends, read from its source transaction and bound by cairnx-core
// feeFromSources; below H, and while H is null, no fee is read. A node's answers bypass every cache (http.ts), so a refusal is final at once;
// the hosted source's pages may come from an edge cache and are read again before a refusal (hosted-blocks.ts).
import { blockEvents, blockMembers, feeFromSources, HASH_RE, type ChainEvent, type EventRule, type EventsSoFar } from "@inversealtruism/cairnx-core";
import { PQ_HEIGHT, headerHash, isCoinbaseInput, isPqHeight, serialize, strippedTx, txid as codecTxid, type BlockHeader, type Tx } from "@inversealtruism/csd-codec";
import { rpcHeaderToHeader, rpcTxToTx, type CsdClient, type RpcHeaderJson, type RpcTxJson } from "@inversealtruism/csd-client";
import { recordAuthor } from "@inversealtruism/csd-crypto";
import { bindBlockTxs, type BoundTx } from "@inversealtruism/csd-light";
import { ReplicaConfigError, SourceError, messageOf } from "./errors.js";
import type { Session } from "./http.js";
import type { AuthorScope, BoundBlock } from "./types.js";

/** The transactions of a bound block whose authors a read binds. */
export type Pick = (txs: readonly BoundTx[]) => readonly BoundTx[];
const PREFETCH = 4;

export const pickOf = (scope: AuthorScope, rule: EventRule): Pick => (txs) =>
  scope === "none" ? [] : txs.filter((t) => t.pos > 0 && (scope === "all" || t.tx.app.type === "Attest" ||
    (t.tx.app.type === "Propose" && t.tx.app.domain === rule.domain)));

/** A block answer's header, hashed and checked against the hash served, its height and, when given, `prev`. */
export interface Served { readonly height: number; readonly hash: string; readonly header: BlockHeader; readonly txs: unknown }

export function headerOf(v: unknown, height: number, prev: string | null): Served {
  const b = v as { height?: unknown; hash?: unknown; header?: RpcHeaderJson; txs?: unknown } | null;
  if (b === null || typeof b !== "object" || b.height !== height || typeof b.hash !== "string") {
    throw new SourceError("SOURCE_MALFORMED", `block ${height}: the answer is not the block at ${height}`);
  }
  let header: BlockHeader, hash: string;
  try {
    header = rpcHeaderToHeader(b.header as RpcHeaderJson);
    hash = headerHash(header);
  } catch (e) {
    throw new SourceError("SOURCE_MALFORMED", `block ${height}: the header does not encode (${messageOf(e)})`);
  }
  if (hash !== b.hash.toLowerCase()) throw new SourceError("HEADER_INVALID", `block ${height}: the header hashes to ${hash}, not ${b.hash}`);
  if (prev !== null && String(header.prev).toLowerCase() !== prev) throw new SourceError("BRANCH_MOVED", `block ${height} does not link to ${prev}`);
  return { height, hash, header, txs: b.txs };
}

// The transaction a node JSON decodes to when its txid is `id`, else the reason it is not.
function txWithId(json: unknown, id: string): Tx | string {
  try {
    const tx = rpcTxToTx(json as RpcTxJson), again = codecTxid(tx);
    return again === id ? tx : `it has the txid ${again}`;
  } catch (e) {
    return `it does not decode (${messageOf(e)})`;
  }
}

async function sourceTx(c: CsdClient, id: string, served: unknown): Promise<Tx> {
  const inBlock = served === undefined ? null : txWithId(served, id);
  if (inBlock !== null && typeof inBlock !== "string") return inBlock;
  const info = await c.tx(id);
  if (info?.ok !== true || info.tx === undefined) throw new SourceError("SOURCE_UNAVAILABLE", `the node does not have the source transaction ${id}`);
  const tx = txWithId(info.tx, id);
  if (typeof tx === "string") throw new SourceError("AUTHOR_UNBOUND", `the source transaction served for ${id}: ${tx}`);
  return tx;
}

/** Source transactions kept across block reads, each one that sourceTx returned under its id, held without its
 *  signature areas (csd-codec strippedTx): recordAuthor and feeFromSources read only a source's outputs and its txid,
 *  which strippedTx keeps. At most `count` of them and `bytes` of their encodings, the least recently used dropped
 *  first. A failed read is not kept. KEPT_SOURCES is above the inputs one block can carry (each takes 44 bytes outside
 *  its signature area, of at most 2 MiB a block: under 47,700), so the byte bound is the one that can drop a source
 *  the block being bound still needs: a block whose sources pass KEPT_SOURCE_BYTES reads some of them again at each
 *  bind. */
export interface KeptSources { get(id: string): Tx | undefined; add(id: string, tx: Tx): void; readonly size: number; readonly bytes: number }
export const KEPT_SOURCES = 65_536, KEPT_SOURCE_BYTES = 32 * 1024 * 1024;
export function keptSources(count = KEPT_SOURCES, bytes = KEPT_SOURCE_BYTES): KeptSources {
  const m = new Map<string, { tx: Tx; n: number }>();
  let held = 0;
  return {
    get(id) {
      const e = m.get(id);
      if (e !== undefined) { m.delete(id); m.set(id, e); }
      return e?.tx;
    },
    add(id, tx) {
      // The txid check before add encoded this same stripped form, so serialize takes it (kept-sources.test.ts).
      const bare = strippedTx(tx), n = serialize(bare).length;
      if (n > bytes || m.has(id)) return;
      m.set(id, { tx: bare, n });
      held += n;
      for (const [k, e] of m) {
        if (m.size <= count && held <= bytes) break;
        m.delete(k);
        held -= e.n;
      }
    },
    get size() { return m.size; },
    get bytes() { return held; },
  };
}

// The source transaction of an id, read once per bound block and not at all when `kept` holds it.
type SourceOf = (id: string, served?: unknown) => Promise<Tx>;
const sourcesOf = (c: CsdClient, kept: KeptSources | undefined): SourceOf => {
  const memo = new Map<string, Promise<Tx>>();
  return (id, served) => {
    let src = memo.get(id);
    if (src === undefined) {
      const k = kept?.get(id);
      src = k !== undefined ? Promise.resolve(k) : sourceTx(c, id, served).then((tx) => { kept?.add(id, tx); return tx; });
      memo.set(id, src);
    }
    return src;
  };
};

async function authorOfMember(sourceOf: SourceOf, t: BoundTx, height: number, pqHeight: number | null): Promise<string> {
  const in0 = t.tx.inputs[0], id = in0?.prevTxid.toLowerCase() ?? "";
  if (in0 === undefined) throw new SourceError("AUTHOR_UNBOUND", `${t.txid} has no input`);
  // A coinbase input spends no coin: there is no source to read and no author.
  if (isCoinbaseInput(in0)) throw new SourceError("AUTHOR_UNBOUND", `${t.txid}: its first input is a coinbase input`);
  const author = recordAuthor(t.tx, await sourceOf(id, (t.json as { spent_tx?: unknown }).spent_tx), { height, pqHeight });
  if (author === null) throw new SourceError("AUTHOR_UNBOUND", `${t.txid}: no owner of output ${in0.vout} of ${id} is its author at ${height}`);
  return author;
}

/** The fee of a picked transaction from H (CONVENTION section 42) by cairnx-core feeFromSources over the source
 *  transaction of every input, each read once per bound block (sourcesOf); undefined below H and while H is null. A source the
 *  node does not serve, or that does not hash to its id, throws as for the author; what feeFromSources refuses (a
 *  coinbase input, an outpoint two inputs spend, a coin its source does not hold, outputs over the inputs) is no block
 *  of the chain. */
async function feeOfMember(sourceOf: SourceOf, t: BoundTx, height: number, pqHeight: number | null): Promise<string | undefined> {
  if (pqHeight === null || height < pqHeight) return undefined;
  const in0 = t.tx.inputs[0]?.prevTxid.toLowerCase(), sources: Tx[] = [];
  for (const id of new Set(t.tx.inputs.filter((i) => !isCoinbaseInput(i)).map((i) => i.prevTxid.toLowerCase())))
    sources.push(await sourceOf(id, id === in0 ? (t.json as { spent_tx?: unknown }).spent_tx : undefined));
  return ruled(() => feeFromSources(t.tx, sources));
}

// H is the caller's setting, so a value that is not a height is the caller's error, never the server's AUTHOR_UNBOUND.
function checkPqHeight(pqHeight: number | null): void {
  if (!isPqHeight(pqHeight)) throw new ReplicaConfigError(`pqHeight: ${String(pqHeight)} is not a height above 0 or null`);
}

/** A served block bound, with the authors of `pick` bound by the rule at its height, H being `pqHeight` (csd-codec
 *  PQ_HEIGHT when omitted, null while no height is named). The caller has checked its header against its root;
 *  bindBlockTxs reads the header's height, merkle root and, from H, its version, and from H requires the coinbase's
 *  signature root. A source `kept` holds is not read, and each one read is given to it. Throws ReplicaConfigError for
 *  a pqHeight that is not a height above 0 or null, before anything is read, and SourceError for what was served. */
export async function bindServed(s: Session, b: Served, pick: Pick, pqHeight: number | null = PQ_HEIGHT, kept?: KeptSources): Promise<BoundBlock> {
  checkPqHeight(pqHeight);
  const { height, hash, header } = b, sourceOf = sourcesOf(s.client, kept);
  const bound = bindBlockTxs(b.txs, { height, hash, header, chainwork: 0n, trusted: true }, pqHeight);
  if (!bound.ok) throw new SourceError(bound.kind === "malformed" ? "SOURCE_MALFORMED" : "BODY_MISMATCH", bound.reason);
  const picked = pick(bound.txs), authors = new Map<string, string>(), fees = new Map<string, string>();
  for (let i = 0; i < picked.length; i += PREFETCH) {
    const part = picked.slice(i, i + PREFETCH);
    const got = await Promise.all(part.map(async (t) => [await authorOfMember(sourceOf, t, height, pqHeight), await feeOfMember(sourceOf, t, height, pqHeight)] as const));
    part.forEach((t, j) => {
      const [author, fee] = got[j]!;
      authors.set(t.txid, author);
      if (fee !== undefined) fees.set(t.txid, fee);
    });
  }
  return { height, hash, header, txs: bound.txs, authors, fees };
}

/** The node's block at `height`, bound, the node being the header root, with H as bindServed takes it; throws
 *  ReplicaConfigError for a pqHeight that is not a height above 0 or null, before the node is asked, and SourceError
 *  for what it served. */
export async function readBound(s: Session, height: number, pick: Pick, prev: string | null, pqHeight: number | null = PQ_HEIGHT): Promise<BoundBlock> {
  checkPqHeight(pqHeight);
  return bindServed(s, headerOf(await s.client.blockByHeight(height), height, prev), pick, pqHeight);
}

// A bound body that the rule of CONVENTION section 33 refuses (a payload at position 0, a field out of its type) is
// no block of the chain.
function ruled<T>(f: () => T): T {
  try { return f(); } catch (e) { throw new SourceError("SOURCE_MALFORMED", messageOf(e)); }
}
/** The event members of a block by cairnx-core's blockMembers, whose authors a read binds. */
export const memberPick = (height: number, sofar: EventsSoFar, rule: EventRule): Pick => (txs) =>
  ruled(() => blockMembers(height, txs, sofar, rule).map((m) => m.item));
/** The events of a bound block by cairnx-core's blockEvents, with the authors and the fees its read bound. */
export const eventsOf = (b: BoundBlock, sofar: EventsSoFar, rule: EventRule): ChainEvent[] => ruled(() => {
  const members = blockMembers(b.height, b.txs, sofar, rule);
  return blockEvents(b.height, b.txs, sofar, members.map((m) => b.authors.get(m.item.txid) ?? ""), rule, members.map((m) => b.fees.get(m.item.txid)));
});

/** A server's /tip: a height and a hash. */
export async function readHead(s: Session, who: string): Promise<{ height: number; hash: string }> {
  const t = await s.client.tip(), hash = typeof t?.tip === "string" ? t.tip : "";
  if (!Number.isSafeInteger(t?.height) || t.height < 0 || !HASH_RE.test(hash)) throw new SourceError("SOURCE_MALFORMED", `${who}'s /tip is not a height and a hash`);
  return { height: t.height, hash };
}
