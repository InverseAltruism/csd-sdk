// @inversealtruism/csd-tx: builder + coin-selection conformance + adversarial guards.
import { selectInputs, buildSend, buildSendVerified, buildPropose, buildAttest, buildProposeVerified, buildAttestVerified, buildKeyRecordVerified, curveSigner, keyRecordExpiry, KEY_RECORD_EXPIRY_EPOCHS, signTx, txToNodeJson, type SignWith, type TxSigner, type Utxo } from "../src/index.js";
import { txid, sighash, serialize, sha256d, hx, strippedTx, keyRecordCommitment, MIN_FEE_PROPOSE, KEY_RECORD_DOMAIN, KEY_RECORD_URI, KEY_RECORDS_FROM, type Tx } from "@inversealtruism/csd-codec";
import { KEY_RECORD_BINDING_TX, KEY_RECORD_BINDING_TX_700, KEY_RECORD_KEY_A, KEY_RECORD_KEY_B } from "@inversealtruism/csd-vectors";
import { addrFromPriv, parseScriptSig, verifyDigest } from "@inversealtruism/csd-crypto";
import * as csdTx from "../src/index.js";

let pass = 0, fail = 0;
const ok = (n: string, c: boolean) => { c ? pass++ : fail++; console.log(`  ${c ? "✅" : "❌"} ${n}`); };

const PRIV = "0x" + "11".repeat(32);
const ME = addrFromPriv(PRIV);
const RCPT = "0x" + "cc".repeat(20);
const utxo = (value: number, conf = 6, coinbase = false, i = 0) => ({ txid: "0x" + (i + 1).toString(16).padStart(64, "0"), vout: 0, value, confirmations: conf, coinbase });

console.log("coin selection (hardened):");
ok("selects largest-first to cover need", selectInputs([utxo(100, 6, false, 0), utxo(500, 6, false, 1)], 400, undefined, undefined, null)?.total === 500);
ok("returns null when insufficient", selectInputs([utxo(100)], 400, undefined, undefined, null) === null);
ok("ignores unconfirmed (confirmations<1)", selectInputs([utxo(1000, 0)], 100, undefined, undefined, null) === null);
ok("ignores missing-confirmations coin", selectInputs([{ txid: "0x" + "ab".repeat(32), vout: 0, value: 1000 }], 100, undefined, undefined, null) === null);
ok("dedupes the same outpoint", selectInputs([utxo(100, 6, false, 0), utxo(100, 6, false, 0)], 150, undefined, undefined, null) === null);
ok("rejects unsafe-magnitude value", selectInputs([{ ...utxo(0), value: Number.MAX_SAFE_INTEGER + 4 }], 1, undefined, undefined, null) === null);
ok("prefers non-coinbase, falls back to coinbase", selectInputs([utxo(1000, 6, true, 9)], 100, undefined, undefined, null)?.total === 1000);

console.log("\nselectInputs `exclude` (0.1.16 upstream of the wallet's ghost-coin skip; mirrors cairn-wallet/test/selectinputs-parity.ts):");
{
  const key = (u: { txid: string; vout: number }) => `${u.txid.toLowerCase()}:${u.vout}`;
  const best = utxo(900, 6, false, 9), other = utxo(800, 6, false, 1); // best's txid ends …0a (carries a hex letter)
  ok("an excluded outpoint is never selected, even as the best coin", selectInputs([best, other], 700, new Set([key(best)]), undefined, null)?.inputs[0]?.txid === other.txid);
  ok("exclusion can exhaust the pool → null", selectInputs([best], 100, new Set([key(best)]), undefined, null) === null);
  ok("exclude key is case-sensitive by contract: an UPPERCASE-txid key excludes NOTHING (the caller must lowercase)", selectInputs([best, other], 700, new Set([`0x${best.txid.slice(2).toUpperCase()}:${best.vout}`]), undefined, null)?.inputs[0]?.txid === best.txid);
  ok("no exclude: the best coin is picked", selectInputs([best, other], 700, undefined, undefined, null)?.inputs[0]?.txid === best.txid);
}

console.log("\nbuildSend:");
const send = buildSend({ pqHeight: null, outputs: [{ to: RCPT, value: 100 }], fee: 10, utxos: [utxo(1000)], priv: PRIV });
ok("buildSend ok", send.ok === true);
ok("change returns to sender", send.tx!.outputs.some((o) => o.scriptPubkey === ME && Number(o.value) === 890));
ok("recipient paid exactly", send.tx!.outputs.some((o) => o.scriptPubkey === RCPT && Number(o.value) === 100));
ok("value conserved: inputs == outputs + fee", Number(send.inTotal) === send.tx!.outputs.reduce((s, o) => s + Number(o.value), 0) + Number(send.fee));
ok("signed tx verifies against the sighash", (() => { const sh = sighash({ ...send.tx!, inputs: send.tx!.inputs.map((i) => ({ ...i, scriptSig: "0x" })) } as any); const ss = send.tx!.inputs[0]!.scriptSig.slice(2); const sig = "0x" + ss.slice(2, 2 + 128); const pub = "0x" + ss.slice(2 + 128 + 2); return verifyDigest(sig, pub, sh); })());
ok("txid recomputes", send.txid === txid(send.tx!));
ok("rejects a bad recipient", buildSend({ pqHeight: null, outputs: [{ to: "0xnothex", value: 1 }], fee: 1, utxos: [utxo(1000)], priv: PRIV }).ok === false);
ok("rejects insufficient balance", buildSend({ pqHeight: null, outputs: [{ to: RCPT, value: 10_000 }], fee: 1, utxos: [utxo(100)], priv: PRIV }).ok === false);
// node mempool requires feerate_ppm = fee*1e6/bytes ≥ 1; fee:0 builds a tx the node bounces
ok("rejects fee:0 (below the node feerate floor; was a silent build-success/broadcast-fail)", buildSend({ pqHeight: null, outputs: [{ to: RCPT, value: 100 }], fee: 0, utxos: [utxo(1000)], priv: PRIV }).ok === false);
ok("accepts fee:1 (a sub-MB tx needs only 1 base unit to clear the feerate floor)", buildSend({ pqHeight: null, outputs: [{ to: RCPT, value: 100 }], fee: 1, utxos: [utxo(1000)], priv: PRIV }).ok === true);

console.log("\nbuildPropose / buildAttest:");
const prop = buildPropose({ pqHeight: null, domain: "csd:test", payloadHash: "0x" + "ab".repeat(32), uri: "cairn:v1:abcdef", expiresEpoch: 9999, fee: MIN_FEE_PROPOSE, utxos: [utxo(MIN_FEE_PROPOSE * 2)], priv: PRIV });
ok("buildPropose ok + app=Propose", prop.ok && prop.tx!.app.type === "Propose");
ok("propose rejects sub-minimum fee", buildPropose({ pqHeight: null, domain: "d", payloadHash: "0x" + "ab".repeat(32), uri: "u", expiresEpoch: 1, fee: 1, utxos: [utxo(1e8)], priv: PRIV }).ok === false);
const att = buildAttest({ pqHeight: null, proposalId: "0x" + "cd".repeat(32), score: 80, confidence: 60, fee: 5_000_000, utxos: [utxo(1e7)], priv: PRIV });
ok("buildAttest ok + app=Attest", att.ok && att.tx!.app.type === "Attest");
ok("buildAttest accepts the CONF_TOKEN_FILL marker confidence=1_000_000", buildAttest({ pqHeight: null, proposalId: "0x" + "cd".repeat(32), score: 100, confidence: 1_000_000, fee: 5_000_000, utxos: [utxo(1e7)], priv: PRIV }).ok === true);
ok("buildAttest REJECTS score ≥ 2^32 (no silent >>>0 wrap)", buildAttest({ pqHeight: null, proposalId: "0x" + "cd".repeat(32), score: 4294967296, confidence: 0, fee: 5_000_000, utxos: [utxo(1e7)], priv: PRIV }).ok === false);
ok("buildAttest REJECTS a negative confidence", buildAttest({ pqHeight: null, proposalId: "0x" + "cd".repeat(32), score: 0, confidence: -1, fee: 5_000_000, utxos: [utxo(1e7)], priv: PRIV }).ok === false);

console.log("\nnode JSON shape:");
const nj = txToNodeJson(send.tx!);
ok("nodeJson app is 'None' for a transfer", nj.app === "None");
ok("nodeJson inputs carry byte-array prevout txid", Array.isArray(nj.inputs[0]!.prevout.txid) && nj.inputs[0]!.prevout.txid.length === 32);
ok("nodeJson outputs carry byte-array script_pubkey(20)", nj.outputs[0]!.script_pubkey.length === 20);
const njp = txToNodeJson(prop.tx!);
ok("nodeJson Propose is externally-tagged {Propose:{…}}", !!(njp.app as { Propose?: { payload_hash: unknown } }).Propose && Array.isArray((njp.app as { Propose: { payload_hash: unknown } }).Propose.payload_hash));

console.log("\nu64 submit-JSON faithfulness (regression: C-S2/A2; no silent >2^53 truncation):");
const throws = (n: string, fn: () => unknown) => { let t = false; try { fn(); } catch { t = true; } ok(n, t); };
const baseTx = { version: 1, locktime: 0, app: { type: "None" } as const, inputs: [{ prevTxid: "0x" + "00".repeat(32), vout: 0, scriptSig: "0x" }], outputs: [{ value: 1000, scriptPubkey: RCPT }] };
ok("MAX_SAFE_INTEGER value round-trips exactly", txToNodeJson({ ...baseTx, outputs: [{ value: Number.MAX_SAFE_INTEGER, scriptPubkey: RCPT }] }).outputs[0]!.value === Number.MAX_SAFE_INTEGER);
ok("bigint value within safe range round-trips exactly", txToNodeJson({ ...baseTx, outputs: [{ value: 9007199254740991n, scriptPubkey: RCPT }] }).outputs[0]!.value === 9007199254740991);
throws("REFUSES output value > 2^53 (would corrupt sign==submit) instead of Number()-truncating", () => txToNodeJson({ ...baseTx, outputs: [{ value: 9007199254740993n, scriptPubkey: RCPT }] }));
throws("REFUSES negative output value", () => txToNodeJson({ ...baseTx, outputs: [{ value: -1, scriptPubkey: RCPT }] }));
throws("REFUSES non-integer output value", () => txToNodeJson({ ...baseTx, outputs: [{ value: 1.5, scriptPubkey: RCPT }] }));
throws("REFUSES Propose expires_epoch > 2^53", () => txToNodeJson({ ...baseTx, app: { type: "Propose", domain: "d", payloadHash: "0x" + "ab".repeat(32), uri: "u", expiresEpoch: 9007199254740993n } }));

