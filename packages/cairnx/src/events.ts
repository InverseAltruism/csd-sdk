// CONVENTION §33: the rule that turns the chain's blocks into the events resolve() replays. The author of an event is
// an input the caller binds (csd-crypto authorOf over the coin the first input spends), and so is its fee (§42, the
// values of the coins every input spends, which feeFromSources binds to their source transactions and feeOfTx sums):
// this module holds no signature code and reads no chain. Whether a sparse list holds every transaction with an app payload is the caller's to know.
import { isCoinbaseInput, isWellFormedUtf16, txid as codecTxid, type App, type Tx, type TxInput, type TxOutput } from "@inversealtruism/csd-codec";
import { paidToFromOutputs } from "./paidto.js";
import { ACTIVATION_HEIGHT, DOMAIN, isFee, type ChainEvent } from "./types.js";

/** The domain and the activation height the rule selects for. */
export interface EventRule { readonly domain: string; readonly activationHeight: number }
/** CairnX: `cairnx:v1` from height 29,860. */
export const CAIRNX_EVENT_RULE: EventRule = Object.freeze({ domain: DOMAIN, activationHeight: ACTIVATION_HEIGHT });

/** One mined transaction: its position in the block (the coinbase is 0), its txid, and its body decoded with u64
 *  values exact (a bigint, or a number up to 2^53). csd-light's BoundTx is one. */
export interface EventRuleTx {
  readonly pos: number;
  readonly txid: string;
  readonly tx: { readonly app: App; readonly outputs: readonly TxOutput[] };
}

/** The caller's record of the events below the block it reads, rolled back with them on a reorganisation: every event
 *  id (a Propose's id, an Attest's txid, `0x` and lowercase hex) and the Propose ids among them. */
export interface EventsSoFar {
  readonly eventIds: { has(id: string): boolean };
  readonly proposeIds: { has(id: string): boolean };
}

/** A transaction of a block that is an event, so its author must be bound. */
export interface EventMember<T extends EventRuleTx> { readonly kind: "propose" | "attest"; readonly item: T }

type ProposeApp = Extract<App, { type: "Propose" }>;
type AttestApp = Extract<App, { type: "Attest" }>;

const fail = (what: string): never => { throw new Error(`events rule: ${what}`); };
/** A position or height the rule takes: a safe integer >= 0. A held replay context and a reader of served positions
 *  (the replica's Scanner) check an event's position with it. */
export const isIndex = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

function hexOf(v: unknown, bytes: number, what: string): string {
  const h = typeof v === "string" && v.startsWith("0x") ? v.slice(2) : v;
  if (typeof h !== "string" || h.length !== bytes * 2 || !/^[0-9a-fA-F]*$/.test(h)) return fail(`${what} is not ${bytes}-byte hex`);
  return "0x" + h.toLowerCase();
}

// A number is accepted up to 2^53 only: 2^53 is the rule's own form of a clamped expiry, and above it a double no longer
// identifies one u64.
function u64Of(v: unknown, what: string): bigint | number {
  if (typeof v === "bigint" && v >= 0n && v < 1n << 64n) return v;
  if (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 2 ** 53) return v;
  if (typeof v === "number" && Number.isInteger(v) && v > 2 ** 53) return fail(`${what} above 2^53 must be passed as a bigint`);
  return fail(`${what} is not a u64`);
}

// A value feeOfTx sums: a u64, and as a number a safe integer only, since the double 2^53 also stands for 2^53 + 1.
function amountOf(v: unknown, what: string): bigint | number {
  if (typeof v === "number" && v > Number.MAX_SAFE_INTEGER) fail(`${what} above 2^53 - 1 must be passed as a bigint`);
  return u64Of(v, what);
}

/** A transaction's fee as an event carries it (§33.4, §42): the sum of the values of the coins its inputs spend less the
 *  sum of its outputs' values, as a decimal string. `spent[i]` is the value of the coin input i spends, as the reader
 *  proved it from that coin's source transaction (feeFromSources); a reader that cannot prove every one gives no fee.
 *  Throws when `spent` does not hold one value per input, on a value out of the u64 type or a number above 2^53 - 1, on
 *  inputs over 2^64 - 1 in sum, or on outputs that exceed the inputs: no mined transaction has such a fee. */
export function feeOfTx(tx: { readonly inputs: readonly unknown[]; readonly outputs: readonly TxOutput[] }, spent: readonly (bigint | number)[]): string {
  if (!Array.isArray(tx?.inputs) || !Array.isArray(tx.outputs)) fail("the transaction has no input and output lists");
  if (!Array.isArray(spent) || spent.length !== tx.inputs.length) fail(`${tx.inputs.length} inputs, not ${(spent as unknown[] | null)?.length} spent values`);
  let inSum = 0n, outSum = 0n;
  for (const v of spent) inSum += BigInt(amountOf(v, "spent value"));
  if (inSum >= 1n << 64n) fail("the inputs' values exceed 2^64 - 1");
  for (const o of tx.outputs) outSum += BigInt(amountOf(o?.value, "output value"));
  if (outSum > inSum) fail("the outputs exceed the inputs");
  return String(inSum - outSum);
}

