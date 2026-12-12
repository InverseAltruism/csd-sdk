// The reader's fold of key records (the node's post-quantum rule): which key commitment each address is bound to after
// a run of mined transactions. It mirrors the node's apply_key_record (compute-substrate src/state/keys.rs); it is the
// reader's account of the chain, not the node's: the node decides spending from its own state.
import { isHeight, isKeyRecordsFrom, keyRecordCommitment, keyRecordShapeCommitment, txid, type Tx } from "@inversealtruism/csd-codec";
import { ADDR, HASH } from "./bind.js";

export { keyRecordCommitment, keyRecordShapeCommitment };

/** Where a transaction sits: its block's height and its position in the block (the coinbase is 0). */
export interface KeyRecordPosition { readonly height: number; readonly pos: number }

/** An address's binding: the commitment of its key record, and the record that set it. */
export interface KeyBinding { readonly commitment: string; readonly txid: string; readonly height: number; readonly pos: number }

/** One mined transaction at its position. `author` is the owner of the coin its first input spends (csd-crypto
 *  recordAuthor), which the caller has bound. `txid`, when given, is the transaction's id as the caller has bound it,
 *  and the fold uses it in place of computing one from `tx`: a reader that holds a record's payload and not its bytes
 *  must give it, since two records with the same payload are two transactions, and must give the transaction's
 *  locktime as mined in `tx.locktime`, which the fold cannot check for a payload alone. Every mined transaction has an input
 *  (a coinbase's names no coin), so a key record whose `tx` has none is such a payload, and it is refused without a
 *  txid. */
export interface KeyRecordEntry { readonly tx: Tx; readonly author: string; readonly height: number; readonly pos: number; readonly txid?: string }

/** The bindings, by address; `seen`, the txid of every transaction folded whose payload has a key record's shape
 *  (csd-codec keyRecordShapeCommitment), whatever its locktime, at any height and whether it bound or not; and the
 *  position of the last transaction folded (null before the first). A caller that keeps a state keeps `seen` with it. */
export interface KeyRecordState {
  readonly keys: ReadonlyMap<string, KeyBinding>;
  readonly seen: ReadonlySet<string>;
  readonly last: KeyRecordPosition | null;
}

/** K, the height key records count from, and H, the fork height, each null while unnamed. K null: no record counts.
 *  K named and H null: from K the first record of an address binds it for good, as the node gathers them. A named K
 *  is above 0 and fits the 32-bit locktime (csd-codec isKeyRecordsFrom): the node requires it above 0 once H is named
 *  and its /rules gives null while K is unnamed, so a 0 here is a null coerced to a number. */
export interface KeyRecordRules { readonly keyRecordsFrom: number | null; readonly pqHeight: number | null }

/** A state with no binding, before any transaction. */
export const emptyKeyRecordState = (): KeyRecordState => ({ keys: new Map(), seen: new Set(), last: null });

/** Throws unless `rules` are a pair a node build can have: each a height or null, a named K from 1 to 2^32 - 1, a
 *  named H with a named K, and K at most H. */
function checkRules(rules: KeyRecordRules): void {
  const { keyRecordsFrom: k, pqHeight: h } = rules;
  if (!(k === null || isHeight(k)) || !(h === null || isHeight(h))) throw new Error("key record rules: K and H must each be a height or null");
  if (k === 0) throw new Error("key record rules: a named K is above 0 (0 is an unnamed K read as a number)");
  if (!isKeyRecordsFrom(k)) throw new Error(`key record rules: K ${k} does not fit a key record's 32-bit locktime`);
  if (h !== null && k === null) throw new Error("key record rules: a named H needs a K above 0");
  if (h !== null && k !== null && k > h) throw new Error(`key record rules: K ${k} is above H ${h}`);
}

const isPosition = (p: unknown): p is KeyRecordPosition =>
  typeof p === "object" && p !== null && isHeight((p as KeyRecordPosition).height) && isHeight((p as KeyRecordPosition).pos);
const after = (a: KeyRecordPosition, b: KeyRecordPosition | null): boolean => b === null || a.height > b.height || (a.height === b.height && a.pos > b.pos);

/** Throws unless `state` can be carried on: a last position that is one, keys that are addresses as the node writes
 *  them, a seen set of txids, and each binding's record in that set. A state without the set (saved before it existed,
 *  or made by hand at a later position) cannot tell a record's first appearance from a later one. */
