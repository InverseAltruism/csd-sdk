// csd-tx under the rules from H, the fork height: every new rule judged by the height of the block a transaction is
// built for, with H passed as `pqHeight` (csd-codec PQ_HEIGHT stays null). Upstream f4a47b3: the output floor
// src/state/utxo.rs:803-809, the fee floor 1117-1128, the reward wait 965-970, a node's default price
// src/net/mempool.rs:40-41.
import { selectInputs, buildSend, buildSendVerified, buildPropose, buildAttest, buildProposeVerified, buildAttestVerified, buildKeyRecordVerified, LEAST_CHANGE, type Utxo, type BuildResult } from "../src/index.js";
import { serialize, MIN_FEE_PROPOSE, MIN_FEE_ATTEST, MIN_OUTPUT_VALUE, MIN_FEE_TX, COINBASE_MATURITY, DEFAULT_MIN_FEE_TX, rulesFeeFloor, nodeFeeFloor } from "@inversealtruism/csd-codec";
import { KEY_RECORD_BINDING_TX, KEY_RECORD_KEY_A } from "@inversealtruism/csd-vectors";
import { addrFromPriv } from "@inversealtruism/csd-crypto";

let pass = 0, fail = 0;
const ok = (n: string, c: boolean) => { c ? pass++ : fail++; console.log(`  ${c ? "✅" : "❌"} ${n}`); };

const PRIV = "0x" + "11".repeat(32);
const ME = addrFromPriv(PRIV);
const RCPT = "0x" + "cc".repeat(20);
const H = 200_000;
const AT = { height: H, pqHeight: H }, BELOW = { height: H - 1, pqHeight: H };
const coin = (value: number, i = 0, conf = 6, coinbase = false): Utxo => ({ txid: "0x" + (i + 1).toString(16).padStart(64, "0"), vout: 0, value, confirmations: conf, coinbase });
const verifierOf = (pool: Utxo[]) => async (ins: { txid: string; vout: number }[]) =>
  ({ ok: true, total: ins.reduce((s, i) => s + pool.find((c) => c.txid === i.txid && c.vout === i.vout)!.value, 0) });
const size = (r: BuildResult) => (r.tx ? serialize(r.tx).length : -1);
const pays = (r: BuildResult, to: string) => r.tx?.outputs.filter((o) => o.scriptPubkey === to).map((o) => Number(o.value)) ?? [];
const HASH = "0x" + "ab".repeat(32), PID = "0x" + "cd".repeat(32);
const big = [coin(100_000_000)];

console.log("which rules: H named needs the block's height; H null reads none:");
{
  const r = buildSend({ outputs: [{ to: RCPT, value: 50_000 }], fee: 20_000, utxos: big, priv: PRIV, pqHeight: H });
  ok("H named and no height: refused, nothing signed", r.ok === false && r.tx === undefined && /height, the height of the block/.test(r.error ?? ""));
  ok("H named and a height that is not one: refused", [-1, 1.5, Number.NaN].every((height) => buildSend({ outputs: [{ to: RCPT, value: 50_000 }], fee: 20_000, utxos: big, priv: PRIV, pqHeight: H, height }).ok === false));
  ok("an H of 0, -1 or 1.5: refused", [0, -1, 1.5].every((pqHeight) => /pqHeight must be/.test(buildSend({ outputs: [{ to: RCPT, value: 50_000 }], fee: 20_000, utxos: big, priv: PRIV, pqHeight, height: H }).error ?? "")));
  const plain = buildSend({ outputs: [{ to: RCPT, value: 50_000 }], fee: 20_000, utxos: big, priv: PRIV });
  const nulled = buildSend({ outputs: [{ to: RCPT, value: 50_000 }], fee: 20_000, utxos: big, priv: PRIV, pqHeight: null, height: "x" as unknown as number });
  ok("paired: H null builds the same bytes as no H at all, whatever height says", plain.ok && nulled.ok && plain.txid === nulled.txid);
  ok("paired: H named with the height given builds", buildSend({ outputs: [{ to: RCPT, value: 50_000 }], fee: 20_000, utxos: big, priv: PRIV, ...AT }).ok === true);
  let threw: unknown = null;
  try { selectInputs(big, 1, undefined, undefined, H); } catch (e) { threw = e; }
  ok("selectInputs with H named and no height throws a RangeError", threw instanceof RangeError);
  ok("paired: selectInputs with H named and a height selects", selectInputs(big, 1, undefined, H, H)?.total === 100_000_000);
  ok("selectInputs with an H of 0, -1 or 1.5 throws", [0, -1, 1.5].every((h) => { try { selectInputs(big, 1, undefined, H, h); return false; } catch (e) { return e instanceof RangeError; } }));
}

