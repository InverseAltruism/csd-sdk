// @inversealtruism/csd-tx: builder + coin-selection conformance + adversarial guards.
import { selectInputs, buildSend, buildSendVerified, buildPropose, buildAttest, buildProposeVerified, buildAttestVerified, buildKeyRecordVerified, keyRecordTiming, keyRecordExpiry, KEY_RECORD_EXPIRY_EPOCHS, txToNodeJson, type Utxo } from "../src/index.js";
import { txid, sighash, serialize, hx, strippedTx, MIN_FEE_PROPOSE } from "@inversealtruism/csd-codec";
import { KEY_RECORD_BINDING_TX, KEY_RECORD_KEY_A } from "@inversealtruism/csd-vectors";
import { addrFromPriv, verifyDigest } from "@inversealtruism/csd-crypto";

let pass = 0, fail = 0;
const ok = (n: string, c: boolean) => { c ? pass++ : fail++; console.log(`  ${c ? "✅" : "❌"} ${n}`); };

const PRIV = "0x" + "11".repeat(32);
const ME = addrFromPriv(PRIV);
const RCPT = "0x" + "cc".repeat(20);
const utxo = (value: number, conf = 6, coinbase = false, i = 0) => ({ txid: "0x" + (i + 1).toString(16).padStart(64, "0"), vout: 0, value, confirmations: conf, coinbase });

console.log("coin selection (hardened):");
ok("selects largest-first to cover need", selectInputs([utxo(100, 6, false, 0), utxo(500, 6, false, 1)], 400)?.total === 500);
ok("returns null when insufficient", selectInputs([utxo(100)], 400) === null);
ok("ignores unconfirmed (confirmations<1)", selectInputs([utxo(1000, 0)], 100) === null);
ok("ignores missing-confirmations coin", selectInputs([{ txid: "0x" + "ab".repeat(32), vout: 0, value: 1000 }], 100) === null);
ok("dedupes the same outpoint", selectInputs([utxo(100, 6, false, 0), utxo(100, 6, false, 0)], 150) === null);
ok("rejects unsafe-magnitude value", selectInputs([{ ...utxo(0), value: Number.MAX_SAFE_INTEGER + 4 }], 1) === null);
ok("prefers non-coinbase, falls back to coinbase", selectInputs([utxo(1000, 6, true, 9)], 100)?.total === 1000);

console.log("\nselectInputs `exclude` (0.1.16 upstream of the wallet's ghost-coin skip; mirrors cairn-wallet/test/selectinputs-parity.ts):");
{
  const key = (u: { txid: string; vout: number }) => `${u.txid.toLowerCase()}:${u.vout}`;
  const best = utxo(900, 6, false, 9), other = utxo(800, 6, false, 1); // best's txid ends …0a (carries a hex letter)
  ok("an excluded outpoint is never selected, even as the best coin", selectInputs([best, other], 700, new Set([key(best)]))?.inputs[0]?.txid === other.txid);
  ok("exclusion can exhaust the pool → null", selectInputs([best], 100, new Set([key(best)])) === null);
  ok("exclude key is case-sensitive by contract: an UPPERCASE-txid key excludes NOTHING (the caller must lowercase)", selectInputs([best, other], 700, new Set([`0x${best.txid.slice(2).toUpperCase()}:${best.vout}`]))?.inputs[0]?.txid === best.txid);
  ok("2-arg call behavior unchanged (no exclude → best coin picked)", selectInputs([best, other], 700)?.inputs[0]?.txid === best.txid);
}

