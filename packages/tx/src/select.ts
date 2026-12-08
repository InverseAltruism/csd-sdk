// Coin selection over reported values, and the verify-and-retry loop of the Verified builders.
import { strip0x, MAX_TX_INPUTS, PQ_HEIGHT, COINBASE_MATURITY } from "@inversealtruism/csd-codec";
import { addrFromScriptPubkey } from "@inversealtruism/csd-crypto";
import { rulesAt } from "./at.js";

export interface Utxo { txid: string; vout: number; value: number; confirmations?: number; coinbase?: boolean }
export interface Selection { inputs: { txid: string; vout: number; value: number }[]; total: number }

/**
 * Greedy largest-first coin selection. Prefers mature non-coinbase coins; HARDENED against a
 * hostile/buggy RPC: missing confirmations → 0 (unspendable), dedupe by outpoint (lower-case txid with
 * any `0x` stripped, so one coin served in two spellings is taken once), drop non-positive/unsafe
 * values, refuse to exceed the consensus input cap, and safe-integer-guard the running sum so no
 * mis-signed value can slip in.
 *
 * `exclude` skips specific outpoints, keyed `${txid.toLowerCase()}:${vout}`; a key with or without the
 * `0x` matches either spelling of the coin. A mixed-case caller key matches nothing.
 * Upstreamed 2026-07-06 from the wallet's ghost-coin recovery (0.2.53): coins a prior verify
 * round proved unfetchable are excluded fail-closed instead of poisoning every retry.
 *
 * `height` and `pqHeight` are BuildAt's: from H a block reward (`coinbase`) needs COINBASE_MATURITY confirmations;
 * before H, and while H is unnamed, one is enough. Throws a RangeError when BuildAt has no answer (H named, no height).
 */
export function selectInputs(utxos: Utxo[], need: number, exclude?: ReadonlySet<string>, height?: number, pqHeight: number | null = PQ_HEIGHT): Selection | null {
  const rules = rulesAt({ height, pqHeight });
  if ("error" in rules) throw new RangeError(`selectInputs: ${rules.error}`);
  return select(utxos, need, exclude, rules.pq);
}

/** selectInputs under known rules: `pq` when the rules from H bind the transaction. */
export function select(utxos: Utxo[], need: number, exclude: ReadonlySet<string> | undefined, pq: boolean): Selection | null {
  const take = (pool: Utxo[]): Selection | null => {
    const inputs: { txid: string; vout: number; value: number }[] = []; let total = 0;
    for (const x of [...pool].sort((a, b) => Number(b.value) - Number(a.value))) {
      const v = Number(x.value); total += v;
      if (!Number.isSafeInteger(total)) return null;
      inputs.push({ txid: x.txid, vout: Number(x.vout), value: v });
      if (inputs.length > MAX_TX_INPUTS) return null;
      if (total >= need) return { inputs, total };
    }
    return null;
  };
  return inPools(spendable(utxos, exclude, pq), take);
}

/** selectInputs' two pools in its order: the coins that are not block rewards, then every coin. */
function inPools<T>(coins: Utxo[], take: (pool: Utxo[]) => T | null): T | null {
  return take(coins.filter((x) => !x.coinbase)) ?? take(coins);
}

/** The coins selectInputs may spend, each once. */
export function spendable(utxos: Utxo[], exclude: ReadonlySet<string> | undefined, pq: boolean): Utxo[] {
  const seen = new Set<string>();
  return utxos.filter((x) => {
    // maturity gate: an immature/0-conf coin is unspendable. Use Number.isFinite so a hostile RPC
    // returning confirmations:"abc"→NaN or "1e9999"→Infinity (NaN<1 and Infinity<1 are both false)
    // can't slip an unconfirmed coin past the filter (audit L4).
    const c = Number(x.confirmations ?? 0);
    if (!Number.isFinite(c) || c < 1) return false;
    // From H a block reward is spent from the block COINBASE_MATURITY after its own: with the next block at tip + 1 and
    // confirmations tip - height + 1, that is COINBASE_MATURITY confirmations.
    if (pq && x.coinbase && c < COINBASE_MATURITY) return false;
    const v = Number(x.value);
    if (!Number.isFinite(v) || v <= 0 || !Number.isSafeInteger(v)) return false;
    const key = `${strip0x(String(x.txid).toLowerCase())}:${Number(x.vout)}`;
    if (exclude && (exclude.has(key) || exclude.has(`0x${key}`))) return false;
    if (seen.has(key)) return false; seen.add(key);
    return true;
  });
}

