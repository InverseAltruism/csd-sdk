// The reader's fold of key records (the node's post-quantum rule): which key commitment each address is bound to after
// a run of mined transactions. It mirrors the node's apply_key_record (compute-substrate src/state/keys.rs); it is the
// reader's account of the chain, not the node's: the node decides spending from its own state.
import { hbFixed, hx, isHeight, KEY_RECORD_DOMAIN, KEY_RECORD_EXPIRY_MAX, KEY_RECORD_URI, txid, type Tx } from "@inversealtruism/csd-codec";
import { ADDR } from "./bind.js";

/** Where a transaction sits: its block's height and its position in the block (the coinbase is 0). */
export interface KeyRecordPosition { readonly height: number; readonly pos: number }

/** An address's binding: the commitment of its key record, and the record that set it. */
export interface KeyBinding { readonly commitment: string; readonly txid: string; readonly height: number; readonly pos: number }

/** One mined transaction at its position. `author` is the owner of the coin its first input spends (csd-crypto
 *  recordAuthor), which the caller has bound. */
export interface KeyRecordEntry { readonly tx: Tx; readonly author: string; readonly height: number; readonly pos: number }

/** The bindings, by address, and the position of the last transaction folded into them (null before the first). */
export interface KeyRecordState { readonly keys: ReadonlyMap<string, KeyBinding>; readonly last: KeyRecordPosition | null }

/** K, the height key records count from, and H, the fork height, each null while unnamed. K null: no record counts.
 *  K named and H null: from K the first record of an address binds it for good, as the node gathers them. A named K
 *  is above 0: the node requires it once H is named and its /rules gives null while K is unnamed, so a 0 here is a null
 *  coerced to a number, which would bind every record since the first block. */
export interface KeyRecordRules { readonly keyRecordsFrom: number | null; readonly pqHeight: number | null }

/** A state with no binding, before any transaction. */
export const emptyKeyRecordState = (): KeyRecordState => ({ keys: new Map(), last: null });

const expiryFits = (e: unknown): boolean =>
  typeof e === "bigint" ? e >= 0n && e <= BigInt(KEY_RECORD_EXPIRY_MAX) : isHeight(e) && e <= KEY_RECORD_EXPIRY_MAX;

/** The commitment `tx` names when its payload is exactly a key record (a Propose in KEY_RECORD_DOMAIN whose uri is
 *  exactly KEY_RECORD_URI and whose expiry is an integer from 0 to KEY_RECORD_EXPIRY_MAX), lowercase with 0x; else
 *  null. Throws on a payload_hash that is not 32 bytes of hex, which the codec cannot encode. */
export function keyRecordCommitment(tx: Tx): string | null {
  const app = tx.app;
  if (app.type !== "Propose" || app.domain !== KEY_RECORD_DOMAIN || app.uri !== KEY_RECORD_URI || !expiryFits(app.expiresEpoch)) return null;
  return hx(hbFixed(app.payloadHash, 32));
}

/** Throws unless `rules` are a pair a node build can have: each a height or null, a named K above 0, a named H with a
 *  named K, and K at most H. */
function checkRules(rules: KeyRecordRules): void {
  const { keyRecordsFrom: k, pqHeight: h } = rules;
  if (!(k === null || isHeight(k)) || !(h === null || isHeight(h))) throw new Error("key record rules: K and H must each be a height or null");
  if (k === 0) throw new Error("key record rules: a named K is above 0 (0 is an unnamed K read as a number)");
  if (h !== null && k === null) throw new Error("key record rules: a named H needs a K above 0");
  if (h !== null && k !== null && k > h) throw new Error(`key record rules: K ${k} is above H ${h}`);
}

const isPosition = (p: unknown): p is KeyRecordPosition =>
  typeof p === "object" && p !== null && isHeight((p as KeyRecordPosition).height) && isHeight((p as KeyRecordPosition).pos);
const after = (a: KeyRecordPosition, b: KeyRecordPosition | null): boolean => b === null || a.height > b.height || (a.height === b.height && a.pos > b.pos);

/**
 * `state` with the key records of `entries` applied, in their order; `state` itself is not changed. From K a record
 * binds its author: before H (or for good while H is null) only an author with no binding yet, so the first record
 * wins and a later one changes nothing; from H any author, so the record replaces. Below K, and while K is null, no
 * record counts. A record takes effect for the transactions after it, the next one in its block included. Throws on
 * rules a node build cannot have, on a state whose last position is not one or whose keys are not addresses as the
 * node writes them, on an entry whose position does not come strictly after the one before it (the state's last
 * position for the first), and on an author that is not an address as the node writes it.
 */
export function applyKeyRecords(state: KeyRecordState, entries: Iterable<KeyRecordEntry>, rules: KeyRecordRules): KeyRecordState {
  checkRules(rules);
  if (!(state.last === null || isPosition(state.last))) throw new Error("key records: the state's last position is not a height and a position");
  for (const a of state.keys.keys()) if (typeof a !== "string" || !ADDR.test(a)) throw new Error(`key records: state key ${String(a)} is not a lowercase 0x address`);
  const keys = new Map(state.keys), { keyRecordsFrom: k, pqHeight: h } = rules;
  let last = state.last;
  for (const e of entries) {
    if (!isPosition(e) || !after(e, last)) throw new Error(`key records: entry at ${String(e?.height)}:${String(e?.pos)} does not come after ${last === null ? "the start" : `${last.height}:${last.pos}`}`);
    if (typeof e.author !== "string" || !ADDR.test(e.author)) throw new Error(`key records: author ${String(e.author)} is not a lowercase 0x address`);
    last = { height: e.height, pos: e.pos };
    const commitment = keyRecordCommitment(e.tx);
    if (commitment === null || k === null || e.height < k) continue;
    const replaces = h !== null && e.height >= h;
    if (!replaces && keys.has(e.author)) continue;
    keys.set(e.author, { commitment, txid: txid(e.tx), height: e.height, pos: e.pos });
  }
  return { keys, last };
}
