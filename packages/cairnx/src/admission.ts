// The admission check a client runs on a merkle-proven offer Propose before treating it as an offer: the proven
// tx's settlement domain, the activation height below which resolve() skips every event (beforeActivation), the
// convention's minimum fee (CONVENTION §42, feeVerdict), then the offer rules resolve() applies at creation without
// chain state (offerEnvelopeRefusal). All are the resolver's own functions. The give's backing (a token balance, a
// name) is chain state and is not checked here.
import { ACTIVATION_HEIGHT, CONVENTION_MIN_FEE_PROPOSE, DOMAIN, beforeActivation, type OfferRecord } from "./types.js";
import { feeVerdict, pqHeightOf, type ResolveOptions } from "./resolve.js";
import { offerEnvelopeRefusal } from "./resolve/market.js";

/** Fields of the merkle-proven Propose: its app domain and expires_epoch, its inclusion height, its author
 *  (csd-crypto authorOf) and its fee, the values of the coins its inputs spend, each proven from its source
 *  transaction, less its outputs (feeFromSources). A client that cannot prove every input's value gives no fee: from H such an
 *  offer is refused, as resolve() decides nothing on its record. */
export interface ProvenOfferTx { domain: string; height: number; expiresEpoch: number | bigint; seller: string; fee?: string }

/** Why the proven offer Propose is not an offer the resolver admits (the resolver's own note for the record
 *  rules; the resolver writes no note below activation), or null when it passes. `opts.pqHeight` is H as resolve()
 *  takes it (csd-codec PQ_HEIGHT when omitted): from H an offer without a fee is refused; at every height one whose fee
 *  is under the minimum, or is no decimal u64, is refused. */
export function provenOfferRefusal(rec: OfferRecord, tx: ProvenOfferTx, opts: ResolveOptions = {}): string | null {
  if (tx.domain !== DOMAIN) return `not a ${DOMAIN} Propose (domain ${JSON.stringify(String(tx.domain))})`;
  if (beforeActivation(tx.height)) return `anchored before CairnX activation (block ${ACTIVATION_HEIGHT})`;
  const fee = feeVerdict(tx.fee, "propose", tx.height, pqHeightOf(opts));
  if (fee === "below") return `its transaction paid under the convention's minimum fee (${CONVENTION_MIN_FEE_PROPOSE} base units)`;
  if (fee === "absent") return "its fee is not proven, and from H an offer is admitted only on its proven fee";
  if (fee === "malformed") return "its fee is not a decimal u64";
  // a bigint at or above 2^53 converts to an unsafe number, which the rule refuses as the resolver does
  const ee = typeof tx.expiresEpoch === "bigint" ? Number(tx.expiresEpoch) : tx.expiresEpoch;
  return offerEnvelopeRefusal(rec, String(tx.seller).toLowerCase(), tx.height, ee)?.note ?? null;
}
