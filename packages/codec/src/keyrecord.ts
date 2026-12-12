// A key record exactly, as the node reads one (src/state/keys.rs key_record_commitment): the one test of it, which
// csd-light's fold of key records and csd-slh's verifyTx both take. A key record is a payload of a key record's shape
// in a transaction whose locktime is K, the height key records count from.
import { hbFixed, hx } from "./bytes.js";
import { isHeight, isKeyRecordsFrom, KEY_RECORD_DOMAIN, KEY_RECORD_EXPIRY_MAX, KEY_RECORD_URI } from "./params.js";
import type { App, Tx } from "./tx.js";

const expiryFits = (e: unknown): boolean =>
  typeof e === "bigint" ? e >= 0n && e <= BigInt(KEY_RECORD_EXPIRY_MAX) : isHeight(e) && e <= KEY_RECORD_EXPIRY_MAX;

/** The commitment `tx` names when it is exactly a key record where key records count from `keyRecordsFrom` (K): its
 *  locktime is K and its payload has a key record's shape (keyRecordShapeCommitment); lowercase with 0x, else null.
 *  K null (no height named): null for every transaction. Throws a RangeError on a K that isKeyRecordsFrom refuses,
 *  and an Error on a payload_hash that is not 32 bytes of hex, which the codec cannot encode. */
export function keyRecordCommitment(tx: Tx, keyRecordsFrom: number | null): string | null {
  if (!isKeyRecordsFrom(keyRecordsFrom))
    throw new RangeError(`keyRecordCommitment: K ${String(keyRecordsFrom)} must be null or a height from 1 to 2^32 - 1`);
  if (keyRecordsFrom === null || tx.locktime !== keyRecordsFrom) return null;
  return keyRecordShapeCommitment(tx.app);
}

/** The commitment `app` names when it has a key record's shape: a Propose in KEY_RECORD_DOMAIN whose uri is exactly
 *  KEY_RECORD_URI and whose expiry is an integer from 0 to KEY_RECORD_EXPIRY_MAX; lowercase with 0x, else null. The
 *  shape alone binds nobody: whether a transaction carrying it is a key record is keyRecordCommitment's answer. Throws
 *  on a payload_hash that is not 32 bytes of hex. */
export function keyRecordShapeCommitment(app: App): string | null {
  if (app.type !== "Propose" || app.domain !== KEY_RECORD_DOMAIN || app.uri !== KEY_RECORD_URI || !expiryFits(app.expiresEpoch)) return null;
  return hx(hbFixed(app.payloadHash, 32));
}
