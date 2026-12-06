// The reader's fold of key records (the node's post-quantum rule): which key commitment each address is bound to after
// a run of mined transactions. It mirrors the node's apply_key_record (compute-substrate src/state/keys.rs); it is the
// reader's account of the chain, not the node's: the node decides spending from its own state.
import { hbFixed, hx, KEY_RECORD_DOMAIN, KEY_RECORD_EXPIRY_MAX, KEY_RECORD_URI, txid, type Tx } from "@inversealtruism/csd-codec";

/** An address's binding: the commitment of its key record, and the record that set it. */
export interface KeyBinding { readonly commitment: string; readonly txid: string; readonly height: number }

/** One mined transaction, in block and transaction order. `author` is the owner of the coin its first input spends
 *  (csd-crypto recordAuthor), which the caller has bound. */
export interface KeyRecordEntry { readonly tx: Tx; readonly author: string; readonly height: number }

/** K, the height key records count from, and H, the fork height. null while unnamed: then no record counts. */
export interface KeyRecordRules { readonly keyRecordsFrom: number | null; readonly pqHeight: number | null }

const isHeight = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
const ADDR = /^0x[0-9a-f]{40}$/;

const expiryFits = (e: unknown): boolean =>
  typeof e === "bigint" ? e >= 0n && e <= BigInt(KEY_RECORD_EXPIRY_MAX)
    : typeof e === "number" && Number.isSafeInteger(e) && e >= 0 && e <= KEY_RECORD_EXPIRY_MAX;

/** The commitment `tx` names when its payload is exactly a key record (a Propose in KEY_RECORD_DOMAIN whose uri is
 *  exactly KEY_RECORD_URI and whose expiry fits 32 bits), lowercase with 0x; else null. Throws on a payload_hash
 *  that is not 32 bytes, which the codec cannot encode. */
export function keyRecordCommitment(tx: Tx): string | null {
  const app = tx.app;
  if (app.type !== "Propose" || app.domain !== KEY_RECORD_DOMAIN || app.uri !== KEY_RECORD_URI || !expiryFits(app.expiresEpoch)) return null;
  return hx(hbFixed(app.payloadHash, 32));
}

/** Throws unless `rules` are a pair a node build can have: each a height or null, K at most H, and K above 0 once H
 *  is named. */
function checkRules(rules: KeyRecordRules): void {
  const { keyRecordsFrom: k, pqHeight: h } = rules;
  if (!(k === null || isHeight(k)) || !(h === null || isHeight(h))) throw new Error("key record rules: K and H must each be a height or null");
  if (h !== null && (k === null || k === 0)) throw new Error("key record rules: a named H needs a K above 0");
  if (h !== null && k !== null && k > h) throw new Error(`key record rules: K ${k} is above H ${h}`);
}

/**
 * `state` with the key records of `entries` applied, in their order; `state` itself is not changed. From K a record
 * binds its author: before H only an author with no binding yet (the first record wins and a later one changes
 * nothing), from H any author (the record replaces). Below K, and while K or H is null, no record counts. A record
 * takes effect for the transactions after it, the next one in its block included. Throws on rules a node build cannot
 * have, on an entry whose height is not a height or is below the entry before it, and on an author that is not a
 * lowercase 0x address.
 */
export function applyKeyRecords(state: ReadonlyMap<string, KeyBinding>, entries: Iterable<KeyRecordEntry>, rules: KeyRecordRules): Map<string, KeyBinding> {
  checkRules(rules);
  const out = new Map(state), { keyRecordsFrom: k, pqHeight: h } = rules;
  let last = -1;
  for (const e of entries) {
    if (!isHeight(e.height) || e.height < last) throw new Error(`key records: entry height ${String(e.height)} is not a height in block order`);
    if (typeof e.author !== "string" || !ADDR.test(e.author)) throw new Error(`key records: author ${String(e.author)} is not a lowercase 0x address`);
    last = e.height;
    const commitment = keyRecordCommitment(e.tx);
    if (commitment === null || k === null || h === null || e.height < k) continue;
    if (e.height < h && out.has(e.author)) continue;
    out.set(e.author, { commitment, txid: txid(e.tx), height: e.height });
  }
  return out;
}