console.log("\nnode JSON hex: the codec's decode, which the signed bytes use:");
// A direct call with a field that is not hex throws, as serialize and sighash do; it does not submit zero bytes.
throws("REFUSES a prevout txid that is not hex", () => txToNodeJson({ ...baseTx, inputs: [{ prevTxid: "0x" + "GG".repeat(32), vout: 0, scriptSig: "0x" }] }));
throws("REFUSES an odd-length script_pubkey", () => txToNodeJson({ ...baseTx, outputs: [{ value: 1000, scriptPubkey: "0x" + "c".repeat(41) }] }));
throws("REFUSES a payload_hash that is not hex", () => txToNodeJson({ ...baseTx, app: { type: "Propose", domain: "d", payloadHash: "0x" + "zz".repeat(32), uri: "u", expiresEpoch: 1 } }));
// honest: a built and signed send gives the bytes its fields name, upper-case hex and an empty scriptSig included
{
  const up = txToNodeJson({ ...baseTx, inputs: [{ prevTxid: "0x" + "AB".repeat(32), vout: 0, scriptSig: "0x" }] });
  ok("upper-case hex decodes to its bytes and an empty scriptSig to none", up.inputs[0]!.prevout.txid.every((b) => b === 0xab) && up.inputs[0]!.script_sig.length === 0);
  const sig = send.tx!.inputs[0]!.scriptSig, sigBytes = (sig.slice(2).match(/../g) ?? []).map((h) => parseInt(h, 16));
  ok("a signed send's node JSON carries its scriptSig byte for byte", JSON.stringify(nj.inputs[0]!.script_sig) === JSON.stringify(sigBytes) && sigBytes.length > 0);
}

console.log("\nDvP value outputs on Propose/Attest (consensus F4):");
{
  const dvp = buildAttest({ pqHeight: null, proposalId: "0x" + "cd".repeat(32), score: 100, confidence: 100, fee: 5_000_000,
    outputs: [{ to: RCPT, value: 40_000_000 }], utxos: [utxo(2e8)], priv: PRIV });
  ok("attest+payment builds (atomic DvP shape)", dvp.ok === true);
  ok("payment output present with exact value", dvp.tx!.outputs.some((o) => o.value === 40_000_000 && String(o.scriptPubkey).toLowerCase() === RCPT.toLowerCase()));
  ok("change returns to sender", dvp.tx!.outputs.some((o) => String(o.scriptPubkey).toLowerCase() === addrFromPriv(PRIV).toLowerCase()));
  const bad = buildAttest({ pqHeight: null, proposalId: "0x" + "cd".repeat(32), score: 100, confidence: 100, fee: 5_000_000,
    outputs: [{ to: RCPT, value: 0 }], utxos: [utxo(2e8)], priv: PRIV });
  ok("zero-value output refused", bad.ok === false);
  const dvpP = buildPropose({ pqHeight: null, domain: "cairnx:v1", payloadHash: "0x" + "ab".repeat(32), uri: "u", expiresEpoch: 10,
    fee: 25_000_000, outputs: [{ to: RCPT, value: 100_000_000 }], utxos: [utxo(3e8)], priv: PRIV });
  ok("propose+fee-output builds (fee-bearing record shape)", dvpP.ok === true && dvpP.tx!.outputs.some((o) => o.value === 100_000_000));
}

console.log("\nmax-fee backstop (UTXO-VALUE-1: no silent fund-burn via absurd fee):");
{
  // honest fees pass: a tiny transfer fee, and a fee-only Propose at its 0.25 CSD floor.
  ok("normal transfer fee passes the backstop", buildSend({ pqHeight: null, outputs: [{ to: RCPT, value: 100 }], fee: 10, utxos: [utxo(1e9)], priv: PRIV }).ok === true);
  ok("Propose at the 0.25 CSD floor passes (under the 1 CSD abs cap)", buildPropose({ pqHeight: null, domain: "d", payloadHash: "0x" + "ab".repeat(32), uri: "u", expiresEpoch: 1, fee: MIN_FEE_PROPOSE, utxos: [utxo(1e9)], priv: PRIV }).ok === true);
  // ATTACK: a hostile RPC under-reports the input → the wrapper assembles a tx whose fee swallows
  // almost the whole input (change collapsed). Simulate by requesting an absurd fee on a small input.
  const burn = buildSend({ pqHeight: null, outputs: [{ to: RCPT, value: 100 }], fee: 990_000_000, utxos: [utxo(1_000_000_100)], priv: PRIV });
  ok("REFUSES an absurd fee that would burn ~all of the input (collapsed change)", burn.ok === false && /max-fee backstop/.test(String(burn.error)));
  // the backstop is both-conditions: a fee above 1 CSD but well within 10% of a large input is fine.
  ok("a 1+ CSD fee on a large input (≤10%) still passes", buildSend({ pqHeight: null, outputs: [{ to: RCPT, value: 100 }], fee: 200_000_000, utxos: [utxo(5_000_000_000)], priv: PRIV }).ok === true);
  // explicit override: a caller can deliberately authorize a higher fee.
  ok("maxFee override lets a deliberate high fee through", buildSend({ pqHeight: null, outputs: [{ to: RCPT, value: 100 }], fee: 990_000_000, utxos: [utxo(1_000_000_100)], priv: PRIV, maxFee: 1_000_000_000 }).ok === true);
  ok("a too-low maxFee can also tighten the cap (rejects an otherwise-fine fee)", buildSend({ pqHeight: null, outputs: [{ to: RCPT, value: 100 }], fee: 200_000_000, utxos: [utxo(5_000_000_000)], priv: PRIV, maxFee: 50_000_000 }).ok === false);
  // an attest's weight IS the user's deliberate stake; never blocked by the default backstop.
  ok("attest weight (its fee) is honored even above the abs cap", buildAttest({ pqHeight: null, proposalId: "0x" + "cd".repeat(32), score: 1, confidence: 1, fee: 300_000_000, utxos: [utxo(5e9)], priv: PRIV }).ok === true);
  ok("REFUSES a negative maxFee (range-guarded)", buildSend({ pqHeight: null, outputs: [{ to: RCPT, value: 100 }], fee: 10, utxos: [utxo(1e9)], priv: PRIV, maxFee: -1 }).ok === false);
}

console.log("\nL4: hostile-RPC confirmations (NaN/Infinity bypass):");
const bad = (c: unknown) => ({ txid: "0x" + "ab".repeat(32), vout: 0, value: 1000, confirmations: c as number });
ok("L4: NaN confirmations is REJECTED (NaN<1 is false)", selectInputs([bad(NaN)], 100, undefined, undefined, null) === null);
ok("L4: Infinity confirmations is REJECTED", selectInputs([bad(Infinity)], 100, undefined, undefined, null) === null);
ok("L4: string 'abc' confirmations (→NaN) is REJECTED", selectInputs([bad("abc")], 100, undefined, undefined, null) === null);
ok("L4: a real 6-conf coin is still accepted", selectInputs([bad(6)], 100, undefined, undefined, null)?.total === 1000);

console.log("\nH2: buildSendVerified (UTXO-VALUE-1 implicit-fee-burn cure):");
{
  const RCPT2 = "0x" + "cc".repeat(20);
  const u = (value: number) => ({ txid: "0x" + "ab".repeat(32), vout: 0, value, confirmations: 6, coinbase: false });
  // under-reported input: reported 1_000_000_100, REAL 5_000_000_000. Pure buildSend would compute change
  // from the reported value and burn the difference; buildSendVerified uses the VERIFIED total.
  const vr = await buildSendVerified({ pqHeight: null, outputs: [{ to: RCPT2, value: 100 }], fee: 10_000_000, utxos: [u(1_000_000_100)], priv: PRIV, verify: async () => ({ ok: true, total: 5_000_000_000 }) });
  ok("computes change from the VERIFIED total (no burn)", vr.ok === true && vr.inTotal === 5_000_000_000 && vr.change === 5_000_000_000 - 100 - 10_000_000);
  // fail-closed when verification fails
  const vf = await buildSendVerified({ pqHeight: null, outputs: [{ to: RCPT2, value: 100 }], fee: 10_000_000, utxos: [u(1_000_000_000)], priv: PRIV, verify: async () => ({ ok: false, total: 0 }) });
  ok("FAILS CLOSED when input verification fails (signs nothing)", vf.ok === false && vf.txid === undefined);
  // fail-closed when verify throws
  const vt = await buildSendVerified({ pqHeight: null, outputs: [{ to: RCPT2, value: 100 }], fee: 10_000_000, utxos: [u(1_000_000_000)], priv: PRIV, verify: async () => { throw new Error("rpc down"); } });
  ok("fails closed when verify throws", vt.ok === false);
  // over-reported input: reported 5e9 passes selection, but verified is only 50 → abort (no malformed tx)
  const vo = await buildSendVerified({ pqHeight: null, outputs: [{ to: RCPT2, value: 1_000_000_000 }], fee: 10_000_000, utxos: [u(5_000_000_000)], priv: PRIV, verify: async () => ({ ok: true, total: 50 }) });
  ok("aborts when the VERIFIED total is short (over-reported input)", vo.ok === false && /insufficient/.test(String(vo.error)));
  // honest case: verify confirms the reported value → same result as buildSend
  const vh = await buildSendVerified({ pqHeight: null, outputs: [{ to: RCPT2, value: 100 }], fee: 10_000_000, utxos: [u(5_000_000_000)], priv: PRIV, verify: async () => ({ ok: true, total: 5_000_000_000 }) });
  ok("honest verify → ok, change from the (true) total", vh.ok === true && vh.change === 5_000_000_000 - 100 - 10_000_000);
}