console.log("\nbuildSend:");
const send = buildSend({ outputs: [{ to: RCPT, value: 100 }], fee: 10, utxos: [utxo(1000)], priv: PRIV });
ok("buildSend ok", send.ok === true);
ok("change returns to sender", send.tx!.outputs.some((o) => o.scriptPubkey === ME && Number(o.value) === 890));
ok("recipient paid exactly", send.tx!.outputs.some((o) => o.scriptPubkey === RCPT && Number(o.value) === 100));
ok("value conserved: inputs == outputs + fee", Number(send.inTotal) === send.tx!.outputs.reduce((s, o) => s + Number(o.value), 0) + Number(send.fee));
ok("signed tx verifies against the sighash", (() => { const sh = sighash({ ...send.tx!, inputs: send.tx!.inputs.map((i) => ({ ...i, scriptSig: "0x" })) } as any); const ss = send.tx!.inputs[0]!.scriptSig.slice(2); const sig = "0x" + ss.slice(2, 2 + 128); const pub = "0x" + ss.slice(2 + 128 + 2); return verifyDigest(sig, pub, sh); })());
ok("txid recomputes", send.txid === txid(send.tx!));
ok("rejects a bad recipient", buildSend({ outputs: [{ to: "0xnothex", value: 1 }], fee: 1, utxos: [utxo(1000)], priv: PRIV }).ok === false);
ok("rejects insufficient balance", buildSend({ outputs: [{ to: RCPT, value: 10_000 }], fee: 1, utxos: [utxo(100)], priv: PRIV }).ok === false);
// node mempool requires feerate_ppm = fee*1e6/bytes ≥ 1; fee:0 builds a tx the node bounces
ok("rejects fee:0 (below the node feerate floor; was a silent build-success/broadcast-fail)", buildSend({ outputs: [{ to: RCPT, value: 100 }], fee: 0, utxos: [utxo(1000)], priv: PRIV }).ok === false);
ok("accepts fee:1 (a sub-MB tx needs only 1 base unit to clear the feerate floor)", buildSend({ outputs: [{ to: RCPT, value: 100 }], fee: 1, utxos: [utxo(1000)], priv: PRIV }).ok === true);

console.log("\nbuildPropose / buildAttest:");
const prop = buildPropose({ domain: "csd:test", payloadHash: "0x" + "ab".repeat(32), uri: "cairn:v1:abcdef", expiresEpoch: 9999, fee: MIN_FEE_PROPOSE, utxos: [utxo(MIN_FEE_PROPOSE * 2)], priv: PRIV });
ok("buildPropose ok + app=Propose", prop.ok && prop.tx!.app.type === "Propose");
ok("propose rejects sub-minimum fee", buildPropose({ domain: "d", payloadHash: "0x" + "ab".repeat(32), uri: "u", expiresEpoch: 1, fee: 1, utxos: [utxo(1e8)], priv: PRIV }).ok === false);
const att = buildAttest({ proposalId: "0x" + "cd".repeat(32), score: 80, confidence: 60, fee: 5_000_000, utxos: [utxo(1e7)], priv: PRIV });
ok("buildAttest ok + app=Attest", att.ok && att.tx!.app.type === "Attest");
ok("buildAttest accepts the CONF_TOKEN_FILL marker confidence=1_000_000", buildAttest({ proposalId: "0x" + "cd".repeat(32), score: 100, confidence: 1_000_000, fee: 5_000_000, utxos: [utxo(1e7)], priv: PRIV }).ok === true);
ok("buildAttest REJECTS score ≥ 2^32 (no silent >>>0 wrap)", buildAttest({ proposalId: "0x" + "cd".repeat(32), score: 4294967296, confidence: 0, fee: 5_000_000, utxos: [utxo(1e7)], priv: PRIV }).ok === false);
ok("buildAttest REJECTS a negative confidence", buildAttest({ proposalId: "0x" + "cd".repeat(32), score: 0, confidence: -1, fee: 5_000_000, utxos: [utxo(1e7)], priv: PRIV }).ok === false);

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
  const dvp = buildAttest({ proposalId: "0x" + "cd".repeat(32), score: 100, confidence: 100, fee: 5_000_000,
    outputs: [{ to: RCPT, value: 40_000_000 }], utxos: [utxo(2e8)], priv: PRIV });
  ok("attest+payment builds (atomic DvP shape)", dvp.ok === true);
  ok("payment output present with exact value", dvp.tx!.outputs.some((o) => o.value === 40_000_000 && String(o.scriptPubkey).toLowerCase() === RCPT.toLowerCase()));
  ok("change returns to sender", dvp.tx!.outputs.some((o) => String(o.scriptPubkey).toLowerCase() === addrFromPriv(PRIV).toLowerCase()));
  const bad = buildAttest({ proposalId: "0x" + "cd".repeat(32), score: 100, confidence: 100, fee: 5_000_000,
    outputs: [{ to: RCPT, value: 0 }], utxos: [utxo(2e8)], priv: PRIV });
  ok("zero-value output refused", bad.ok === false);
  const dvpP = buildPropose({ domain: "cairnx:v1", payloadHash: "0x" + "ab".repeat(32), uri: "u", expiresEpoch: 10,
    fee: 25_000_000, outputs: [{ to: RCPT, value: 100_000_000 }], utxos: [utxo(3e8)], priv: PRIV });
  ok("propose+fee-output builds (fee-bearing record shape)", dvpP.ok === true && dvpP.tx!.outputs.some((o) => o.value === 100_000_000));
}

