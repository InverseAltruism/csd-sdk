// The Scanner's one event-construction boundary: an indexer row and its transaction (scan-tx.ts TxInfo, with its fee
// from H) as the event resolve() replays, for the full pull and the feed rows alike. `verify` is ScanOptions.verifyInclusion: off, the row's
// fields; on, the node body's, which every row field must equal (scanner.ts header, rules (2) and (3)).
import { DOMAIN, paidToFromOutputs, type AttestEvent, type ProposeEvent } from "@inversealtruism/cairnx-core";
import { attestFields, proposalFields, reqOrd, type RawAttest, type RawProposal } from "./scan-rows.js";
import type { TxInfo } from "./scan-tx.js";

// A raw u64 expiry as the indexer's expires_epoch column holds it: past 2^53 - 1 it is the 2^53 sentinel (see
// reqEpoch), which the resolver rejects per record exactly as it rejects the real value.
const epochOfBody = (v: number | bigint): number => (BigInt(v) > BigInt(Number.MAX_SAFE_INTEGER) ? 2 ** 53 : Number(v));

/** The body's record fields, after checking that the row reported each of them (verifyInclusion on). */
function sameAsRow<T extends Record<string, unknown>>(what: string, id: string, row: T, body: T): T {
  for (const k of Object.keys(body))
    if (row[k] !== body[k])
      throw new Error(`F4: ${what} ${k} for ${id} differs from the node's transaction body (row ${JSON.stringify(row[k])}, body ${JSON.stringify(body[k])}) (indexer misreporting)`);
  return body;
}

/** The height that orders an event in resolve(). With verifyInclusion on it is the merkle-proven height
 *  from verifyTx, and the indexer row must report the same one: a row height that disagrees could move the
 *  event within the replay, so the scan fails as it does for a forged record. Off, it is the row height. */
function eventHeight(rowHeight: unknown, info: TxInfo, what: string, txid: string, verify: boolean): number {
  const h = reqOrd(rowHeight, what);
  if (!verify) return h;
  if (h !== info.height)
    throw new Error(`F4: ${what} ${h} for ${txid} != merkle-proven height ${info.height} (indexer misreporting)`);
  return info.height;
}

/** A proposal's record fields. Off, the indexer row's. On, the node body's, and every row field must equal them
 *  (the uri only when the body's holds no U+0000): the body must be a cairnx:v1 Propose, and a row that disagrees
 *  fails the scan as a misreported height does. */
function boundPropose(row: RawProposal, info: TxInfo, pid: string, verify: boolean): Pick<ProposeEvent, "proposer" | "uri" | "payloadHash" | "expiresEpoch"> {
  const fromRow = proposalFields(row);
  if (!verify) return fromRow;
  const { app, signer } = info.body!;
  if (app.type !== "Propose") throw new Error(`F4: proposal ${pid} is not a Propose in the node's transaction body (${app.type}) (indexer misreporting)`);
  if (app.domain !== DOMAIN) throw new Error(`F4: proposal ${pid} has domain ${JSON.stringify(app.domain)} in the node's transaction body, not ${DOMAIN} (indexer misreporting)`);
  const body = { proposer: signer, uri: app.uri, payloadHash: String(app.payloadHash).toLowerCase(), expiresEpoch: epochOfBody(app.expiresEpoch) };
  // A uri holding U+0000 is no JSON, so resolve() logs the event invalid as it does any uri that is no record. An
  // indexer store that holds no U+0000 serves another uri for it, so that one field is not compared
  // (test/scan/scan-nul-body.test.ts).
  return sameAsRow("proposal", pid, body.uri.includes("\u0000") ? { ...fromRow, uri: body.uri } : fromRow, body);
}

/** An attestation's record fields, as boundPropose: the body must be an Attest of the proposal whose list served it. */
function boundAttest(row: RawAttest, info: TxInfo, pid: string, txid: string, verify: boolean): Pick<AttestEvent, "attester" | "score" | "confidence"> {
  const fromRow = attestFields(row);
  if (!verify) return fromRow;
  const { app, signer } = info.body!;
  if (app.type !== "Attest") throw new Error(`F4: attestation ${txid} is not an Attest in the node's transaction body (${app.type}) (indexer misreporting)`);
  if (String(app.proposalId).toLowerCase() !== pid)
    throw new Error(`F4: attestation ${txid} attests ${String(app.proposalId).toLowerCase()} in the node's transaction body, listed under ${pid} (indexer misreporting)`);
  return sameAsRow("attestation", txid, fromRow, { attester: signer, score: app.score, confidence: app.confidence });
}

/** The event's fee field: the fee bound to its transaction from H (scan-tx.ts), none below H or without rawTxAt. */
const feeOf = (info: TxInfo): { fee?: string } => (info.fee === undefined ? {} : { fee: info.fee });

/** A proposal row and its transaction (tx()) as the event resolve() replays: one home for the full pull and the feed
 *  rows. */
export function proposeEvent(p: RawProposal, info: TxInfo, verify: boolean): ProposeEvent {
  const pid = p.txid.toLowerCase();
  const { proposer, uri, payloadHash, expiresEpoch } = boundPropose(p, info, pid, verify);
  return {
    kind: "propose", id: pid, proposer, uri, payloadHash, expiresEpoch, height: eventHeight(p.height, info, "proposal height", pid, verify), pos: info.pos,
    paidTo: paidToFromOutputs(info.outputs), // protocol-fee outputs in the SAME tx (deploy/name-reg); single-sourced from cairnx-core
    ...feeOf(info),
  };
}

/** An attestation row of proposal `pid` and its transaction as the event resolve() replays (both pulls). */
export function attestEvent(a: RawAttest, pid: string, at: TxInfo, verify: boolean): AttestEvent {
  const { attester, score, confidence } = boundAttest(a, at, pid, String(a.txid).toLowerCase(), verify);
  return {
    kind: "attest", txid: a.txid.toLowerCase(), proposalId: pid, attester, score, confidence,
    height: eventHeight(a.height, at, "attest height", String(a.txid).toLowerCase(), verify), pos: at.pos, paidTo: paidToFromOutputs(at.outputs),
    ...feeOf(at),
  };
}