console.log("\nM1: buildSendVerified exclude-and-retry (a poison coin is excluded, not bricking the spend):");
{
  const RCPT = "0x" + "cc".repeat(20);
  // a poison coin (large; largest-first picks it first) + a good coin, distinct txids
  const poison = { txid: "0x" + "aa".repeat(32), vout: 0, value: 5_000_000_000, confirmations: 6, coinbase: false };
  const good = { txid: "0x" + "bb".repeat(32), vout: 0, value: 2_000_000_000, confirmations: 6, coinbase: false };
  let calls = 0;
  const verify = async (inputs: { txid: string; vout: number }[]) => {
    calls++;
    // the verifier names the poison coin as badInput while it's in the selection
    if (inputs.some((i) => i.txid.toLowerCase() === poison.txid.toLowerCase())) return { ok: false, total: 0, badInput: { txid: poison.txid, vout: poison.vout } };
    return { ok: true, total: (inputs as Utxo[]).reduce((a, i) => a + i.value, 0) };
  };
  const r = await buildSendVerified({ pqHeight: null, outputs: [{ to: RCPT, value: 100 }], fee: 10_000_000, utxos: [poison, good], priv: PRIV, verify });
  ok("a poison coin is EXCLUDED and the spend still builds (not bricked)", r.ok === true && calls >= 2);
  ok("the good coin funded it (verified total excludes the poison)", r.ok === true && r.inTotal === 2_000_000_000);
  // bounded, NON-VACUOUS: FOUR coins each large enough that selection can never fail,
  // so the ROUND CAP is the only exit. Assert exactly MAX_SELECT_ROUNDS verify calls + the cap's
  // message (the old 2-UTXO version exited via selection failure and passed pre-fix with n===1).
  let n = 0;
  const coins = [0, 1, 2, 3].map((i) => ({ txid: "0x" + String(i).padStart(2, "0").repeat(32), vout: 0, value: 5_000_000_000, confirmations: 6, coinbase: false }));
  const rb = await buildSendVerified({ pqHeight: null, outputs: [{ to: RCPT, value: 100 }], fee: 10_000_000, utxos: coins, priv: PRIV, verify: async (inp) => { n++; return { ok: false as const, total: 0, badInput: inp[0]! }; } });
  ok("bounded: always-bad inputs fail closed at EXACTLY MAX_SELECT_ROUNDS (the cap, not selection failure)", rb.ok === false && n === 3 && /could not verify/.test(String(rb.error)));
  // the exclusion-aware shortfall message: a remainder shortfall after exclusions must
  // say WHY: a bare "insufficient confirmed balance" contradicts the user's displayed balance.
  const dust = { txid: "0x" + "dd".repeat(32), vout: 0, value: 100, confirmations: 6, coinbase: false };
  const rs = await buildSendVerified({ pqHeight: null, outputs: [{ to: RCPT, value: 100 }], fee: 10_000_000, utxos: [poison, dust], priv: PRIV, verify: async (inp) => inp.some((i) => i.txid.toLowerCase() === poison.txid.toLowerCase()) ? { ok: false as const, total: 0, badInput: { txid: poison.txid, vout: poison.vout } } : { ok: true as const, total: (inp as Utxo[]).reduce((a, i) => a + i.value, 0) } });
  ok("a short remainder after exclusion says WHY (verifiable, not confirmed)", rs.ok === false && /insufficient verifiable balance/.test(String(rs.error)) && /1 coin/.test(String(rs.error)));
}

console.log("\nF9-C: buildProposeVerified / buildAttestVerified (money-out board-post builders fail-closed):");
{
  const u = (value: number) => ({ txid: "0x" + "ab".repeat(32), vout: 0, value, confirmations: 6, coinbase: false });
  const PH = "0x" + "ab".repeat(32), PID = "0x" + "cd".repeat(32);
  // honest verify → builds a Propose, change computed from the VERIFIED (higher) total → surplus not burned.
  const pv = await buildProposeVerified({ pqHeight: null, domain: "csd:board", payloadHash: PH, uri: "cairn:v1:abc", expiresEpoch: 9999, fee: MIN_FEE_PROPOSE, utxos: [u(1_000_000_100)], priv: PRIV, verify: async () => ({ ok: true, total: 5_000_000_000 }) });
  ok("buildProposeVerified honest → ok + app=Propose", pv.ok === true && pv.tx!.app.type === "Propose");
  ok("buildProposeVerified change from the VERIFIED total (no burn)", pv.inTotal === 5_000_000_000 && pv.change === 5_000_000_000 - MIN_FEE_PROPOSE);
  // fail-closed: verify {ok:false} → signs nothing (an under-reporting RPC can't trick a burn through).
  const pf = await buildProposeVerified({ pqHeight: null, domain: "d", payloadHash: PH, uri: "u", expiresEpoch: 1, fee: MIN_FEE_PROPOSE, utxos: [u(1_000_000_000)], priv: PRIV, verify: async () => ({ ok: false, total: 0 }) });
  ok("buildProposeVerified FAILS CLOSED when verify !ok (signs nothing)", pf.ok === false && pf.txid === undefined && !pf.nodeJson);
  const pt = await buildProposeVerified({ pqHeight: null, domain: "d", payloadHash: PH, uri: "u", expiresEpoch: 1, fee: MIN_FEE_PROPOSE, utxos: [u(1_000_000_000)], priv: PRIV, verify: async () => { throw new Error("rpc lied"); } });
  ok("buildProposeVerified fails closed when verify throws", pt.ok === false && !pt.nodeJson);
  ok("buildProposeVerified rejects sub-minimum fee (fee-floor twin)", (await buildProposeVerified({ pqHeight: null, domain: "d", payloadHash: PH, uri: "u", expiresEpoch: 1, fee: 1, utxos: [u(1e9)], priv: PRIV, verify: async () => ({ ok: true, total: 1e9 }) })).ok === false);

  const av = await buildAttestVerified({ pqHeight: null, proposalId: PID, score: 80, confidence: 60, fee: 5_000_000, utxos: [u(1_000_000_100)], priv: PRIV, verify: async () => ({ ok: true, total: 5_000_000_000 }) });
  ok("buildAttestVerified honest → ok + app=Attest + change from verified total", av.ok === true && av.tx!.app.type === "Attest" && av.inTotal === 5_000_000_000);
  const af = await buildAttestVerified({ pqHeight: null, proposalId: PID, score: 80, confidence: 60, fee: 5_000_000, utxos: [u(1_000_000_000)], priv: PRIV, verify: async () => ({ ok: false, total: 0 }) });
  ok("buildAttestVerified FAILS CLOSED when verify !ok (signs nothing)", af.ok === false && af.txid === undefined && !af.nodeJson);
  ok("buildAttestVerified rejects sub-minimum fee (fee-floor twin)", (await buildAttestVerified({ pqHeight: null, proposalId: PID, score: 1, confidence: 1, fee: 1, utxos: [u(1e9)], priv: PRIV, verify: async () => ({ ok: true, total: 1e9 }) })).ok === false);
  ok("buildAttestVerified honors the CONF_TOKEN_FILL marker confidence=1_000_000", (await buildAttestVerified({ pqHeight: null, proposalId: PID, score: 100, confidence: 1_000_000, fee: 5_000_000, utxos: [u(1e8)], priv: PRIV, verify: async () => ({ ok: true, total: 1e8 }) })).ok === true);
}

console.log("\n- B8-sdklow (REBIND): node-enforced caps the builders must refuse at BUILD time -");
// The node rejects these at the mempool boundary (params/mod.rs: MAX_TX_OUTPUTS=512,
// MAX_DOMAIN_BYTES=128, MAX_URI_BYTES=512); a builder that signs them anyway produces a silent
// build-success/broadcast-failure. Reject-more only: everything the node accepts still builds.
// The boundaries are the node's literal values, so a drifted constant fails here instead of moving the test.
{
  const u = (value: number) => ({ txid: "0x" + "ab".repeat(32), vout: 0, value, confirmations: 6, coinbase: false });
  const PH = "0x" + "ab".repeat(32);
  const RCPT = "0x" + "12".repeat(20);
  // outputs cap: 512 recipients + a change output = 513 total -> refuse, naming the cap
  const many = Array.from({ length: 512 }, () => ({ to: RCPT, value: 1 }));
  const over = buildSend({ pqHeight: null, outputs: many, fee: 1_000_000, utxos: [u(5_000_000_000)], priv: PRIV });
  ok("outputs cap: 512 recipients + change (513 outputs) -> refused, cap named", over.ok === false && /MAX_TX_OUTPUTS/.test(String(over.error)));
  // boundary accepted: 511 recipients + change = 512 exactly
  const at = buildSend({ pqHeight: null, outputs: many.slice(0, 511), fee: 1_000_000, utxos: [u(5_000_000_000)], priv: PRIV });
  ok("outputs cap boundary: 511 recipients + change (512 outputs) still builds", at.ok === true && at.tx!.outputs.length === 512);
  // domain cap (UTF-8 BYTES, not code points: a 2-byte char at the boundary must count as 2)
  const dOver = buildPropose({ pqHeight: null, domain: "d".repeat(129), payloadHash: PH, uri: "u", expiresEpoch: 1, fee: MIN_FEE_PROPOSE, utxos: [u(5_000_000_000)], priv: PRIV });
  ok("domain cap: 129 bytes -> refused, cap named", dOver.ok === false && /MAX_DOMAIN_BYTES/.test(String(dOver.error)));
  const dUtf8 = buildPropose({ pqHeight: null, domain: "d".repeat(127) + "é", payloadHash: PH, uri: "u", expiresEpoch: 1, fee: MIN_FEE_PROPOSE, utxos: [u(5_000_000_000)], priv: PRIV });
  ok("domain cap counts UTF-8 BYTES: 127 ascii + 1 two-byte char (129 bytes) -> refused", dUtf8.ok === false && /MAX_DOMAIN_BYTES/.test(String(dUtf8.error)));
  const dAt = buildPropose({ pqHeight: null, domain: "d".repeat(128), payloadHash: PH, uri: "u", expiresEpoch: 1, fee: MIN_FEE_PROPOSE, utxos: [u(5_000_000_000)], priv: PRIV });
  ok("domain cap boundary: exactly 128 bytes still builds", dAt.ok === true);
  // uri cap
  const uOver = buildPropose({ pqHeight: null, domain: "d", payloadHash: PH, uri: "u".repeat(513), expiresEpoch: 1, fee: MIN_FEE_PROPOSE, utxos: [u(5_000_000_000)], priv: PRIV });
  ok("uri cap: 513 bytes -> refused, cap named", uOver.ok === false && /MAX_URI_BYTES/.test(String(uOver.error)));
  const uAt = buildPropose({ pqHeight: null, domain: "d", payloadHash: PH, uri: "u".repeat(512), expiresEpoch: 1, fee: MIN_FEE_PROPOSE, utxos: [u(5_000_000_000)], priv: PRIV });
  ok("uri cap boundary: exactly 512 bytes still builds", uAt.ok === true);
  // the verified builder inherits the same caps (single validation home)
  const pvOver = await buildProposeVerified({ pqHeight: null, domain: "d".repeat(129), payloadHash: PH, uri: "u", expiresEpoch: 1, fee: MIN_FEE_PROPOSE, utxos: [u(5_000_000_000)], priv: PRIV, verify: async () => ({ ok: true, total: 5_000_000_000 }) });
  ok("buildProposeVerified inherits the domain cap", pvOver.ok === false && /MAX_DOMAIN_BYTES/.test(String(pvOver.error)));
}