console.log("\nmax-fee backstop (UTXO-VALUE-1: no silent fund-burn via absurd fee):");
{
  // honest fees pass: a tiny transfer fee, and a fee-only Propose at its 0.25 CSD floor.
  ok("normal transfer fee passes the backstop", buildSend({ outputs: [{ to: RCPT, value: 100 }], fee: 10, utxos: [utxo(1e9)], priv: PRIV }).ok === true);
  ok("Propose at the 0.25 CSD floor passes (under the 1 CSD abs cap)", buildPropose({ domain: "d", payloadHash: "0x" + "ab".repeat(32), uri: "u", expiresEpoch: 1, fee: MIN_FEE_PROPOSE, utxos: [utxo(1e9)], priv: PRIV }).ok === true);
  // ATTACK: a hostile RPC under-reports the input → the wrapper assembles a tx whose fee swallows
  // almost the whole input (change collapsed). Simulate by requesting an absurd fee on a small input.
  const burn = buildSend({ outputs: [{ to: RCPT, value: 100 }], fee: 990_000_000, utxos: [utxo(1_000_000_100)], priv: PRIV });
  ok("REFUSES an absurd fee that would burn ~all of the input (collapsed change)", burn.ok === false && /max-fee backstop/.test(String(burn.error)));
  // the backstop is both-conditions: a fee above 1 CSD but well within 10% of a large input is fine.
  ok("a 1+ CSD fee on a large input (≤10%) still passes", buildSend({ outputs: [{ to: RCPT, value: 100 }], fee: 200_000_000, utxos: [utxo(5_000_000_000)], priv: PRIV }).ok === true);
  // explicit override: a caller can deliberately authorize a higher fee.
  ok("maxFee override lets a deliberate high fee through", buildSend({ outputs: [{ to: RCPT, value: 100 }], fee: 990_000_000, utxos: [utxo(1_000_000_100)], priv: PRIV, maxFee: 1_000_000_000 }).ok === true);
  ok("a too-low maxFee can also tighten the cap (rejects an otherwise-fine fee)", buildSend({ outputs: [{ to: RCPT, value: 100 }], fee: 200_000_000, utxos: [utxo(5_000_000_000)], priv: PRIV, maxFee: 50_000_000 }).ok === false);
  // an attest's weight IS the user's deliberate stake; never blocked by the default backstop.
  ok("attest weight (its fee) is honored even above the abs cap", buildAttest({ proposalId: "0x" + "cd".repeat(32), score: 1, confidence: 1, fee: 300_000_000, utxos: [utxo(5e9)], priv: PRIV }).ok === true);
  ok("REFUSES a negative maxFee (range-guarded)", buildSend({ outputs: [{ to: RCPT, value: 100 }], fee: 10, utxos: [utxo(1e9)], priv: PRIV, maxFee: -1 }).ok === false);
}

console.log("\nL4: hostile-RPC confirmations (NaN/Infinity bypass):");
const bad = (c: unknown) => ({ txid: "0x" + "ab".repeat(32), vout: 0, value: 1000, confirmations: c as number });
ok("L4: NaN confirmations is REJECTED (NaN<1 is false)", selectInputs([bad(NaN)], 100) === null);
ok("L4: Infinity confirmations is REJECTED", selectInputs([bad(Infinity)], 100) === null);
ok("L4: string 'abc' confirmations (→NaN) is REJECTED", selectInputs([bad("abc")], 100) === null);
ok("L4: a real 6-conf coin is still accepted", selectInputs([bad(6)], 100)?.total === 1000);