/** The fee of `tx` (feeOfTx) from the transactions its inputs spend: each source counts under its recomputed txid
 *  (csd-codec txid), and the coin input i spends is output `vout` of the source whose txid is its prevTxid. `sources`
 *  may come in any order and hold more than the inputs name. Throws on a coinbase input, an outpoint two inputs spend,
 *  an input whose source is not given (none recomputes to its prevTxid), an output index its source does not hold, or
 *  what feeOfTx refuses: a reader that cannot bind every input gives no fee (§42). */
export function feeFromSources(tx: { readonly inputs: readonly TxInput[]; readonly outputs: readonly TxOutput[] }, sources: readonly Tx[]): string {
  if (!Array.isArray(tx?.inputs) || !Array.isArray(sources)) fail("the transaction has no input list, or its sources are not a list");
  const byId = new Map<string, Tx>();
  for (const s of sources) byId.set(codecTxid(s), s);
  const seen = new Set<string>();
  const spent = tx.inputs.map((input, i) => {
    if (isCoinbaseInput(input)) fail(`input ${i} is a coinbase input, which spends no coin`);
    const id = hexOf(input?.prevTxid, 32, `input ${i}'s prevTxid`), vout = u32Of(input.vout, `input ${i}'s vout`), at = `${id}:${vout}`;
    if (seen.has(at)) fail(`input ${i} spends ${at}, which an earlier input spends`);
    seen.add(at);
    const source = byId.get(id) ?? fail(`input ${i} spends ${id}, and no source given recomputes to it`);
    return (source.outputs[vout] ?? fail(`input ${i} spends output ${vout} of ${id}, which it does not hold`)).value;
  });
  return feeOfTx(tx, spent);
}

function u32Of(v: unknown, what: string): number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 0xffff_ffff ? v : fail(`${what} is not a u32`);
}

function checkRule(rule: EventRule): void {
  const d: unknown = rule?.domain;
  if (typeof d !== "string" || d === "" || !isWellFormedUtf16(d) || d.includes("\u0000") || d.includes("\u0001"))
    fail("the rule's domain must be non-empty, well-formed text without U+0000 or U+0001");
  if (!isIndex(rule.activationHeight)) fail("the rule's activation height must be a safe integer >= 0");
}
const kindOf = (app: unknown): "none" | "propose" | "attest" => {
  const t: unknown = (app as { type?: unknown } | null | undefined)?.type;
  return t === "None" ? "none" : t === "Propose" ? "propose" : t === "Attest" ? "attest" : fail(`unknown app type ${String(t)}`);
};
const domainOf = (app: ProposeApp): string => (typeof app.domain === "string" ? app.domain : fail("a Propose domain is not text"));

function paidToOf(outputs: readonly TxOutput[]): Record<string, string> {
  if (!Array.isArray(outputs)) fail("outputs is not a list");
  const counted: { addr: string; value: number }[] = [];
  for (const o of outputs) {
    const addr = hexOf(o?.scriptPubkey, 20, "script_pubkey"), value = u64Of(o?.value, "output value");
    if (value <= Number.MAX_SAFE_INTEGER) counted.push({ addr, value: Number(value) });
  }
  return paidToFromOutputs(counted);
}

/** The event of one transaction at `height`, or null when it carries no app payload, lies below the activation height
 *  or is a Propose in another domain. Attest membership needs the block and is not decided here: an Attest maps to an
 *  event whatever its proposal, and a per-transaction caller decides membership itself (resolve() ignores an Attest on
 *  a proposal it does not hold). `fee`, when given, is the event's fee as the reader bound it (feeOfTx); without it the
 *  event carries none. Throws on a field out of its consensus type, a payload at position 0, an event's author that is
 *  not an address, or a fee that is not a decimal u64. */