function checkState(state: KeyRecordState): void {
  if (!(state.last === null || isPosition(state.last))) throw new Error("key records: the state's last position is not a height and a position");
  if (!(state.seen instanceof Set)) throw new Error("key records: the state carries no seen set; a fold starts from emptyKeyRecordState() at the first block");
  for (const t of state.seen) if (typeof t !== "string" || !HASH.test(t)) throw new Error(`key records: seen ${String(t)} is not a lowercase 0x txid`);
  for (const [a, b] of state.keys) {
    if (typeof a !== "string" || !ADDR.test(a)) throw new Error(`key records: state key ${String(a)} is not a lowercase 0x address`);
    if (!state.seen.has(b?.txid)) throw new Error(`key records: the binding of ${a} names a record the state has not seen; it was not folded from the first block`);
  }
}

/**
 * `state` with the key records of `entries` applied, in their order; `state` itself is not changed. A key record is a
 * transaction whose locktime is K and whose payload has a key record's shape (csd-codec keyRecordCommitment); one with
 * another locktime binds nobody at any height. A key record counts at its first appearance only: a txid the state has
 * seen, at any height, binds nothing again. From K a key record binds its author: before H (or for good while H is null) only an author with no binding yet, so the first record wins and
 * a later one changes nothing; from H any author, so the record replaces. Below K, and while K is null, no record
 * binds, and each is still seen. A record takes effect for the transactions after it, the next one in its block
 * included.
 *
 * The answer is the node's only when the fold starts from emptyKeyRecordState() and is fed every key record of the
 * authors it folds from the first block on, those below K included: a fold started at K or from a page in the middle
 * of the chain cannot tell a first appearance from a later one, and nothing in the entries shows that it started late.
 * A reorganisation is the caller's: when a block is undone, go on from the state saved before that block, `seen`
 * included; a state carried past an undone block keeps that block's records as seen, and the records bind nothing
 * when the winning branch mines them.
 *
 * `onBind`, when given, is called with each entry that sets its author's binding and the binding it set, in order, so
 * a reader that shows which records bound folds a run in one call; the binding it is given is frozen, and when the fold
 * throws, the calls made before the throw describe no state. Each call copies the state, whose `seen` grows with every
 * key record: a run folded one entry per call costs the square of its length, so fold a run in one call.
 *
 * Throws on rules a node build cannot have, on a state `checkState` refuses, on an entry whose position does not come
 * strictly after the one before it (the state's last position for the first), on an author that is not an address as
 * the node writes it, on a given txid that is not one as the node writes it, and on a key record with no inputs and
 * no txid.
 */
export function applyKeyRecords(state: KeyRecordState, entries: Iterable<KeyRecordEntry>, rules: KeyRecordRules,
  onBind?: (entry: KeyRecordEntry, binding: KeyBinding) => void): KeyRecordState {
  checkRules(rules);
  checkState(state);
  const keys = new Map(state.keys), seen = new Set(state.seen), { keyRecordsFrom: k, pqHeight: h } = rules;
  let last = state.last;
  for (const e of entries) {
    if (!isPosition(e) || !after(e, last)) throw new Error(`key records: entry at ${String(e?.height)}:${String(e?.pos)} does not come after ${last === null ? "the start" : `${last.height}:${last.pos}`}`);
    if (typeof e.author !== "string" || !ADDR.test(e.author)) throw new Error(`key records: author ${String(e.author)} is not a lowercase 0x address`);
    if (e.txid !== undefined && (typeof e.txid !== "string" || !HASH.test(e.txid))) throw new Error(`key records: txid ${String(e.txid)} is not a lowercase 0x txid`);
    last = { height: e.height, pos: e.pos };
    // `seen` takes every payload of the shape, whatever its locktime: a superset of the key records under any K. A state
    // is carried on under the rules it was folded under; one folded while K or H was null carries on under a named
    // height only if its last position is below that height, else fold again from emptyKeyRecordState().
    if (keyRecordShapeCommitment(e.tx.app) === null) continue;
    if (e.txid === undefined && !(e.tx.inputs.length > 0)) throw new Error(`key records: the record at ${e.height}:${e.pos} has no inputs (a payload alone) and no txid`);
    const id = e.txid ?? txid(e.tx);
    if (seen.has(id)) continue;
    seen.add(id);
    if (k === null || e.height < k) continue;
    const commitment = keyRecordCommitment(e.tx, k);
    if (commitment === null) continue;
    const replaces = h !== null && e.height >= h;
    if (!replaces && keys.has(e.author)) continue;
    const binding: KeyBinding = Object.freeze({ commitment, txid: id, height: e.height, pos: e.pos });
    keys.set(e.author, binding);
    onBind?.(e, binding);
  }
  return { keys, seen, last };
}