console.log("\nH2: buildSendVerified (UTXO-VALUE-1 implicit-fee-burn cure):");
{
  const RCPT2 = "0x" + "cc".repeat(20);
  const u = (value: number) => ({ txid: "0x" + "ab".repeat(32), vout: 0, value, confirmations: 6, coinbase: false });
  // under-reported input: reported 1_000_000_100, REAL 5_000_000_000. Pure buildSend would compute change
  // from the reported value and burn the difference; buildSendVerified uses the VERIFIED total.
  const vr = await buildSendVerified({ outputs: [{ to: RCPT2, value: 100 }], fee: 10_000_000, utxos: [u(1_000_000_100)], priv: PRIV, verify: async () => ({ ok: true, total: 5_000_000_000 }) });
  ok("computes change from the VERIFIED total (no burn)", vr.ok === true && vr.inTotal === 5_000_000_000 && vr.change === 5_000_000_000 - 100 - 10_000_000);
  // fail-closed when verification fails
  const vf = await buildSendVerified({ outputs: [{ to: RCPT2, value: 100 }], fee: 10_000_000, utxos: [u(1_000_000_000)], priv: PRIV, verify: async () => ({ ok: false, total: 0 }) });
  ok("FAILS CLOSED when input verification fails (signs nothing)", vf.ok === false && vf.txid === undefined);
  // fail-closed when verify throws
  const vt = await buildSendVerified({ outputs: [{ to: RCPT2, value: 100 }], fee: 10_000_000, utxos: [u(1_000_000_000)], priv: PRIV, verify: async () => { throw new Error("rpc down"); } });
  ok("fails closed when verify throws", vt.ok === false);
  // over-reported input: reported 5e9 passes selection, but verified is only 50 → abort (no malformed tx)
  const vo = await buildSendVerified({ outputs: [{ to: RCPT2, value: 1_000_000_000 }], fee: 10_000_000, utxos: [u(5_000_000_000)], priv: PRIV, verify: async () => ({ ok: true, total: 50 }) });
  ok("aborts when the VERIFIED total is short (over-reported input)", vo.ok === false && /insufficient/.test(String(vo.error)));
  // honest case: verify confirms the reported value → same result as buildSend
  const vh = await buildSendVerified({ outputs: [{ to: RCPT2, value: 100 }], fee: 10_000_000, utxos: [u(5_000_000_000)], priv: PRIV, verify: async () => ({ ok: true, total: 5_000_000_000 }) });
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
  const r = await buildSendVerified({ outputs: [{ to: RCPT, value: 100 }], fee: 10_000_000, utxos: [poison, good], priv: PRIV, verify });
  ok("a poison coin is EXCLUDED and the spend still builds (not bricked)", r.ok === true && calls >= 2);
  ok("the good coin funded it (verified total excludes the poison)", r.ok === true && r.inTotal === 2_000_000_000);
  // bounded, NON-VACUOUS: FOUR coins each large enough that selection can never fail,
  // so the ROUND CAP is the only exit. Assert exactly MAX_SELECT_ROUNDS verify calls + the cap's
  // message (the old 2-UTXO version exited via selection failure and passed pre-fix with n===1).
  let n = 0;
  const coins = [0, 1, 2, 3].map((i) => ({ txid: "0x" + String(i).padStart(2, "0").repeat(32), vout: 0, value: 5_000_000_000, confirmations: 6, coinbase: false }));
  const rb = await buildSendVerified({ outputs: [{ to: RCPT, value: 100 }], fee: 10_000_000, utxos: coins, priv: PRIV, verify: async (inp) => { n++; return { ok: false as const, total: 0, badInput: inp[0]! }; } });
  ok("bounded: always-bad inputs fail closed at EXACTLY MAX_SELECT_ROUNDS (the cap, not selection failure)", rb.ok === false && n === 3 && /could not verify/.test(String(rb.error)));
  // the exclusion-aware shortfall message: a remainder shortfall after exclusions must
  // say WHY: a bare "insufficient confirmed balance" contradicts the user's displayed balance.
  const dust = { txid: "0x" + "dd".repeat(32), vout: 0, value: 100, confirmations: 6, coinbase: false };
  const rs = await buildSendVerified({ outputs: [{ to: RCPT, value: 100 }], fee: 10_000_000, utxos: [poison, dust], priv: PRIV, verify: async (inp) => inp.some((i) => i.txid.toLowerCase() === poison.txid.toLowerCase()) ? { ok: false as const, total: 0, badInput: { txid: poison.txid, vout: poison.vout } } : { ok: true as const, total: (inp as Utxo[]).reduce((a, i) => a + i.value, 0) } });
  ok("a short remainder after exclusion says WHY (verifiable, not confirmed)", rs.ok === false && /insufficient verifiable balance/.test(String(rs.error)) && /1 coin/.test(String(rs.error)));
}