// A record in the key topic is built only by buildKeyRecordVerified: the generic Propose builders refuse KEY_RECORD_DOMAIN
// at every height. The bytes they sign for every other topic are pinned by the fingerprints of "the signer callback".
console.log("\nbuildPropose and buildProposeVerified refuse the key topic:");
{
  const coins = [utxo(MIN_FEE_PROPOSE * 4)];
  const verify = async () => ({ ok: true, total: MIN_FEE_PROPOSE * 4 });
  const args = (domain: string) => ({ domain, payloadHash: KEY_RECORD_KEY_A.commitment, uri: KEY_RECORD_URI, expiresEpoch: 9999, fee: MIN_FEE_PROPOSE, utxos: coins, priv: PRIV });
  const ats = [{ pqHeight: null }, { pqHeight: 1_000, height: 999 }, { pqHeight: 1_000, height: 1_005 }];
  const refused = (r: { ok: boolean; tx?: Tx; error?: string }) => r.ok === false && r.tx === undefined && /key topic csd\.key is built only by buildKeyRecordVerified/.test(r.error ?? "");
  const keyPure = ats.map((at) => buildPropose({ ...args(KEY_RECORD_DOMAIN), ...at }));
  const keyVerified = await Promise.all(ats.map((at) => buildProposeVerified({ ...args(KEY_RECORD_DOMAIN), verify, ...at })));
  ok("a Propose in csd.key: refused by both, nothing signed, with no H, below H and from H", keyPure.every(refused) && keyVerified.every(refused));
  const other = ["csd.keys", "app:topic"].flatMap((d) => ats.map((at) => buildPropose({ ...args(d), ...at })));
  const otherVerified = await Promise.all(["csd.keys", "app:topic"].flatMap((d) => ats.map((at) => buildProposeVerified({ ...args(d), verify, ...at }))));
  ok("paired: the same Propose in csd.keys or app:topic signs at each of those heights, locktime 0",
    [...other, ...otherVerified].every((r) => r.ok === true && r.tx?.locktime === 0));
  // The domain is read once: one that answers csd.keys and then csd.key is signed as csd.keys, and one that answers
  // csd.key first is refused.
  const turning = <T extends object>(base: T, first: string, later: string): T => {
    let reads = 0;
    return Object.defineProperty(base, "domain", { enumerable: true, get: () => (reads++ === 0 ? first : later) });
  };
  const turned = (first: string, later: string) => ats.flatMap((at) => [
    buildPropose(turning({ ...args(""), ...at }, first, later)),
    buildProposeVerified(turning({ ...args(""), verify, ...at }, first, later)),
  ]);
  const intoKey = await Promise.all(turned("csd.keys", KEY_RECORD_DOMAIN));
  ok("a domain read as csd.keys and then csd.key: both sign csd.keys, locktime 0, with no H, below H and from H",
    intoKey.every((r) => r.ok === true && r.tx?.app.type === "Propose" && r.tx.app.domain === "csd.keys" && r.tx.locktime === 0));
  const fromKey = await Promise.all(turned(KEY_RECORD_DOMAIN, "csd.keys"));
  ok("a domain read as csd.key and then csd.keys: refused by both, nothing signed", fromKey.every(refused));
}