export function eventOfTx(t: EventRuleTx, height: number, author: string, rule: EventRule = CAIRNX_EVENT_RULE, fee?: string): ChainEvent | null {
  checkRule(rule);
  if (!isIndex(height)) fail("height is not a safe integer >= 0");
  if (!isIndex(t?.pos)) fail("pos is not a safe integer >= 0");
  const txid = hexOf(t.txid, 32, "txid");
  const app = t.tx?.app;
  const kind = kindOf(app);
  if (kind === "none" || height < rule.activationHeight) return null;
  if (t.pos === 0) fail("position 0 is the coinbase, which carries no app payload");
  if (kind === "propose" && domainOf(app as ProposeApp) !== rule.domain) return null;
  const paidTo = paidToOf(t.tx.outputs), who = hexOf(author, 20, "author");
  if (fee !== undefined && !isFee(fee)) fail("fee is not a decimal u64");
  const feeField = fee === undefined ? {} : { fee };
  if (kind === "propose") {
    const p = app as ProposeApp;
    const uri: unknown = p.uri;
    if (typeof uri !== "string" || !isWellFormedUtf16(uri)) return fail("uri is not well-formed text");
    const e = u64Of(p.expiresEpoch, "expiresEpoch");
    return {
      kind: "propose", id: txid, proposer: who, uri: uri.replaceAll("\u0000", "\u0001"), payloadHash: hexOf(p.payloadHash, 32, "payloadHash"),
      expiresEpoch: e <= Number.MAX_SAFE_INTEGER ? Number(e) : 2 ** 53, height, pos: t.pos, paidTo, ...feeField,
    };
  }
  const a = app as AttestApp;
  return {
    kind: "attest", txid, proposalId: hexOf(a.proposalId, 32, "proposalId"), attester: who,
    score: u32Of(a.score, "score"), confidence: u32Of(a.confidence, "confidence"), height, pos: t.pos, paidTo, ...feeField,
  };
}

/** The members of one block in position order: the transactions whose authors the caller binds. `txs` lists, in
 *  strictly increasing position order, every transaction of the block that carries an app payload (a complete block
 *  is one such list). Throws on a list that is no block of the chain: positions out of order, a txid repeated, a
 *  payload at position 0. Nothing of a block below the activation height is read. */
export function blockMembers<T extends EventRuleTx>(height: number, txs: readonly T[], sofar: EventsSoFar, rule: EventRule = CAIRNX_EVENT_RULE): EventMember<T>[] {
  checkRule(rule);
  if (!isIndex(height)) fail("height is not a safe integer >= 0");
  if (height < rule.activationHeight) return [];
  if (!Array.isArray(txs)) fail("txs is not a list");
  const ids = new Set<string>(), proposals = new Set<string>();
  const read: { item: T; kind: "propose" | "attest"; id: string; proposal?: string }[] = [];
  let last = -1;
  for (const item of txs) {
    if (!isIndex(item?.pos) || item.pos <= last) fail("positions are not safe integers >= 0 in strictly increasing order");
    last = item.pos;
    const id = hexOf(item.txid, 32, "txid");
    if (ids.has(id)) fail(`txid ${id} is repeated in the block`);
    ids.add(id);
    const kind = kindOf(item.tx?.app);
    if (kind === "none") continue;
    if (item.pos === 0) fail("position 0 is the coinbase, which carries no app payload");
    if (kind === "propose") {
      if (domainOf(item.tx.app as ProposeApp) !== rule.domain || sofar.eventIds.has(id)) continue;
      proposals.add(id);
      read.push({ item, kind, id });
    } else read.push({ item, kind, id, proposal: hexOf((item.tx.app as AttestApp).proposalId, 32, "proposalId") });
  }
  // An Attest may precede its Propose in the block: proposals apply first (C5), so membership waits for the whole list.
  return read
    .filter((r) => r.kind === "propose" || (!sofar.eventIds.has(r.id) && (sofar.proposeIds.has(r.proposal!) || proposals.has(r.proposal!))))
    .map((r) => ({ kind: r.kind, item: r.item }));
}

/** The block's events in apply order (Proposes by position, then Attests by position), `authors[i]` being the author
 *  of `blockMembers(...)[i]` and, when `fees` is given, `fees[i]` its fee (undefined: none). The members are selected
 *  again here, so an author or fee list that does not match them throws: a member whose author cannot be bound leaves
 *  the block without events, never without that event. */
export function blockEvents(height: number, txs: readonly EventRuleTx[], sofar: EventsSoFar, authors: readonly string[], rule: EventRule = CAIRNX_EVENT_RULE,
  fees?: readonly (string | undefined)[]): ChainEvent[] {
  const members = blockMembers(height, txs, sofar, rule);
  if (!Array.isArray(authors) || authors.length !== members.length) fail(`the block has ${members.length} members, not ${authors?.length} authors`);
  if (fees !== undefined && (!Array.isArray(fees) || fees.length !== members.length)) fail(`the block has ${members.length} members, not ${fees?.length} fees`);
  const events = members.map((m, i) => eventOfTx(m.item, height, authors[i]!, rule, fees?.[i]) ?? fail("a member mapped to no event"));
  return [...events.filter((e) => e.kind === "propose"), ...events.filter((e) => e.kind === "attest")];
}