console.log("\nF9-C: buildProposeVerified / buildAttestVerified (money-out board-post builders fail-closed):");
{
  const u = (value: number) => ({ txid: "0x" + "ab".repeat(32), vout: 0, value, confirmations: 6, coinbase: false });
  const PH = "0x" + "ab".repeat(32), PID = "0x" + "cd".repeat(32);
  // honest verify → builds a Propose, change computed from the VERIFIED (higher) total → surplus not burned.
  const pv = await buildProposeVerified({ domain: "csd:board", payloadHash: PH, uri: "cairn:v1:abc", expiresEpoch: 9999, fee: MIN_FEE_PROPOSE, utxos: [u(1_000_000_100)], priv: PRIV, verify: async () => ({ ok: true, total: 5_000_000_000 }) });
  ok("buildProposeVerified honest → ok + app=Propose", pv.ok === true && pv.tx!.app.type === "Propose");
  ok("buildProposeVerified change from the VERIFIED total (no burn)", pv.inTotal === 5_000_000_000 && pv.change === 5_000_000_000 - MIN_FEE_PROPOSE);
  // fail-closed: verify {ok:false} → signs nothing (an under-reporting RPC can't trick a burn through).
  const pf = await buildProposeVerified({ domain: "d", payloadHash: PH, uri: "u", expiresEpoch: 1, fee: MIN_FEE_PROPOSE, utxos: [u(1_000_000_000)], priv: PRIV, verify: async () => ({ ok: false, total: 0 }) });
  ok("buildProposeVerified FAILS CLOSED when verify !ok (signs nothing)", pf.ok === false && pf.txid === undefined && !pf.nodeJson);
  const pt = await buildProposeVerified({ domain: "d", payloadHash: PH, uri: "u", expiresEpoch: 1, fee: MIN_FEE_PROPOSE, utxos: [u(1_000_000_000)], priv: PRIV, verify: async () => { throw new Error("rpc lied"); } });
  ok("buildProposeVerified fails closed when verify throws", pt.ok === false && !pt.nodeJson);
  ok("buildProposeVerified rejects sub-minimum fee (fee-floor twin)", (await buildProposeVerified({ domain: "d", payloadHash: PH, uri: "u", expiresEpoch: 1, fee: 1, utxos: [u(1e9)], priv: PRIV, verify: async () => ({ ok: true, total: 1e9 }) })).ok === false);

  const av = await buildAttestVerified({ proposalId: PID, score: 80, confidence: 60, fee: 5_000_000, utxos: [u(1_000_000_100)], priv: PRIV, verify: async () => ({ ok: true, total: 5_000_000_000 }) });
  ok("buildAttestVerified honest → ok + app=Attest + change from verified total", av.ok === true && av.tx!.app.type === "Attest" && av.inTotal === 5_000_000_000);
  const af = await buildAttestVerified({ proposalId: PID, score: 80, confidence: 60, fee: 5_000_000, utxos: [u(1_000_000_000)], priv: PRIV, verify: async () => ({ ok: false, total: 0 }) });
  ok("buildAttestVerified FAILS CLOSED when verify !ok (signs nothing)", af.ok === false && af.txid === undefined && !af.nodeJson);
  ok("buildAttestVerified rejects sub-minimum fee (fee-floor twin)", (await buildAttestVerified({ proposalId: PID, score: 1, confidence: 1, fee: 1, utxos: [u(1e9)], priv: PRIV, verify: async () => ({ ok: true, total: 1e9 }) })).ok === false);
  ok("buildAttestVerified honors the CONF_TOKEN_FILL marker confidence=1_000_000", (await buildAttestVerified({ proposalId: PID, score: 100, confidence: 1_000_000, fee: 5_000_000, utxos: [u(1e8)], priv: PRIV, verify: async () => ({ ok: true, total: 1e8 }) })).ok === true);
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
  const over = buildSend({ outputs: many, fee: 1_000_000, utxos: [u(5_000_000_000)], priv: PRIV });
  ok("outputs cap: 512 recipients + change (513 outputs) -> refused, cap named", over.ok === false && /MAX_TX_OUTPUTS/.test(String(over.error)));
  // boundary accepted: 511 recipients + change = 512 exactly
  const at = buildSend({ outputs: many.slice(0, 511), fee: 1_000_000, utxos: [u(5_000_000_000)], priv: PRIV });
  ok("outputs cap boundary: 511 recipients + change (512 outputs) still builds", at.ok === true && at.tx!.outputs.length === 512);
  // domain cap (UTF-8 BYTES, not code points: a 2-byte char at the boundary must count as 2)
  const dOver = buildPropose({ domain: "d".repeat(129), payloadHash: PH, uri: "u", expiresEpoch: 1, fee: MIN_FEE_PROPOSE, utxos: [u(5_000_000_000)], priv: PRIV });
  ok("domain cap: 129 bytes -> refused, cap named", dOver.ok === false && /MAX_DOMAIN_BYTES/.test(String(dOver.error)));
  const dUtf8 = buildPropose({ domain: "d".repeat(127) + "é", payloadHash: PH, uri: "u", expiresEpoch: 1, fee: MIN_FEE_PROPOSE, utxos: [u(5_000_000_000)], priv: PRIV });
  ok("domain cap counts UTF-8 BYTES: 127 ascii + 1 two-byte char (129 bytes) -> refused", dUtf8.ok === false && /MAX_DOMAIN_BYTES/.test(String(dUtf8.error)));
  const dAt = buildPropose({ domain: "d".repeat(128), payloadHash: PH, uri: "u", expiresEpoch: 1, fee: MIN_FEE_PROPOSE, utxos: [u(5_000_000_000)], priv: PRIV });
  ok("domain cap boundary: exactly 128 bytes still builds", dAt.ok === true);
  // uri cap
  const uOver = buildPropose({ domain: "d", payloadHash: PH, uri: "u".repeat(513), expiresEpoch: 1, fee: MIN_FEE_PROPOSE, utxos: [u(5_000_000_000)], priv: PRIV });
  ok("uri cap: 513 bytes -> refused, cap named", uOver.ok === false && /MAX_URI_BYTES/.test(String(uOver.error)));
  const uAt = buildPropose({ domain: "d", payloadHash: PH, uri: "u".repeat(512), expiresEpoch: 1, fee: MIN_FEE_PROPOSE, utxos: [u(5_000_000_000)], priv: PRIV });
  ok("uri cap boundary: exactly 512 bytes still builds", uAt.ok === true);
  // the verified builder inherits the same caps (single validation home)
  const pvOver = await buildProposeVerified({ domain: "d".repeat(129), payloadHash: PH, uri: "u", expiresEpoch: 1, fee: MIN_FEE_PROPOSE, utxos: [u(5_000_000_000)], priv: PRIV, verify: async () => ({ ok: true, total: 5_000_000_000 }) });
  ok("buildProposeVerified inherits the domain cap", pvOver.ok === false && /MAX_DOMAIN_BYTES/.test(String(pvOver.error)));
}