console.log("\nthe fee floor from H: the larger of MIN_FEE_TX and a base unit for each byte of the final transaction:");
{
  const send = (fee: number, at: object, utxos = big) => buildSend({ outputs: [{ to: RCPT, value: 50_000 }], fee, utxos, priv: PRIV, ...at });
  ok("below H a fee of 1 base unit still builds (as tx.test.ts pins)", send(1, BELOW).ok === true);
  const one = send(1, AT);
  ok("from H a fee of 1 is refused, nothing returned", one.ok === false && one.tx === undefined && /below the rules' floor of 10000/.test(one.error ?? ""));
  ok("from H a fee of MIN_FEE_TX - 1 is refused", send(MIN_FEE_TX - 1, AT).ok === false);
  const atFloor = send(MIN_FEE_TX, AT);
  ok("paired: from H a fee of exactly MIN_FEE_TX builds a small send", atFloor.ok === true && atFloor.fee === MIN_FEE_TX && size(atFloor) < MIN_FEE_TX);
  // 110 coins of 0.01 CSD make a transaction above 10,000 bytes, where the floor is its size.
  const many = Array.from({ length: 110 }, (_, i) => coin(1_000_000, i));
  const probe = buildSend({ outputs: [{ to: RCPT, value: 108_000_000 }], fee: 500_000, utxos: many, priv: PRIV, ...BELOW });
  const bytes = size(probe);
  ok(`a ${bytes}-byte send (110 inputs) has a floor of its size`, probe.ok && bytes > MIN_FEE_TX && rulesFeeFloor(bytes) === bytes);
  const at = (fee: number) => buildSend({ outputs: [{ to: RCPT, value: 108_000_000 }], fee, utxos: many, priv: PRIV, ...AT });
  ok("from H that send at a fee of its size less one is refused", at(bytes - 1).ok === false);
  const exact = at(bytes);
  ok("paired: at a fee of exactly its size it builds, change kept", exact.ok === true && size(exact) === bytes && exact.fee === bytes && pays(exact, ME).length === 1);
}

console.log("\na node's default price: a warning from H, never a refusal:");
{
  const send = (fee: number, at: object) => buildSend({ outputs: [{ to: RCPT, value: 50_000 }], fee, utxos: big, priv: PRIV, ...at });
  const low = send(MIN_FEE_TX, AT);
  ok("from H a fee at the rules' floor builds with a warning naming the price", low.ok === true && /default price of 100000/.test(low.warning ?? ""));
  const priced = send(nodeFeeFloor(size(low)), AT);
  ok("paired: at the default price it builds with no warning", priced.ok === true && priced.warning === undefined && !("warning" in priced));
  ok("below H no warning, whatever the fee", !("warning" in send(1, BELOW)));
}

console.log("\nrecords: the floor in force (before H 0.25 and 0.05 CSD, from H the one floor of every transaction):");
{
  const propose = (fee: number, at: object) => buildPropose({ domain: "app:topic", payloadHash: HASH, uri: "u", expiresEpoch: 9_999, fee, utxos: big, priv: PRIV, ...at });
  const attest = (fee: number, at: object) => buildAttest({ proposalId: PID, score: 1, confidence: 1, fee, utxos: big, priv: PRIV, ...at });
  ok("below H a Propose under 0.25 CSD is refused", propose(MIN_FEE_PROPOSE - 1, BELOW).ok === false);
  ok("from H a Propose at the floor of its bytes builds", propose(nodeFeeFloor(300), AT).ok === true);
  ok("from H a Propose under the floor is refused", propose(MIN_FEE_TX - 1, AT).ok === false);
  ok("below H an Attest under 0.05 CSD is refused; from H one at the default price builds",
    attest(MIN_FEE_ATTEST - 1, BELOW).ok === false && attest(DEFAULT_MIN_FEE_TX, AT).ok === true);
  ok("paired: below H the record floors still build", propose(MIN_FEE_PROPOSE, BELOW).ok === true && attest(MIN_FEE_ATTEST, BELOW).ok === true);
  const v = verifierOf(big);
  const pv = await buildProposeVerified({ domain: "app:topic", payloadHash: HASH, uri: "u", expiresEpoch: 9_999, fee: DEFAULT_MIN_FEE_TX, utxos: big, verify: v, priv: PRIV, ...AT });
  const av = await buildAttestVerified({ proposalId: PID, score: 1, confidence: 1, fee: DEFAULT_MIN_FEE_TX, utxos: big, verify: v, priv: PRIV, ...AT });
  ok("the Verified record builders take the floor in force too", pv.ok === true && av.ok === true);
  const pvBelow = await buildProposeVerified({ domain: "app:topic", payloadHash: HASH, uri: "u", expiresEpoch: 9_999, fee: DEFAULT_MIN_FEE_TX, utxos: big, verify: v, priv: PRIV, ...BELOW });
  ok("paired: below H the same fee is refused by the Verified Propose", pvBelow.ok === false && /0.25 CSD/.test(pvBelow.error ?? ""));
}

console.log("\nthe output floor from H:");
{
  const send = (value: number, at: object) => buildSend({ outputs: [{ to: RCPT, value }], fee: DEFAULT_MIN_FEE_TX, utxos: big, priv: PRIV, ...at });
  ok("from H an output of MIN_OUTPUT_VALUE - 1 is refused", send(MIN_OUTPUT_VALUE - 1, AT).ok === false && /holds at least 10000/.test(send(MIN_OUTPUT_VALUE - 1, AT).error ?? ""));
  ok("from H an output of 0 is refused", send(0, AT).ok === false);
  ok("paired: from H an output of exactly MIN_OUTPUT_VALUE builds", send(MIN_OUTPUT_VALUE, AT).ok === true);
  ok("below H an output of 1 base unit builds", send(1, BELOW).ok === true);
  const withPay = (value: number) => buildPropose({ domain: "app:topic", payloadHash: HASH, uri: "u", expiresEpoch: 9_999, fee: DEFAULT_MIN_FEE_TX, utxos: big, priv: PRIV, outputs: [{ to: RCPT, value }], ...AT });
  ok("a record's payment under the floor is refused from H; at the floor it builds", withPay(MIN_OUTPUT_VALUE - 1).ok === false && withPay(MIN_OUTPUT_VALUE).ok === true);
}

console.log("\nchange from H: one least change (a node's flat price and the output floor), anything smaller to the fee:");
{
  ok("LEAST_CHANGE is 110,000 base units (0.0011 CSD)", LEAST_CHANGE === 110_000 && LEAST_CHANGE === DEFAULT_MIN_FEE_TX + MIN_OUTPUT_VALUE);
  const fee = DEFAULT_MIN_FEE_TX, sent = 1_000_000;
  const withChange = (change: number, at: object, maxFee?: number) =>
    buildSend({ outputs: [{ to: RCPT, value: sent }], fee, utxos: [coin(sent + fee + change)], priv: PRIV, ...at, ...(maxFee === undefined ? {} : { maxFee }) });
  const small = withChange(50_000, AT);
  ok("from H change of 50,000 goes to the fee: one output, fee 150,000, change 0", small.ok === true && small.tx?.outputs.length === 1 &&
    small.fee === fee + 50_000 && small.change === 0 && pays(small, ME).length === 0);
  const under = withChange(LEAST_CHANGE - 1, AT);
  ok("from H change of LEAST_CHANGE - 1 goes to the fee", under.ok === true && pays(under, ME).length === 0 && under.fee === fee + LEAST_CHANGE - 1);
  const least = withChange(LEAST_CHANGE, AT);
  ok("paired: change of exactly LEAST_CHANGE is kept", least.ok === true && pays(least, ME)[0] === LEAST_CHANGE && least.fee === fee);
  const old = withChange(50_000, BELOW);
  ok("below H change of 50,000 is kept as before", old.ok === true && pays(old, ME)[0] === 50_000 && old.fee === fee);
  const capped = withChange(50_000, AT, fee);
  ok("from H with maxFee at the fee, change of 50,000 (a valid output) is kept, not added past the cap", capped.ok === true && pays(capped, ME)[0] === 50_000 && capped.fee === fee);
  const dust = withChange(5_000, AT, fee);
  ok("from H with maxFee at the fee, change of 5,000 is refused: neither an output nor within the cap", dust.ok === false && /passes the max-fee backstop/.test(dust.error ?? ""));
  const room = withChange(5_000, AT, fee + 5_000);
  ok("paired: with room under maxFee that change goes to the fee", room.ok === true && room.fee === fee + 5_000 && pays(room, ME).length === 0);
}

console.log("\na record with no other output: its change is its one output and holds at least the floor:");
{
  const fee = DEFAULT_MIN_FEE_TX;
  const rec = (utxos: Utxo[], at: object, verify = verifierOf(utxos)) =>
    buildProposeVerified({ domain: "app:topic", payloadHash: HASH, uri: "u", expiresEpoch: 9_999, fee, utxos, verify, priv: PRIV, ...at });
  const thin = await rec([coin(fee + MIN_OUTPUT_VALUE - 1)], AT);
  ok("from H a coin of fee + floor - 1 alone is refused", thin.ok === false && thin.tx === undefined);
  const two = await rec([coin(fee + MIN_OUTPUT_VALUE - 1, 0), coin(30_000, 1)], AT);
  ok("from H another coin is taken so that the change holds the floor", two.ok === true && two.tx?.inputs.length === 2 && two.change === MIN_OUTPUT_VALUE - 1 + 30_000);
  const exact = await rec([coin(fee + MIN_OUTPUT_VALUE)], AT);
  ok("paired: change of exactly the floor is the one output, not added to the fee (under LEAST_CHANGE)", exact.ok === true &&
    exact.tx?.outputs.length === 1 && exact.change === MIN_OUTPUT_VALUE && exact.fee === fee);
  const lying = await rec([coin(fee + MIN_OUTPUT_VALUE)], AT, async () => ({ ok: true, total: fee + MIN_OUTPUT_VALUE - 1 }));
  ok("from H a coin whose verified value leaves change under the floor: refused, it needs another coin", lying.ok === false && /needs another coin/.test(lying.error ?? ""));
  const one = buildPropose({ domain: "app:topic", payloadHash: HASH, uri: "u", expiresEpoch: 9_999, fee: MIN_FEE_PROPOSE, utxos: [coin(MIN_FEE_PROPOSE + 1)], priv: PRIV, ...BELOW });
  ok("below H change of 1 base unit is still the one output", one.ok === true && one.change === 1);
}

console.log("\nblock rewards from H: COINBASE_MATURITY confirmations:");
{
  const reward = (conf: number) => [coin(1_000_000, 0, conf, true)];
  ok("from H a reward with 99 confirmations is not selected", selectInputs(reward(COINBASE_MATURITY - 1), 1, undefined, H, H) === null);
  ok("paired: from H a reward with 100 confirmations is selected", selectInputs(reward(COINBASE_MATURITY), 1, undefined, H, H)?.total === 1_000_000);
  ok("below H, and with H null, a reward with 1 confirmation is selected",
    selectInputs(reward(1), 1, undefined, H - 1, H)?.total === 1_000_000 && selectInputs(reward(1), 1)?.total === 1_000_000);
  ok("from H a coin that is not a reward needs 1 confirmation as before", selectInputs([coin(1_000_000, 0, 1)], 1, undefined, H, H)?.total === 1_000_000);
  const young = reward(5);
  const sv = await buildSendVerified({ outputs: [{ to: RCPT, value: 50_000 }], fee: DEFAULT_MIN_FEE_TX, utxos: young, verify: verifierOf(young), priv: PRIV, ...AT });
  ok("a Verified send from H with only a young reward: refused as an insufficient balance", sv.ok === false && /insufficient confirmed balance/.test(sv.error ?? ""));
  const pure = buildSend({ outputs: [{ to: RCPT, value: 50_000 }], fee: DEFAULT_MIN_FEE_TX, utxos: reward(COINBASE_MATURITY), priv: PRIV, ...AT });
  ok("paired: with a mature reward it builds", pure.ok === true);
}

console.log("\nthe fee a Verified builder computes from H when none is given: a node's default price for the final shape:");
{
  const send = (utxos: Utxo[], value: number, at: object) => buildSendVerified({ outputs: [{ to: RCPT, value }], utxos, verify: verifierOf(utxos), priv: PRIV, ...at });
  const small = await send(big, 50_000, AT);
  ok("a small send pays DEFAULT_MIN_FEE_TX, no warning", small.ok === true && small.fee === DEFAULT_MIN_FEE_TX && small.warning === undefined);
  const before = await send(big, 50_000, BELOW);
  ok("below H no fee is still refused", before.ok === false && /fee out of range/.test(before.error ?? ""));
  const pure = buildSend({ outputs: [{ to: RCPT, value: 50_000 }], fee: undefined as unknown as number, utxos: big, priv: PRIV, ...AT });
  ok("from H the pure buildSend computes no fee: no fee is refused as out of range", pure.ok === false && /fee out of range/.test(pure.error ?? ""));
  // 0.01 CSD coins: the first guess (0.001 CSD) selects about 105 coins, whose 15,000 bytes ask more, which takes more
  // coins, until the fee pays the price of the transaction's own bytes.
  const many = Array.from({ length: 200 }, (_, i) => coin(1_000_000, i));
  let rounds = 0;
  const counted = verifierOf(many);
  const r = await buildSendVerified({ outputs: [{ to: RCPT, value: 104_500_000 }], utxos: many, verify: async (ins) => { rounds++; return counted(ins); }, priv: PRIV, ...AT });
  ok(`a ${size(r)}-byte send settles in ${rounds} selections at the price of its bytes`, r.ok === true && rounds > 1 && (r.fee ?? 0) >= nodeFeeFloor(size(r)) &&
    (r.fee ?? 0) - nodeFeeFloor(size(r)) < LEAST_CHANGE && r.warning === undefined);
  const dust = Array.from({ length: 400 }, (_, i) => coin(1_500, i));
  const never = await send(dust, 10_000, AT);
  ok("coins worth less than the price of their own bytes never settle: refused, nothing signed", never.ok === false && /did not settle/.test(never.error ?? "") && never.tx === undefined);
  const b = KEY_RECORD_BINDING_TX;
  const kc = { txid: b.coin.txid, vout: b.coin.vout, value: b.coin.value, confirmations: 6 };
  const key = (height: number, fee?: number) => buildKeyRecordVerified({ pub32: KEY_RECORD_KEY_A.pub32, next: { height, keyRecordsFrom: H }, pqHeight: H,
    utxos: [kc], verify: async () => ({ ok: true, total: b.coin.value }), priv: b.oldPriv, ...(fee === undefined ? {} : { fee }) });
  const kAt = await key(H);
  ok("a key record from H with no fee pays the default price of its bytes, its change the one output", kAt.ok === true && kAt.fee === DEFAULT_MIN_FEE_TX &&
    kAt.tx?.outputs.length === 1 && kAt.change === b.coin.value - DEFAULT_MIN_FEE_TX);
  const kAtLow = await key(H, MIN_FEE_TX);
  ok("a key record from H at the rules' floor builds with a warning", kAtLow.ok === true && kAtLow.fee === MIN_FEE_TX && /default price/.test(kAtLow.warning ?? ""));
}

console.log(`\n${fail === 0 ? "ALL PASS" : "FAILURES"}: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