/** Callback that verifies the REAL value of each selected input against the chain (fail-closed). */
// M1: the verifier may name an offending input (`badInput`) so the caller can exclude exactly that
// coin and retry, instead of the whole selection being bricked by one unreachable/forged/
// unrepresentable source.
// With a `signer`, the verifier must also name each input's owner (`owners`, the address its coin pays, in input order),
// as csd-client verifyInputValues does: the Verified builders spend only coins of `signer.addr`.
export type InputVerifier = (inputs: { txid: string; vout: number }[]) => Promise<{ ok: boolean; total: number; badInput?: { txid: string; vout: number }; owners?: string[] }>;

/** Max exclude-and-retry rounds when the verifier names bad inputs (mirrors the wallet's node.ts). */
const MAX_SELECT_ROUNDS = 3;

/** selectAndVerify's answer: the selection and its verified total, or why there is none. `balance`: no selection from
 *  the coins with none excluded; `excluded`: none after exclusions; `verify`: the verifier refused or threw; `owner`: a
 *  coin of another address than the signer's, or no owner named for each coin. */
export type Picked = { ok: true; sel: Selection; total: number } | { ok: false; why: "balance" | "excluded" | "verify" | "owner"; error: string };

/** Shared select + verify with exclude-and-retry. `pick` selects by reported values from the coins not excluded.
 *  Returns the selection + VERIFIED total, or a refusal. With `owner` (a signer's address, canonical), every selected
 *  coin must pay it by the verifier's `owners`: a coin of another address is excluded like an unverifiable one, and a
 *  verifier that names no owners signs nothing. */
export async function selectAndVerify(
  pick: (exclude: ReadonlySet<string>) => Selection | null,
  verify: InputVerifier,
  owner: string | undefined,
): Promise<Picked> {
  const exclude = new Set<string>();
  let foreign = 0;
  for (let round = 0; ; round++) {
    const sel = pick(exclude);          // selection by REPORTED values
    // M1 QC: after exclusions a short remainder must not report a bare "insufficient confirmed
    // balance": the user's displayed balance contradicts it. Name the excluded coins.
    if (!sel) return exclude.size > 0
      ? { ok: false, why: "excluded", error: `insufficient verifiable balance for outputs + fee: ${exclude.size - foreign} coin(s) could not be verified against the chain and ${foreign} pay another address than the signer's; all were excluded` }
      : { ok: false, why: "balance", error: "insufficient confirmed balance for outputs + fee" };
    let verified: Awaited<ReturnType<InputVerifier>>;
    try { verified = await verify(sel.inputs); } catch { return { ok: false, why: "verify", error: "input-value verification threw (fail-closed)" }; }
    let bad = verified.badInput;
    if (verified.ok) {
      if (owner === undefined) return { ok: true, sel, total: verified.total };
      const owners: unknown = verified.owners;
      if (!Array.isArray(owners) || owners.length !== sel.inputs.length)
        return { ok: false, why: "owner", error: "the verifier named no owner for each selected coin: a signer spends only coins of its own address (csd-client verifyInputValues names them). Nothing was signed." };
      const i = owners.findIndex((o) => addrFromScriptPubkey(o) !== owner);
      if (i < 0) return { ok: true, sel, total: verified.total };
      bad = sel.inputs[i]!;
      foreign++;
      if (round >= MAX_SELECT_ROUNDS - 1) return { ok: false, why: "owner", error: `coin ${bad.txid}:${bad.vout} pays ${String(owners[i])}, not the signer's address ${owner}: a signer spends only coins of its own address. Nothing was signed.` };
    } else if (!bad || round >= MAX_SELECT_ROUNDS - 1) {
      return { ok: false, why: "verify", error: "could not verify selected input values against the chain (fail-closed: refusing to risk a fee-burn)" };
    }
    exclude.add(`${String(bad.txid).toLowerCase()}:${Number(bad.vout)}`);
  }
}