// The key record of the node's post-quantum rule: from the frozen set's coin and key A the builder signs the frozen
// 279-byte binding transaction byte for byte (a Propose in csd.key, change to the signer's own address, fee 0.25 CSD).
console.log("\nbuildKeyRecordVerified:");
{
  const b = KEY_RECORD_BINDING_TX, K = 160_000;
  const coin = { txid: b.coin.txid, vout: b.coin.vout, value: b.coin.value, confirmations: 6 };
  const verify = async () => ({ ok: true, total: b.coin.value });
  const base = { pub32: KEY_RECORD_KEY_A.pub32, expiresEpoch: b.tx.app.expiresEpoch, next: { height: K, keyRecordsFrom: K }, utxos: [coin], priv: b.oldPriv, verify };
  const build = (p: Partial<Parameters<typeof buildKeyRecordVerified>[0]>) => buildKeyRecordVerified({ ...base, ...p });
  const r = await build({});
  ok("with the next block at K it builds", r.ok === true && r.fee === b.fee && r.change === b.coin.value - b.fee);
  ok("the signed transaction is the frozen 279 bytes", !!r.tx && hx(serialize(r.tx)) === b.bytes && serialize(r.tx).length === 279);
  ok("its txid, digest, stripped bytes and signature area are the frozen ones", !!r.tx && r.txid === b.txid && r.sighash === b.sighash &&
    hx(serialize(strippedTx(r.tx))) === b.strippedBytes && r.tx.inputs[0]!.scriptSig === b.scriptSig);
  ok("change goes to the signer's own address, the record's author", r.tx?.outputs.length === 1 && r.tx.outputs[0]!.scriptPubkey === b.author);
  ok("above K it builds the same bytes", hx(serialize((await build({ next: { height: K + 500, keyRecordsFrom: K } })).tx!)) === b.bytes);
  const signsNothing = async (p: Partial<Parameters<typeof buildKeyRecordVerified>[0]>, re: RegExp) => {
    let signed = false;
    const res = await build({ ...p, verify: async () => { signed = true; return verify(); } });
    return res.ok === false && res.tx === undefined && re.test(res.error ?? "") && !signed;
  };
  ok("the next block below K: refused, nothing signed, before any coin is verified",
    await signsNothing({ next: { height: K - 1, keyRecordsFrom: K } }, /count from block 160000 and the next block is 159999: a record made now would bind nothing/));
  ok("K unnamed: refused, nothing signed", await signsNothing({ next: { height: K, keyRecordsFrom: null } }, /no height that key records count from is named/));
  ok("K at 0 (an unnamed K read as a number): refused, nothing signed, at any next height",
    await signsNothing({ next: { height: K, keyRecordsFrom: 0 } }, /keyRecordsFrom is 0/) && await signsNothing({ next: { height: 0, keyRecordsFrom: 0 } }, /keyRecordsFrom is 0/));
  ok("paired: K at 1 with the next block at 1 builds", (await build({ next: { height: 1, keyRecordsFrom: 1 } })).ok === true);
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
  const K = 160_000;
  const refuses = (next: unknown, re: RegExp) => { const t = keyRecordTiming(next as never); return t.ok === false && re.test(t.error); };
  ok("K unnamed (null): refused", refuses({ height: K, keyRecordsFrom: null }, /no height that key records count from is named/));
  ok("K at 0: refused, whatever the next height", refuses({ height: K, keyRecordsFrom: 0 }, /keyRecordsFrom is 0/) && refuses({ height: 0, keyRecordsFrom: 0 }, /keyRecordsFrom is 0/));
  ok("the next block one below K: refused", refuses({ height: K - 1, keyRecordsFrom: K }, /count from block 160000 and the next block is 159999/));
  ok("no next block, or a height or K that is not one: refused", refuses(undefined, /next.height/) && refuses({ height: -1, keyRecordsFrom: K }, /next.height/) &&
    refuses({ height: K, keyRecordsFrom: 1.5 }, /next.height/) && refuses({ height: String(K), keyRecordsFrom: K }, /next.height/));
  ok("paired: the next block at K, above K, and K at 1 with the next block at 1 pass",
    keyRecordTiming({ height: K, keyRecordsFrom: K }).ok && keyRecordTiming({ height: K + 500, keyRecordsFrom: K }).ok && keyRecordTiming({ height: 1, keyRecordsFrom: 1 }).ok);
  const b = KEY_RECORD_BINDING_TX;
  const built = await buildKeyRecordVerified({ pub32: KEY_RECORD_KEY_A.pub32, expiresEpoch: b.tx.app.expiresEpoch, next: { height: K - 1, keyRecordsFrom: K },
    utxos: [{ txid: b.coin.txid, vout: b.coin.vout, value: b.coin.value, confirmations: 6 }], priv: b.oldPriv, verify: async () => ({ ok: true, total: b.coin.value }) });
  const timing = keyRecordTiming({ height: K - 1, keyRecordsFrom: K });
  ok("the builder refuses with the check's own words", built.ok === false && timing.ok === false && built.error === timing.error);
}

console.log(`\n${fail === 0 ? "ALL PASS" : "FAILURES"}: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
