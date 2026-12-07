// A key record exactly, as the node reads one (src/state/keys.rs key_record_commitment): the one test of it, which
// csd-light's fold of key records and csd-slh's verifyTx both take.
import { hbFixed, hx } from "./bytes.js";
import { isHeight, KEY_RECORD_DOMAIN, KEY_RECORD_EXPIRY_MAX, KEY_RECORD_URI } from "./params.js";
import type { Tx } from "./tx.js";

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