// The key record of the node's post-quantum rule: from the frozen set's coin and key A, where K is 700, the builder
// signs section 3 with 700 in its locktime (the node's maintainer's WHOLE_TX_700) byte for byte (a Propose in csd.key,
// change to the signer's own address, fee 0.25 CSD). The frozen section 3, locktime 0, is the historical fixture of a
// network where key records counted from block 0.
console.log("\nbuildKeyRecordVerified:");
{
  const b = KEY_RECORD_BINDING_TX, b7 = KEY_RECORD_BINDING_TX_700, K7 = b7.keyRecordsFrom, K = 160_000;
  const coin = { txid: b.coin.txid, vout: b.coin.vout, value: b.coin.value, confirmations: 6 };
  const verify = async () => ({ ok: true, total: b.coin.value });
  const base = { pub32: KEY_RECORD_KEY_A.pub32, expiresEpoch: b.tx.app.expiresEpoch, next: { height: K + 1, keyRecordsFrom: K }, utxos: [coin], priv: b.oldPriv, verify };
  const build = (p: Partial<Parameters<typeof buildKeyRecordVerified>[0]>) => buildKeyRecordVerified({ pqHeight: null, keyRecordsFrom: null, ...base, ...p } as Parameters<typeof buildKeyRecordVerified>[0]);
  const r = await build({ next: { height: K7 + 1, keyRecordsFrom: K7 } });
  ok("with the tip at K (the next block K + 1) it builds", r.ok === true && r.fee === b.fee && r.change === b.coin.value - b.fee);
  ok("where K is 700 the signed transaction is WHOLE_TX_700's 279 bytes", !!r.tx && hx(serialize(r.tx)) === b7.bytes && serialize(r.tx).length === 279);
  ok("its txid, digest, stripped bytes and signature area are WHOLE_TX_700's", !!r.tx && r.txid === b7.txid && r.sighash === b7.sighash &&
    hx(serialize(strippedTx(r.tx))) === b7.strippedBytes && r.tx.inputs[0]!.scriptSig === b7.scriptSig);
  ok("it is a key record where K is 700 and no other K; the frozen section 3 (locktime 0) is none", !!r.tx &&
    keyRecordCommitment(r.tx, K7) === KEY_RECORD_KEY_A.commitment && keyRecordCommitment(r.tx, K7 + 1) === null && keyRecordCommitment(b.tx as Tx, K7) === null);
  ok("change goes to the signer's own address, the record's author", r.tx?.outputs.length === 1 && r.tx.outputs[0]!.scriptPubkey === b.author);
  ok("above K it builds the same bytes: the locktime is K, not the next block's height",
    hx(serialize((await build({ next: { height: K7 + 500, keyRecordsFrom: K7 } })).tx!)) === b7.bytes);
  const lockOf = async (next: { height: number; keyRecordsFrom: number | null }) => (await build({ next })).tx?.locktime;
  ok("the tip at K - 2 or K - 1 (the next block K - 1 or K) is refused; the tip at K signs with K in the locktime",
    (await build({ next: { height: K7 - 1, keyRecordsFrom: K7 } })).ok === false && (await build({ next: { height: K7, keyRecordsFrom: K7 } })).ok === false &&
    (await lockOf({ height: K7 + 1, keyRecordsFrom: K7 })) === K7 && (await lockOf({ height: K + 1, keyRecordsFrom: K })) === K);
  ok("paired: the tip at K + 5 signs with K in the locktime", (await lockOf({ height: K7 + 6, keyRecordsFrom: K7 })) === K7);
  const signsNothing = async (p: Partial<Parameters<typeof buildKeyRecordVerified>[0]>, re: RegExp) => {
    let signed = false;
    const res = await build({ ...p, verify: async () => { signed = true; return verify(); } });
    return res.ok === false && res.tx === undefined && re.test(res.error ?? "") && !signed;
  };
  ok("the next block below K or at K: refused, nothing signed, before any coin is verified",
    await signsNothing({ next: { height: K - 1, keyRecordsFrom: K } }, /count from block 160000 and the next block is 159999: a key record signs only once the tip has reached block 160000/) &&
    await signsNothing({ next: { height: K, keyRecordsFrom: K } }, /the next block is 160000: a key record signs only once the tip has reached block 160000/));
  ok("K unnamed: refused, nothing signed", await signsNothing({ next: { height: K, keyRecordsFrom: null } }, /no height that key records count from is named/));
  ok("K at 0 (an unnamed K read as a number): refused, nothing signed, at any next height",
    await signsNothing({ next: { height: K, keyRecordsFrom: 0 } }, /keyRecordsFrom is 0/) && await signsNothing({ next: { height: 0, keyRecordsFrom: 0 } }, /keyRecordsFrom is 0/));
  ok("paired: K at 1 with the next block at 2 builds", (await build({ next: { height: 2, keyRecordsFrom: 1 } })).ok === true);
  ok("K past 2^32 - 1, which no locktime holds: refused, nothing signed",
    await signsNothing({ next: { height: 2 ** 32, keyRecordsFrom: 2 ** 32 } }, /does not fit a transaction's 32-bit locktime/));
  ok("paired: K at 2^32 - 1 builds with it in the locktime",
    (await build({ next: { height: 2 ** 32, keyRecordsFrom: 2 ** 32 - 1 }, expiresEpoch: undefined })).tx?.locktime === 2 ** 32 - 1);
  ok("no next block, or a height or K that is not one: refused", await signsNothing({ next: undefined as never }, /next.height/) &&
    await signsNothing({ next: { height: -1, keyRecordsFrom: 0 } }, /next.height/) && await signsNothing({ next: { height: K, keyRecordsFrom: 1.5 } }, /next.height/));
  const refused = async (p: Partial<Parameters<typeof buildKeyRecordVerified>[0]>) => (await build(p)).ok === false;
  ok("an expiry of 2^32, a negative one or a fraction is refused (it would bind nothing)",
    (await refused({ expiresEpoch: 2 ** 32 })) && (await refused({ expiresEpoch: -1 })) && (await refused({ expiresEpoch: 1.5 })));
  ok("paired: an expiry of 2^32 - 1 builds", (await build({ expiresEpoch: 2 ** 32 - 1 })).ok === true);
  // K = 160,000 is in epoch 5,333.
  const dflt = await build({ expiresEpoch: undefined });
  ok("no expiry given: the next block's epoch + 24 (5,357), keyRecordExpiry's", KEY_RECORD_EXPIRY_EPOCHS === 24 && keyRecordExpiry(K) === 5_357 &&
    dflt.ok === true && dflt.tx?.app.type === "Propose" && dflt.tx.app.expiresEpoch === 5_357);
  const later = (await build({ expiresEpoch: undefined, next: { height: K + 500, keyRecordsFrom: K } })).tx?.app;
  ok("the default follows the next block: at K + 500 (epoch 5,350) it is 5,374", later?.type === "Propose" && later.expiresEpoch === 5_374);
  ok("an expiry below the next block's epoch is refused, nothing signed (the node refuses expires_epoch < epoch)",
    await signsNothing({ expiresEpoch: 5_332 }, /from the next block's epoch 5333/) && await signsNothing({ expiresEpoch: 0 }, /from the next block's epoch 5333/));
  ok("paired: an expiry at the next block's epoch builds", (await build({ expiresEpoch: 5_333 })).ok === true);
  ok("keyRecordExpiry refuses what is not a height", [-1, 1.5, Number.NaN].every((h) => { try { keyRecordExpiry(h); return false; } catch (e) { return e instanceof RangeError; } }));
  ok("a key that is not 0x and 64 lower-case hex digits is refused", (await refused({ pub32: "0x" + "20".repeat(31) })) &&
    (await refused({ pub32: "0x" + "zz".repeat(32) })) && (await refused({ pub32: KEY_RECORD_KEY_A.pub32.slice(2) })));
  ok("a fee below the Propose floor, or a fee of null, is refused", (await refused({ fee: MIN_FEE_PROPOSE - 1 })) && (await refused({ fee: null as unknown as number })));
  ok("paired: an explicit fee above the floor builds and is the fee taken", (await build({ fee: MIN_FEE_PROPOSE + 5 })).fee === MIN_FEE_PROPOSE + 5);
  ok("a coin the verifier cannot confirm signs nothing", await refused({ verify: async () => ({ ok: false, total: 0 }) }));
  // The node refuses a transaction with no outputs (src/state/utxo.rs, "no outputs"); a key record asks for none.
  const exact = { ...coin, value: MIN_FEE_PROPOSE };
  const onlyExact = await build({ utxos: [exact], verify: async () => ({ ok: true, total: MIN_FEE_PROPOSE }) });
  ok("a coin that equals the fee: refused, since no output would remain", onlyExact.ok === false && onlyExact.tx === undefined);
  const small = { txid: "0x" + "12".repeat(32), vout: 0, value: 10_000_000, confirmations: 6 };
  const two = await build({ utxos: [exact, small], verify: async (ins) => ({ ok: true, total: ins.length === 2 ? MIN_FEE_PROPOSE + 10_000_000 : MIN_FEE_PROPOSE }) });
  ok("paired: that coin and a second one build, the second selected so that change remains", two.ok === true && two.tx?.inputs.length === 2 &&
    two.tx.outputs.length === 1 && two.change === 10_000_000);
  const lying = await build({ verify: async () => ({ ok: true, total: MIN_FEE_PROPOSE }) });
  ok("a coin reported larger than its verified value, which equals the fee: refused with no outputs", lying.ok === false && /no outputs/.test(lying.error ?? ""));
  ok("maxFee is passed on: a fee above it is refused", (await build({ fee: MIN_FEE_PROPOSE + 1, maxFee: MIN_FEE_PROPOSE })).ok === false);
}

console.log("\nkeyRecordTiming, the check a wallet that assembles its own record makes before signing:");
{
  // A build that names no K (null), as every build does until a release names one; the case of a named K follows.
  const K = 160_000;
  const keyRecordTiming = (next: Parameters<typeof csdTx.keyRecordTiming>[0]) => csdTx.keyRecordTiming(next, null);
  const refuses = (next: unknown, re: RegExp) => { const t = keyRecordTiming(next as never); return t.ok === false && re.test(t.error); };
  ok("K unnamed (null): refused", refuses({ height: K, keyRecordsFrom: null }, /no height that key records count from is named/));
  ok("K at 0: refused, whatever the next height", refuses({ height: K, keyRecordsFrom: 0 }, /keyRecordsFrom is 0/) && refuses({ height: 0, keyRecordsFrom: 0 }, /keyRecordsFrom is 0/));
  ok("the tip below K (the next block K - 1 or K): refused", refuses({ height: K - 1, keyRecordsFrom: K }, /count from block 160000 and the next block is 159999/) &&
    refuses({ height: K, keyRecordsFrom: K }, /the next block is 160000: a key record signs only once the tip has reached block 160000/));
  ok("no next block, or a height or K that is not one: refused", refuses(undefined, /next.height/) && refuses({ height: -1, keyRecordsFrom: K }, /next.height/) &&
    refuses({ height: K, keyRecordsFrom: 1.5 }, /next.height/) && refuses({ height: String(K), keyRecordsFrom: K }, /next.height/));
  ok("paired: the tip at K and above, and K at 1 with the next block at 2, pass with K",
    keyRecordTiming({ height: K + 1, keyRecordsFrom: K }).ok && keyRecordTiming({ height: K + 500, keyRecordsFrom: K }).ok &&
    (keyRecordTiming({ height: 2, keyRecordsFrom: 1 }) as { keyRecordsFrom?: number }).keyRecordsFrom === 1);
  const b = KEY_RECORD_BINDING_TX;
  const built = await buildKeyRecordVerified({ pqHeight: null, pub32: KEY_RECORD_KEY_A.pub32, expiresEpoch: b.tx.app.expiresEpoch, next: { height: K - 1, keyRecordsFrom: K }, keyRecordsFrom: null,
    utxos: [{ txid: b.coin.txid, vout: b.coin.vout, value: b.coin.value, confirmations: 6 }], priv: b.oldPriv, verify: async () => ({ ok: true, total: b.coin.value }) });
  const timing = keyRecordTiming({ height: K - 1, keyRecordsFrom: K });
  ok("the builder refuses with the check's own words", built.ok === false && timing.ok === false && built.error === timing.error);
}

console.log("\nkeyRecordTiming with K named by the build:");
{
  const b = KEY_RECORD_BINDING_TX, b7 = KEY_RECORD_BINDING_TX_700, K7 = b7.keyRecordsFrom;
  const differs = /next\.keyRecordsFrom is (\d+) and this build counts key records from block 700: .* Nothing was signed\./;
  const refused = (t: { ok: boolean; error?: string }, k: number) => t.ok === false && differs.exec(t.error ?? "")?.[1] === String(k);
  ok("a node's K one below, one above or far from the build's: refused, each named",
    [K7 - 1, K7 + 1, 160_000].every((k) => refused(csdTx.keyRecordTiming({ height: 200_000, keyRecordsFrom: k }, K7), k)));
  ok("paired: the node's K equal to the build's passes with it", JSON.stringify(csdTx.keyRecordTiming({ height: K7 + 1, keyRecordsFrom: K7 }, K7)) ===
    JSON.stringify({ ok: true, keyRecordsFrom: K7, height: K7 + 1 }));
  ok("a node that names no K, or 0, is refused as before, whatever the build names",
    /no height that key records count from is named/.test((csdTx.keyRecordTiming({ height: K7 + 1, keyRecordsFrom: null }, K7) as { error?: string }).error ?? "") &&
    /keyRecordsFrom is 0, which no node names/.test((csdTx.keyRecordTiming({ height: K7 + 1, keyRecordsFrom: 0 }, K7) as { error?: string }).error ?? ""));
  ok("a build's K that is not one (0, 2^32, 1.5): refused",
    [0, 2 ** 32, 1.5].every((k) => /keyRecordsFrom must be a height from 1 to 2\^32 - 1 or null/.test((csdTx.keyRecordTiming({ height: K7 + 1, keyRecordsFrom: K7 }, k) as { error?: string }).error ?? "")));
  const coin = { txid: b.coin.txid, vout: b.coin.vout, value: b.coin.value, confirmations: 6 };
  let asked = 0;
  const kr = (keyRecordsFrom: number | null, k: number) => buildKeyRecordVerified({ pqHeight: null, pub32: KEY_RECORD_KEY_A.pub32, expiresEpoch: b.tx.app.expiresEpoch,
    next: { height: k + 1, keyRecordsFrom: k }, keyRecordsFrom, utxos: [coin], priv: b.oldPriv, verify: async () => { asked++; return { ok: true, total: b.coin.value }; } });
  const other = await kr(K7, K7 + 1);
  ok("buildKeyRecordVerified with the build's K 700 and the node's 701: refused with the check's words, no coin asked, nothing signed",
    other.ok === false && other.tx === undefined && asked === 0 && refused(other, K7 + 1));
  const same = await kr(K7, K7);
  ok("paired: the build's K 700 and the node's 700 sign WHOLE_TX_700's 279 bytes", same.ok === true && !!same.tx && hx(serialize(same.tx)) === b7.bytes);
  ok("paired: a build that names no K signs the node's 701 into the locktime", (await kr(null, K7 + 1)).tx?.locktime === K7 + 1);
  // The call shape a wallet sends gives no K: the build's own, csd-codec KEY_RECORDS_FROM, is the one checked.
  const own = KEY_RECORDS_FROM ?? K7;
  ok(`no K given: the node's K equal to the build's builds, another is refused while the build names one (KEY_RECORDS_FROM ${KEY_RECORDS_FROM})`,
    csdTx.keyRecordTiming({ height: own + 2, keyRecordsFrom: own + 1 }).ok === (KEY_RECORDS_FROM === null) &&
    (await buildKeyRecordVerified({ pub32: KEY_RECORD_KEY_A.pub32, expiresEpoch: b.tx.app.expiresEpoch, next: { height: own + 2, keyRecordsFrom: own + 1 }, utxos: [coin], priv: b.oldPriv,
      verify: async () => ({ ok: true, total: b.coin.value }) })).ok === (KEY_RECORDS_FROM === null) &&
    (await buildKeyRecordVerified({ pub32: KEY_RECORD_KEY_A.pub32, expiresEpoch: b.tx.app.expiresEpoch, next: { height: own + 1, keyRecordsFrom: own }, utxos: [coin], priv: b.oldPriv,
      verify: async () => ({ ok: true, total: b.coin.value }) })).ok === true);
}

// Every builder signs through a TxSigner. The curve signer of `priv` is the default, and its bytes are the ones the
// builders made before the callback existed: the fingerprints below (sha256d of the signed bytes) were taken from
// csd-tx before the callback (commit 964c2df) on these inputs, and an explicit curveSigner gives the same.
console.log("\nthe signer callback:");
{
  const coins: Utxo[] = [
    { txid: "0x" + "a1".repeat(32), vout: 0, value: 60_000_000, confirmations: 6 },
    { txid: "0x" + "b2".repeat(32), vout: 1, value: 50_000_000, confirmations: 6 },
  ];
  const valueOf = (pool: Utxo[], i: { txid: string; vout: number }) => pool.find((c) => c.txid === i.txid && c.vout === i.vout)!.value;
  // The verifier of the priv path, as before: values only.
  const verify = async (ins: { txid: string; vout: number }[]) => ({ ok: true, total: ins.reduce((s, i) => s + valueOf(coins, i), 0) });
  // A verifier that names each coin's owner, as csd-client verifyInputValues does; `ownerOf` gives the address a coin pays.
  const verifyOwned = (ownerOf: (i: { txid: string; vout: number }) => string, pool: Utxo[] = coins) => async (ins: { txid: string; vout: number }[]) =>
    ({ ok: true, total: ins.reduce((s, i) => s + valueOf(pool, i), 0), owners: ins.map(ownerOf) });
  const fp = (r: { tx?: Tx }) => (r.tx ? hx(sha256d(serialize(r.tx))) : "no tx");
  const outs = [{ to: RCPT, value: 70_000_000 }];
  const prop = { domain: "csd.test", payloadHash: "0x" + "ab".repeat(32), uri: "golden", expiresEpoch: 9999, fee: 25_000_000 };
  const att = { proposalId: "0x" + "cd".repeat(32), score: 7, confidence: 1_000_000, fee: 5_000_000 };
  const unsigned: Tx = { version: 1, locktime: 0, app: { type: "None" }, outputs: [{ value: 5, scriptPubkey: RCPT }],
    inputs: [{ prevTxid: coins[0]!.txid, vout: 0, scriptSig: "0x" }, { prevTxid: coins[1]!.txid, vout: 1, scriptSig: "0x" }] };
  const mine = verifyOwned(() => ME);
  // The Verified builders take priv (values only, as before) or a signer (with each coin's owner); the pure builders take
  // priv alone. Both ways give the bytes the builders made before the callback.
  const verified: [string, string, (k: SignWith, v: typeof verify) => Promise<{ ok: boolean; tx?: Tx; error?: string }>][] = [
    ["buildSendVerified", "0x6f8bbcef24a81e5822953a86e8f1b5f4c082a13a533887c705ca401ec7cc543a", (k, v) => buildSendVerified({ pqHeight: null, outputs: outs, fee: 1_000, utxos: coins, verify: v, ...k })],
    ["buildProposeVerified", "0x0a8e90306ab9d03ac36bb3cf4516db292d304aab74824c4ae0b1751f406581c9", (k, v) => buildProposeVerified({ pqHeight: null, ...prop, utxos: coins, verify: v, ...k })],
    ["buildAttestVerified", "0x74b41ce5433dbc9d275c84b2b226fb4c68995b563b2e33b86fdc864ba7546479", (k, v) => buildAttestVerified({ pqHeight: null, ...att, utxos: coins, verify: v, outputs: outs, ...k })],
  ];
  for (const [name, want, build] of verified) {
    const byPriv = await build({ priv: PRIV }, verify), bySigner = await build({ signer: curveSigner(PRIV) }, mine);
    ok(`${name}: priv signs the bytes of before the callback, and curveSigner(priv) with each coin its own the same`, byPriv.ok && fp(byPriv) === want && bySigner.ok && fp(bySigner) === want);
  }
  const pure: [string, string, (k: object) => { ok: boolean; tx?: Tx; error?: string }][] = [
    ["buildSend", "0x6f8bbcef24a81e5822953a86e8f1b5f4c082a13a533887c705ca401ec7cc543a", (k) => buildSend({ pqHeight: null, outputs: outs, fee: 1_000, utxos: coins, ...(k as { priv: string }) })],
    ["buildPropose", "0x8430e036bf830a183d670341e129f3832d7a6686f07e49bb6b9b1a85d9de28ad", (k) => buildPropose({ pqHeight: null, ...prop, utxos: coins, outputs: [{ to: RCPT, value: 10_000 }], ...(k as { priv: string }) })],
    ["buildAttest", "0x74b41ce5433dbc9d275c84b2b226fb4c68995b563b2e33b86fdc864ba7546479", (k) => buildAttest({ pqHeight: null, ...att, utxos: coins, outputs: outs, ...(k as { priv: string }) })],
  ];
  for (const [name, want, build] of pure) {
    const byPriv = build({ priv: PRIV }), bySigner = build({ signer: curveSigner(PRIV) });
    ok(`${name}: priv signs the bytes of before the callback; a signer is refused (no owner is read)`, byPriv.ok && fp(byPriv) === want &&
      bySigner.ok === false && bySigner.tx === undefined && /needs a Verified builder/.test(bySigner.error ?? ""));
  }
  ok("signTx: priv and curveSigner(priv) give the bytes of before the callback",
    fp(signTx(unsigned, PRIV)) === "0x3e7514108627fb16cac5fff489d8236cef3acb37742b9fdc2972fc319b2ead64" && fp(signTx(unsigned, curveSigner(PRIV))) === fp(signTx(unsigned, PRIV)));

  // A signer of another address: its address takes the change, its areas go on the inputs in order, and it is asked
  // once, with the digest of the transaction and the number of inputs.
  const OTHER = "0x" + "ee".repeat(20), ALIEN = "0x" + "dd".repeat(20);
  const calls: { digest: string; inputs: number }[] = [];
  const areas = ["0x01aabb", "0x02"];
  const other: TxSigner = { addr: OTHER, signInputs(digest, inputs) { calls.push({ digest, inputs }); return areas.slice(0, inputs); } };
  const others = verifyOwned(() => OTHER);
  const r = await buildSendVerified({ pqHeight: null, outputs: outs, fee: 1_000, utxos: coins, verify: others, signer: other });
  ok("a signer's own address takes the change, its areas go on the inputs in order",
    r.ok === true && r.tx?.outputs.length === 2 && r.tx.outputs[1]!.scriptPubkey === OTHER && r.tx.outputs[1]!.value === 110_000_000 - 70_000_000 - 1_000 &&
    r.tx.inputs.map((i) => i.scriptSig).join() === areas.join());
  ok("it is asked once, with sighash(tx) and the number of inputs", calls.length === 1 && calls[0]!.inputs === 2 && !!r.tx &&
    calls[0]!.digest === sighash(r.tx) && calls[0]!.digest === r.sighash && r.txid === txid(r.tx));
  ok("the node JSON carries the signer's areas", r.nodeJson?.inputs[0]!.script_sig.length === 3 && r.nodeJson.inputs[1]!.script_sig.join() === "2");

  // Every coin a signer spends pays its address, by the verifier's owners: a coin of another address (another owner, or
  // the unbound new address of the same key) is excluded and never signed for.
  {
    const asked = { n: 0 };
    const counting: TxSigner = { addr: OTHER, signInputs: (d, n) => { asked.n++; return other.signInputs(d, n); } };
    const send = (v: typeof verify, utxos: Utxo[] = coins, signer: TxSigner = counting) => buildSendVerified({ pqHeight: null, outputs: outs, fee: 1_000, utxos, verify: v, signer });
    const mixed = await send(verifyOwned((i) => (i.txid === coins[0]!.txid ? OTHER : ALIEN)));
    ok("two owners where the payment needs both coins: refused, nothing signed", mixed.ok === false && mixed.tx === undefined && asked.n === 0 &&
      /1 pay another address than the signer's/.test(mixed.error ?? ""));
    const alien = await send(verifyOwned(() => ALIEN));
    ok("every coin another address's (as a key's own new address beside the address it is bound for): refused, nothing signed",
      alien.ok === false && alien.tx === undefined && asked.n === 0);
    const big = { txid: "0x" + "c3".repeat(32), vout: 0, value: 100_000_000, confirmations: 6 };
    const pool = [big, ...coins];
    const around = await send(verifyOwned((i) => (i.txid === big.txid ? ALIEN : OTHER), pool), pool);
    ok("paired: a foreign coin listed first is excluded and the signer's own coins are spent", around.ok === true && around.tx?.inputs.length === 2 &&
      around.tx.inputs.every((i) => i.prevTxid !== big.txid) && asked.n === 1);
    const unnamed = await send(verify);
    ok("a verifier that names no owners: refused, nothing signed", unnamed.ok === false && /named no owner/.test(unnamed.error ?? "") && asked.n === 1);
    const short = await send(async (ins) => ({ ...(await others(ins)), owners: [OTHER] }));
    ok("owners not one per coin: refused", short.ok === false && /named no owner/.test(short.error ?? ""));
    const upper = await send(verifyOwned(() => OTHER.toUpperCase().replace("0X", "0x")));
    ok("paired: an owner in upper-case hex is the same address", upper.ok === true);
    const foreignKr = await buildKeyRecordVerified({ pqHeight: null, keyRecordsFrom: null, pub32: KEY_RECORD_KEY_A.pub32, next: { height: 160_001, keyRecordsFrom: 160_000 },
      utxos: coins, verify: verifyOwned(() => ALIEN), signer: counting });
    ok("a key record from another address's coins: refused, nothing signed", foreignKr.ok === false && foreignKr.tx === undefined && asked.n === 2);
    const foreignAtt = await buildAttestVerified({ pqHeight: null, ...att, utxos: coins, outputs: outs, verify: verifyOwned(() => ALIEN), signer: counting });
    ok("an attestation from another address's coins: refused, nothing signed", foreignAtt.ok === false && foreignAtt.tx === undefined && asked.n === 2);
    const ownAtt = await buildAttestVerified({ pqHeight: null, ...att, utxos: coins, outputs: outs, verify: others, signer: counting });
    ok("paired: the same attestation from the signer's own coins is signed", ownAtt.ok === true && asked.n === 3);
  }

  // The signer's address is read once: a signer whose addr changes while its coins are verified (a getter over a shared
  // account) has its change paid to the address the coins were checked against.
  {
    let current = OTHER;
    const shifting = { get addr() { return current; }, signInputs: other.signInputs } as TxSigner;
    const switching: typeof verify = async (ins) => { current = ALIEN; return others(ins); };
    const r = await buildSendVerified({ pqHeight: null, outputs: outs, fee: 1_000, utxos: coins, verify: switching, signer: shifting });
    ok("a signer whose addr changes during the verification: the change goes to the address checked", r.ok === true && r.tx?.outputs.length === 2 &&
      r.tx.outputs[1]!.scriptPubkey === OTHER);
  }

  // The options' `signer` is read once too, on every builder that reads it: options whose signer reads as the signer
  // and then as nothing (an accessor) keep the owner check of the signer that signs.
  {
    const asked = { n: 0 };
    const counting: TxSigner = { addr: OTHER, signInputs: (d, n) => { asked.n++; return other.signInputs(d, n); } };
    const once = <T extends object>(base: T): T & SignWith => {
      let reads = 0;
      return Object.defineProperty(base, "signer", { enumerable: true, get: () => (reads++ === 0 ? counting : undefined) }) as T & SignWith;
    };
    const alien = verifyOwned(() => ALIEN);
    const refused = [
      await buildSendVerified(once({ pqHeight: null, outputs: outs, fee: 1_000, utxos: coins, verify: alien })),
      await buildProposeVerified(once({ pqHeight: null, ...prop, utxos: coins, verify: alien })),
      await buildAttestVerified(once({ pqHeight: null, ...att, utxos: coins, outputs: outs, verify: alien })),
    ];
    ok("options whose signer reads once: another address's coins refused on Send, Propose and Attest, nothing signed",
      refused.every((r) => r.ok === false && r.tx === undefined && /another address than the signer's|not the signer's address/.test(r.error ?? "")) && asked.n === 0);
    const signed = [
      await buildSendVerified(once({ pqHeight: null, outputs: outs, fee: 1_000, utxos: coins, verify: others })),
      await buildProposeVerified(once({ pqHeight: null, ...prop, utxos: coins, verify: others })),
      await buildAttestVerified(once({ pqHeight: null, ...att, utxos: coins, outputs: outs, verify: others })),
    ];
    ok("paired: the same options over the signer's own coins are signed by it, the change to its address",
      signed.every((r) => r.ok === true && r.tx?.outputs.at(-1)?.scriptPubkey === OTHER) && asked.n === 3);
  }

  // Every Verified builder reads the options' signer, the signer's addr and its signInputs once each.
  {
    const reads = { signer: 0, addr: 0, signInputs: 0 };
    const counted = (): TxSigner => ({
      get addr() { reads.addr++; return OTHER; },
      get signInputs() { reads.signInputs++; return other.signInputs; },
    }) as TxSigner;
    const opts = <T extends object>(base: T): T & SignWith => {
      const s = counted();
      return Object.defineProperty(base, "signer", { enumerable: true, get: () => { reads.signer++; return s; } }) as T & SignWith;
    };
    const runs = [
      () => buildSendVerified(opts({ pqHeight: null, outputs: outs, fee: 1_000, utxos: coins, verify: others })),
      () => buildProposeVerified(opts({ pqHeight: null, ...prop, utxos: coins, verify: others })),
      () => buildAttestVerified(opts({ pqHeight: null, ...att, utxos: coins, outputs: outs, verify: others })),
      () => buildKeyRecordVerified(opts({ pqHeight: null, keyRecordsFrom: null, pub32: KEY_RECORD_KEY_A.pub32, next: { height: 160_001, keyRecordsFrom: 160_000 }, utxos: coins, verify: others })),
    ];
    const each: string[] = [];
    for (const run of runs) {
      reads.signer = 0; reads.addr = 0; reads.signInputs = 0;
      const r = await run();
      each.push(`${r.ok}:${reads.signer}${reads.addr}${reads.signInputs}`);
    }
    ok(`Send, Propose, Attest and a key record each read the options' signer, its addr and its signInputs once, and sign (${each.join(" ")})`,
      each.every((x) => x === "true:111"));
  }

  // A key record's next block is read once: the K and the height keyRecordTiming checked are the ones signed, whatever
  // a getter answers later.
  {
    const b = KEY_RECORD_BINDING_TX;
    const kr = (next: object) => buildKeyRecordVerified({ pqHeight: null, keyRecordsFrom: null, pub32: KEY_RECORD_KEY_A.pub32, next: next as { height: number; keyRecordsFrom: number },
      utxos: [{ txid: b.coin.txid, vout: b.coin.vout, value: b.coin.value, confirmations: 6 }], priv: b.oldPriv, verify: async () => ({ ok: true, total: b.coin.value }) });
    let kReads = 0;
    const kShift = await kr({ height: 701, get keyRecordsFrom() { return kReads++ < 6 ? 700 : 999; } });
    ok("next.keyRecordsFrom 700 for six reads and 999 after, next block 701: signs locktime 700", kShift.ok === true && kShift.tx?.locktime === 700);
    let hReads = 0;
    const hShift = await kr({ get height() { return hReads++ === 0 ? 701 : 10; }, keyRecordsFrom: 700 });
    ok("next.height 701 on the first read and 10 after: the expiry is the one of block 701", hShift.ok === true && hShift.tx?.locktime === 700 &&
      hShift.tx.app.type === "Propose" && hShift.tx.app.expiresEpoch === keyRecordExpiry(701));
    // The rules are those of the height checked: H 1000, next.height 1005 on the first read and 705 after, no fee: the
    // fee is computed under the rules from H.
    let pReads = 0;
    const pShift = await buildKeyRecordVerified({ keyRecordsFrom: null, pub32: KEY_RECORD_KEY_A.pub32, next: { get height() { return pReads++ === 0 ? 1_005 : 705; }, keyRecordsFrom: 700 },
      pqHeight: 1_000, utxos: [{ txid: b.coin.txid, vout: b.coin.vout, value: b.coin.value, confirmations: 6 }], priv: b.oldPriv, verify: async () => ({ ok: true, total: b.coin.value }) });
    ok(`H 1000, next.height 1005 on the first read and 705 after, no fee: the fee is the one from H, 100000 (${pShift.fee})`,
      pShift.ok === true && pShift.fee === 100_000 && pShift.tx?.locktime === 700);
  }

  // The signer's method runs with the signer as `this`: a signer that keeps its state on the instance signs.
  {
    class Held implements TxSigner {
      readonly addr = OTHER;
      private readonly held = areas;
      signInputs(_digest: string, inputs: number): readonly string[] { return this.held.slice(0, inputs); }
    }
    const r = await buildSendVerified({ pqHeight: null, outputs: outs, fee: 1_000, utxos: coins, verify: others, signer: new Held() })
      .catch((e: unknown) => ({ ok: false, error: String(e), tx: undefined }));
    ok("a signer whose method reads its own instance signs, its areas on the inputs", r.ok === true && r.tx?.inputs.map((i) => i.scriptSig).join() === areas.join());
  }

  // Refused, nothing signed: each with its paired honest path above (priv alone, or signer alone, builds).
  const refusedWith = async (k: unknown, re: RegExp) => {
    const res = await buildSendVerified({ pqHeight: null, outputs: outs, fee: 1_000, utxos: coins, verify: others, ...(k as SignWith) });
    return res.ok === false && res.tx === undefined && re.test(res.error ?? "");
  };
  ok("priv and signer together: refused", await refusedWith({ priv: PRIV, signer: other }, /priv or signer, not both/));
  ok("neither priv nor signer: refused", await refusedWith({}, /needs priv .* or signer/));
  ok("a signer whose address is not a 20-byte address: refused", await refusedWith({ signer: { ...other, addr: "0x1234" } }, /signer.addr/) &&
    await refusedWith({ signer: { ...other, addr: undefined } }, /signer.addr/));
  ok("a signer with no signInputs: refused", await refusedWith({ signer: { addr: OTHER } }, /signInputs must be a function/));
  const giving = (out: unknown): TxSigner => ({ addr: OTHER, signInputs: () => out as string[] });
  ok("a signer that returns too few areas, too many, or no array: refused",
    await refusedWith({ signer: giving(["0x02"]) }, /one 0x-hex signature area for each of the 2 inputs/) &&
    await refusedWith({ signer: giving(["0x02", "0x02", "0x02"]) }, /each of the 2 inputs/) && await refusedWith({ signer: giving("0x02") }, /each of the 2 inputs/));
  ok("a signer that returns an area that is not 0x hex of whole bytes: refused",
    await refusedWith({ signer: giving(["0x02", "02"]) }, /0x-hex/) && await refusedWith({ signer: giving(["0x02", "0x123"]) }, /0x-hex/) &&
    await refusedWith({ signer: giving(["0x02", "0xzz"]) }, /0x-hex/) && await refusedWith({ signer: giving(["0x02", 2]) }, /0x-hex/));
  const throwing: TxSigner = { addr: OTHER, signInputs: () => { throw new Error("the signature did not verify"); } };
  ok("a signer that throws: refused with its reason", await refusedWith({ signer: throwing }, /nothing was signed: the signature did not verify/));
  const notHexPool = [{ ...coins[0]!, txid: "0xzz" }, coins[1]!];
  const notHex = await buildSendVerified({ pqHeight: null, outputs: outs, fee: 1_000, utxos: notHexPool, verify: verifyOwned(() => OTHER, notHexPool), signer: other });
  ok("a coin id the codec cannot encode: refused as nothing signed, where it threw before", notHex.ok === false && notHex.tx === undefined && /nothing was signed/.test(notHex.error ?? ""));
  let threw = false;
  try { signTx(unsigned, giving(["0x02"])); } catch { threw = true; }
  ok("signTx throws on a signer's bad answer", threw);

  // The key record through the callback: where K is 700 the curve signer gives WHOLE_TX_700's 279 bytes; another
  // signer's address takes the change.
  const b = KEY_RECORD_BINDING_TX, K = KEY_RECORD_BINDING_TX_700.keyRecordsFrom;
  const krCoin = { txid: b.coin.txid, vout: b.coin.vout, value: b.coin.value, confirmations: 6 };
  const kr = (k: SignWith, owner: string) => buildKeyRecordVerified({ pqHeight: null, keyRecordsFrom: null, pub32: KEY_RECORD_KEY_A.pub32, expiresEpoch: b.tx.app.expiresEpoch, next: { height: K + 1, keyRecordsFrom: K },
    utxos: [krCoin], verify: verifyOwned(() => owner, [krCoin]), ...k });
  const viaSigner = await kr({ signer: curveSigner(b.oldPriv) }, b.author);
  ok("buildKeyRecordVerified with curveSigner: WHOLE_TX_700's 279 bytes", viaSigner.ok === true && !!viaSigner.tx && hx(serialize(viaSigner.tx)) === KEY_RECORD_BINDING_TX_700.bytes);
  const krOther = await kr({ signer: other }, OTHER);
  ok("buildKeyRecordVerified with another signer: its areas, change to its address", krOther.ok === true && krOther.tx?.inputs[0]!.scriptSig === "0x01aabb" &&
    krOther.tx.outputs.length === 1 && krOther.tx.outputs[0]!.scriptPubkey === OTHER);
  ok("buildKeyRecordVerified with priv and signer together: refused", (await kr({ priv: b.oldPriv, signer: other } as unknown as SignWith, OTHER)).ok === false);
}

// Every builder writes 0 into the locktime but the key record's, which writes K; no builder reads a `locktime` field a
// caller passes, since callers spread their own objects into the arguments. The list must name every exported
// build* function, so a new builder without a case here is red.
console.log("\nthe locktime of every builder's transaction:");
{
  const b = KEY_RECORD_BINDING_TX, K7 = KEY_RECORD_BINDING_TX_700.keyRecordsFrom, ME7 = b.author;
  const coins = [{ txid: "0x" + "71".repeat(32), vout: 0, value: 1_000_000_000, confirmations: 6 }];
  const verify = async () => ({ ok: true, total: 1_000_000_000 });
  const keyTopic = { domain: "csd.key", payloadHash: KEY_RECORD_KEY_A.commitment, uri: "slh-dsa-sha2-128s", expiresEpoch: 10_000_000, fee: MIN_FEE_PROPOSE };
  const otherTopic = { ...keyTopic, domain: "csd.test" };
  const extra = { locktime: K7 };
  const any = (f: (p: never) => unknown) => (p: object) => f(p as never) as Promise<{ ok: boolean; tx?: Tx; error?: string }> | { ok: boolean; tx?: Tx; error?: string };
  const cases: Record<string, [() => unknown, number]> = {
    buildSend: [() => any(csdTx.buildSend)({ pqHeight: null, outputs: [{ to: RCPT, value: 1_000 }], fee: 1_000, utxos: coins, priv: b.oldPriv, ...extra }), 0],
    buildSendVerified: [() => any(csdTx.buildSendVerified)({ pqHeight: null, outputs: [{ to: RCPT, value: 1_000 }], fee: 1_000, utxos: coins, verify, priv: b.oldPriv, ...extra }), 0],
    buildPropose: [() => any(csdTx.buildPropose)({ pqHeight: null, ...otherTopic, utxos: coins, priv: b.oldPriv, ...extra }), 0],
    buildProposeVerified: [() => any(csdTx.buildProposeVerified)({ pqHeight: null, ...otherTopic, utxos: coins, verify, priv: b.oldPriv, ...extra }), 0],
    buildAttest: [() => any(csdTx.buildAttest)({ pqHeight: null, proposalId: "0x" + "cd".repeat(32), score: 1, confidence: 1, fee: 5_000_000, utxos: coins, priv: b.oldPriv, ...extra }), 0],
    buildAttestVerified: [() => any(csdTx.buildAttestVerified)({ pqHeight: null, proposalId: "0x" + "cd".repeat(32), score: 1, confidence: 1, fee: 5_000_000, utxos: coins, verify, priv: b.oldPriv, ...extra }), 0],
    buildKeyRecordVerified: [() => any(csdTx.buildKeyRecordVerified)({ pqHeight: null, keyRecordsFrom: null, pub32: KEY_RECORD_KEY_A.pub32, next: { height: K7 + 1, keyRecordsFrom: K7 }, utxos: coins, verify, priv: b.oldPriv, locktime: 0 }), K7],
  };
  const exported = Object.keys(csdTx).filter((n) => n.startsWith("build")).sort();
  ok(`the cases name every exported builder (${exported.join(", ")})`, JSON.stringify(exported) === JSON.stringify(Object.keys(cases).sort()));
  for (const [name, [run, want]] of Object.entries(cases)) {
    const r = await run() as { ok: boolean; tx?: Tx; error?: string };
    ok(`${name}: builds with an extra locktime field passed, and signs locktime ${want}`, r.ok === true && r.tx?.locktime === want);
  }
  const keyTopicByPropose = await csdTx.buildProposeVerified({ pqHeight: null, ...keyTopic, utxos: coins, verify, priv: b.oldPriv, ...extra } as never) as { tx?: Tx };
  ok("a record in the key topic made with buildProposeVerified and a locktime field: refused, nothing signed",
    keyTopicByPropose.tx === undefined && /built only by buildKeyRecordVerified/.test((keyTopicByPropose as { error?: string }).error ?? ""));
  ok("paired: buildKeyRecordVerified's record from the same coin is one", ME7 === addrFromPriv(b.oldPriv) &&
    keyRecordCommitment((await csdTx.buildKeyRecordVerified({ pqHeight: null, keyRecordsFrom: null, pub32: KEY_RECORD_KEY_A.pub32, next: { height: K7 + 1, keyRecordsFrom: K7 }, utxos: coins, verify, priv: b.oldPriv })).tx!, K7) === KEY_RECORD_KEY_A.commitment);
}

// Every builder reads its options once: options whose every field (and every field of an output, a coin and the next
// block) answers one value on its first read and another after are signed as the first answers, byte for byte. The list
// must name every exported build* function.
console.log("\nevery builder reads its options once:");
{
  const b = KEY_RECORD_BINDING_TX, K7 = KEY_RECORD_BINDING_TX_700.keyRecordsFrom;
  // `first`'s value on the first read of each field, `later`'s on every read after; arrays and objects in `first` drift
  // the same way on their first read.
  const drifting = (first: unknown, later: unknown): unknown => {
    if (Array.isArray(first)) return first.map((x, i) => drifting(x, (later as unknown[])[i]));
    if (first === null || typeof first !== "object") return first;
    const o = {};
    for (const k of Object.keys(first)) {
      let reads = 0;
      const f = drifting((first as Record<string, unknown>)[k], (later as Record<string, unknown>)[k]), l = (later as Record<string, unknown>)[k];
      Object.defineProperty(o, k, { enumerable: true, get: () => (reads++ === 0 ? f : l) });
    }
    return o;
  };
  const coin = (n: number, value: number, confirmations: number) => ({ txid: "0x" + String(n).repeat(64), vout: n % 2, value, confirmations, coinbase: false });
  const money = { utxos: [coin(7, 1_000_000_000, 6)], maxFee: 100_000_000, priv: b.oldPriv };
  const moneyLater = { utxos: [coin(8, 300_000_000, 0)], maxFee: 1, priv: PRIV };
  const verify = async () => ({ ok: true, total: 1_000_000_000 }), refuse = async () => ({ ok: false, total: 0 });
  const pays = { outputs: [{ to: RCPT, value: 1_000 }] }, paysLater = { outputs: [{ to: ME, value: 2_000 }] };
  const at = { height: 10, pqHeight: null }, atLater = { height: 1_000, pqHeight: 5 };
  const record = { domain: "csd.keys", payloadHash: KEY_RECORD_KEY_A.commitment, uri: KEY_RECORD_URI, expiresEpoch: 10_000_000, fee: MIN_FEE_PROPOSE };
  const recordLater = { domain: KEY_RECORD_DOMAIN, payloadHash: KEY_RECORD_KEY_B.commitment, uri: "app:other", expiresEpoch: 9_999, fee: MIN_FEE_PROPOSE + 1 };
  const vote = { proposalId: "0x" + "cd".repeat(32), score: 1, confidence: 1, fee: 5_000_000 };
  const voteLater = { proposalId: "0x" + "ce".repeat(32), score: 2, confidence: 2, fee: 6_000_000 };
  const keyRec = { pub32: KEY_RECORD_KEY_A.pub32, expiresEpoch: keyRecordExpiry(K7 + 1), next: { height: K7 + 1, keyRecordsFrom: K7 }, pqHeight: null, keyRecordsFrom: null, fee: MIN_FEE_PROPOSE };
  const keyRecLater = { pub32: KEY_RECORD_KEY_B.pub32, expiresEpoch: keyRecordExpiry(K7 + 1) + 1, next: { height: K7 + 41, keyRecordsFrom: K7 + 40 }, pqHeight: K7, keyRecordsFrom: K7 + 40, fee: MIN_FEE_PROPOSE + 1 };
  type Run = (p: never) => unknown;
  const cases: Record<string, [Run, object, object]> = {
    buildSend: [csdTx.buildSend, { ...pays, fee: 1_000, ...money, ...at }, { ...paysLater, fee: 2_000, ...moneyLater, ...atLater }],
    buildSendVerified: [csdTx.buildSendVerified, { ...pays, fee: 1_000, ...money, verify, ...at }, { ...paysLater, fee: 2_000, ...moneyLater, verify: refuse, ...atLater }],
    buildPropose: [csdTx.buildPropose, { ...record, ...pays, ...money, ...at }, { ...recordLater, ...paysLater, ...moneyLater, ...atLater }],
    buildProposeVerified: [csdTx.buildProposeVerified, { ...record, ...pays, ...money, verify, ...at }, { ...recordLater, ...paysLater, ...moneyLater, verify: refuse, ...atLater }],
    buildAttest: [csdTx.buildAttest, { ...vote, ...pays, ...money, ...at }, { ...voteLater, ...paysLater, ...moneyLater, ...atLater }],
    buildAttestVerified: [csdTx.buildAttestVerified, { ...vote, ...pays, ...money, verify, ...at }, { ...voteLater, ...paysLater, ...moneyLater, verify: refuse, ...atLater }],
    buildKeyRecordVerified: [csdTx.buildKeyRecordVerified, { ...keyRec, ...money, verify }, { ...keyRecLater, ...moneyLater, verify: refuse }],
  };
  const exported = Object.keys(csdTx).filter((n) => n.startsWith("build")).sort();
  ok(`the cases name every exported builder (${exported.join(", ")})`, JSON.stringify(exported) === JSON.stringify(Object.keys(cases).sort()));
  type Res = { ok: boolean; tx?: Tx; error?: string };
  const bytes = (r: Res) => (r.ok && r.tx ? hx(serialize(r.tx)) : `refused: ${r.error}`);
  for (const [name, [run, first, later]] of Object.entries(cases)) {
    const plain = await (run(first as never) as Res | Promise<Res>);
    let drifted: Res;
    try { drifted = await (run(drifting(first, later) as never) as Res | Promise<Res>); } catch (e) { drifted = { ok: false, error: `threw ${String(e)}` }; }
    ok(`${name}: options that answer otherwise after the first read sign the first answers (${bytes(drifted) === bytes(plain) ? "the same bytes" : bytes(drifted).slice(0, 100)})`,
      plain.ok === true && bytes(drifted) === bytes(plain));
  }
}

// An `outputs` that is not an array gets the answer it got before the builders took a snapshot: a refusal, a build, or
// for an object that is not iterable, a TypeError from buildPropose.
console.log("\nan outputs that is not an array:");
{
  const coins = [{ txid: "0x" + "71".repeat(32), vout: 0, value: 1_000_000_000, confirmations: 6 }];
  const answer = (f: () => { ok: boolean; txid?: string; error?: string }) => {
    try { const r = f(); return r.ok ? `ok ${r.txid}` : `refused: ${r.error}`; } catch (e) { return `threw ${(e as Error).constructor.name}: ${(e as Error).message}`; }
  };
  const send = (outputs: unknown) => answer(() => buildSend({ pqHeight: null, outputs: outputs as never, fee: 1_000, utxos: coins, priv: PRIV }));
  const propose = (outputs: unknown) => answer(() => buildPropose({ pqHeight: null, domain: "app:topic", payloadHash: "0x" + "ab".repeat(32), uri: "u", expiresEpoch: 9999,
    fee: MIN_FEE_PROPOSE, utxos: coins, priv: PRIV, ...(outputs === undefined ? {} : { outputs: outputs as never }) }));
  const asBefore: [string, string, string][] = [
    ["buildSend {}", send({}), "refused: at least one output required"],
    ["buildSend \"abc\"", send("abc"), "refused: each send amount must be positive"],
    ["buildSend \"\"", send(""), "refused: at least one output required"],
    ["buildPropose {}", propose({}).replace(/^(threw TypeError): .* (is not iterable)$/, "$1 $2"), "threw TypeError is not iterable"],
    ["buildPropose \"abc\"", propose("abc"), "refused: each value output must be positive"],
    ["buildPropose \"\"", propose(""), propose(undefined)],
  ];
  for (const [name, got, want] of asBefore) ok(`${name}: ${want}`, got === want);
  ok("paired: buildPropose with no outputs builds", propose(undefined).startsWith("ok "));
}

// signTx signs the transaction it is handed, locktime included: a caller's own whole transaction.
console.log("\nsignTx over a caller's whole transaction:");
{
  const b7 = KEY_RECORD_BINDING_TX_700;
  const signed = signTx(strippedTx(b7.tx as Tx), b7.oldPriv);
  ok("raw signTx keeps a locktime of 700: section 3 where K is 700, WHOLE_TX_700 byte for byte", signed.tx.locktime === 700 && hx(serialize(signed.tx)) === b7.bytes);
  const area = parseScriptSig(signed.tx.inputs[0]!.scriptSig)!;
  ok("its signature verifies over that transaction's digest", verifyDigest(area.sig64, area.pub33, sighash(signed.tx)));
  ok("the same signature over the body with locktime 0 does not verify", !verifyDigest(area.sig64, area.pub33, sighash({ ...signed.tx, locktime: 0 })));
}

console.log(`\n${fail === 0 ? "ALL PASS" : "FAILURES"}: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
