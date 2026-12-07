// csd-tx under the rules from H, the fork height: every new rule judged by the height of the block a transaction is
// built for, with H passed as `pqHeight` (csd-codec PQ_HEIGHT stays null). Upstream f4a47b3: the output floor
// src/state/utxo.rs:803-809, the fee floor 1117-1128, the reward wait 965-970, a node's default price
// src/net/mempool.rs:40-41.
import { selectInputs, buildSend, buildSendVerified, buildPropose, buildAttest, buildProposeVerified, buildAttestVerified, buildKeyRecordVerified, curveSigner, LEAST_CHANGE, type Utxo, type BuildResult, type TxSigner } from "../src/index.js";
import { serialize, MIN_FEE_PROPOSE, MIN_FEE_ATTEST, MIN_OUTPUT_VALUE, MIN_FEE_TX, COINBASE_MATURITY, DEFAULT_MIN_FEE_TX, MAX_TX_BYTES, rulesFeeFloor, nodeFeeFloor } from "@inversealtruism/csd-codec";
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
/** A verifier that also names each coin's owner, as csd-client verifyInputValues does, for a builder given a signer. */
const verifiedOwned = (pool: Utxo[], owner: string) => async (ins: { txid: string; vout: number }[]) => ({ ...(await verifierOf(pool)(ins)), owners: ins.map(() => owner) });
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
  ok("one base unit under the default price: a warning", /default price/.test(send(nodeFeeFloor(size(low)) - 1, AT).warning ?? ""));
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
  ok("with maxFee at the fee, change of MIN_OUTPUT_VALUE - 1 is refused and change of MIN_OUTPUT_VALUE is kept",
    withChange(MIN_OUTPUT_VALUE - 1, AT, fee).ok === false && pays(withChange(MIN_OUTPUT_VALUE, AT, fee), ME)[0] === MIN_OUTPUT_VALUE);
}

console.log("\nchange under the floor that cannot go to the fee: one more selection, for MIN_OUTPUT_VALUE more, before refusing:");
{
  const fee = DEFAULT_MIN_FEE_TX, two = [coin(1_105_000, 0), coin(500_000, 1)];
  const sendTight = (utxos: Utxo[]) => buildSend({ outputs: [{ to: RCPT, value: 1_000_000 }], fee, maxFee: fee, utxos, priv: PRIV, ...AT });
  const r = sendTight(two);
  ok("a send with maxFee at the fee and a second coin: both coins, change 505,000 kept", r.ok === true && r.tx?.inputs.length === 2 && pays(r, ME)[0] === 505_000 && r.fee === fee);
  ok("with the first coin alone it is refused as before", /passes the max-fee backstop/.test(sendTight([two[0]!]).error ?? ""));
  const rv = await buildSendVerified({ outputs: [{ to: RCPT, value: 1_000_000 }], fee, maxFee: fee, utxos: two, verify: verifierOf(two), priv: PRIV, ...AT });
  ok("the Verified send does the same", rv.ok === true && rv.tx?.inputs.length === 2 && pays(rv, ME)[0] === 505_000);
  // An Attest staking 2 CSD: its default maxFee is the stake itself, so change of 5,000 cannot go to the fee.
  const stake = 200_000_000, coins = [coin(201_005_000, 0), coin(50_000_000, 1)];
  const att = (utxos: Utxo[]) => buildAttest({ proposalId: PID, score: 100, confidence: 1, fee: stake, utxos, priv: PRIV, outputs: [{ to: RCPT, value: 1_000_000 }], ...AT });
  const attV = (utxos: Utxo[]) => buildAttestVerified({ proposalId: PID, score: 100, confidence: 1, fee: stake, utxos, verify: verifierOf(utxos), priv: PRIV, outputs: [{ to: RCPT, value: 1_000_000 }], ...AT });
  const a2 = att(coins), av2 = await attV(coins);
  ok("an Attest of 2 CSD with a second coin builds, in both builders, the stake its fee", a2.ok === true && a2.tx?.inputs.length === 2 && a2.fee === stake &&
    av2.ok === true && av2.tx?.inputs.length === 2 && av2.fee === stake);
  ok("with the first coin alone both refuse with the existing text", /passes the max-fee backstop/.test(att([coins[0]!]).error ?? "") &&
    /passes the max-fee backstop/.test((await attV([coins[0]!])).error ?? ""));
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
  const pureYoung = buildSend({ outputs: [{ to: RCPT, value: 50_000 }], fee: DEFAULT_MIN_FEE_TX, utxos: reward(COINBASE_MATURITY - 1), priv: PRIV, ...AT });
  ok("the pure buildSend from H with only a reward of 99 confirmations: refused", pureYoung.ok === false && /insufficient confirmed balance/.test(pureYoung.error ?? ""));
}

console.log("\nthe fee a Verified send or key record computes from H when none is given: a node's default price of its shape:");
{
  // The bound on what a computed fee pays above the price of its final bytes: under LEAST_CHANGE plus the price of the
  // change output it dropped (the remainder of the shape with a change output goes to the fee).
  const PER_OUTPUT = 28;
  const within = (r: BuildResult) => {
    const price = nodeFeeFloor(size(r)), fee = r.fee ?? -1, kept = r.tx !== undefined && r.tx.outputs.some((o) => o.scriptPubkey === ME);
    return r.ok === true && r.warning === undefined && fee >= price &&
      (kept ? fee === price : fee - price < LEAST_CHANGE + nodeFeeFloor(size(r) + PER_OUTPUT) - price);
  };
  const send = (utxos: Utxo[], value: number, at: object, fee?: number) =>
    buildSendVerified({ outputs: [{ to: RCPT, value }], utxos, verify: verifierOf(utxos), priv: PRIV, ...at, ...(fee === undefined ? {} : { fee }) });
  const small = await send(big, 50_000, AT);
  ok("a small send pays DEFAULT_MIN_FEE_TX, its change kept, no warning", small.ok === true && small.fee === DEFAULT_MIN_FEE_TX && within(small));
  const before = await send(big, 50_000, BELOW);
  ok("below H no fee is still refused", before.ok === false && /fee out of range/.test(before.error ?? ""));
  const pure = buildSend({ outputs: [{ to: RCPT, value: 50_000 }], fee: undefined as unknown as number, utxos: big, priv: PRIV, ...AT });
  ok("from H the pure buildSend computes no fee: no fee is refused as out of range", pure.ok === false && /fee out of range/.test(pure.error ?? ""));

  // Each case: a valid transaction exists (the explicit fee builds), and the computed fee finds one.
  const cases: { name: string; utxos: Utxo[]; value: number; fee: number }[] = [
    { name: "150 coins of 0.01 CSD sent nearly whole, in the band where a change output does not pay its own bytes",
      utxos: Array.from({ length: 150 }, (_, i) => coin(1_000_000, i)), value: 149_784_940, fee: 215_060 },
    { name: "200 coins of 1,600 for 20,000 (each worth 170 more than its bytes)", utxos: Array.from({ length: 200 }, (_, i) => coin(1_600, i)), value: 20_000, fee: 176_800 },
    { name: "400 coins of 1,500 for 10,000", utxos: Array.from({ length: 400 }, (_, i) => coin(1_500, i)), value: 10_000, fee: 216_500 },
    { name: "300 coins of 1,500 and one mature reward of 0.1 CSD for 10,000",
      utxos: [...Array.from({ length: 300 }, (_, i) => coin(1_500, i)), coin(10_000_000, 999, COINBASE_MATURITY, true)], value: 10_000, fee: 216_500 },
    { name: "100 coins of 10,000 and one mature reward of 0.1 CSD for 900,000",
      utxos: [...Array.from({ length: 100 }, (_, i) => coin(10_000, i)), coin(10_000_000, 999, COINBASE_MATURITY, true)], value: 900_000, fee: 143_560 },
  ];
  for (const c of cases) {
    const explicit = await send(c.utxos, c.value, AT, c.fee), computed = await send(c.utxos, c.value, AT);
    ok(`${c.name}: the explicit fee builds, and the computed fee builds at the price of its ${size(computed)} bytes (fee ${computed.fee})`,
      explicit.ok === true && within(computed));
  }
  const capped = await buildSendVerified({ outputs: [{ to: RCPT, value: 10_000 }], maxFee: DEFAULT_MIN_FEE_TX, utxos: [coin(120_000)], verify: verifierOf([coin(120_000)]), priv: PRIV, ...AT });
  ok("with maxFee at the price, change of MIN_OUTPUT_VALUE that cannot go to the fee stays an output", capped.ok === true &&
    capped.fee === DEFAULT_MIN_FEE_TX && pays(capped, ME)[0] === MIN_OUTPUT_VALUE && within(capped));
  const keep = await send([coin(50_000 + DEFAULT_MIN_FEE_TX + LEAST_CHANGE)], 50_000, AT), fold = await send([coin(50_000 + DEFAULT_MIN_FEE_TX + LEAST_CHANGE - 1)], 50_000, AT);
  ok("change of exactly LEAST_CHANGE is kept; one less goes to the fee", pays(keep, ME)[0] === LEAST_CHANGE && keep.fee === DEFAULT_MIN_FEE_TX &&
    pays(fold, ME).length === 0 && fold.fee === DEFAULT_MIN_FEE_TX + LEAST_CHANGE - 1 && within(keep) && within(fold));
  // 600 coins of 5,000, each worth 3,570 more than its bytes: 512 of them cannot pay 1,850,000 and its price, more of them could.
  const wide = Array.from({ length: 600 }, (_, i) => coin(5_000, i));
  const tooMany = await send(wide, 1_850_000, AT), fits = await send(wide, 1_800_000, AT);
  ok("a send that needs more than MAX_TX_INPUTS coins is refused, nothing signed", tooMany.ok === false && tooMany.tx === undefined);
  ok(`paired: one that fits in ${fits.tx?.inputs.length} coins builds at its price`, within(fits) && (fits.tx?.inputs.length ?? 0) <= 512);
  // A signer whose first area is long and whose later ones are one byte, as csd-slh's: measured, not assumed equal.
  const firstLong: TxSigner = { addr: ME, signInputs: (_d, n) => Array.from({ length: n }, (_, i) => (i === 0 ? `0x01${"ab".repeat(1_999)}` : "0x02")) };
  const pool = Array.from({ length: 150 }, (_, i) => coin(1_000_000, i));
  const two = await buildSendVerified({ outputs: [{ to: RCPT, value: 140_000_000 }], utxos: pool, verify: verifiedOwned(pool, ME), signer: firstLong, ...AT });
  ok(`a signer of a 2,000-byte first area and 1-byte later ones: ${two.tx?.inputs.length} inputs, ${size(two)} bytes, at their price`, within(two) && (two.tx?.inputs.length ?? 0) > 100);
  const reward = await send(cases[4]!.utxos, 900_000, AT);
  ok("the reward is a coin like any other: one input at DEFAULT_MIN_FEE_TX, not 100 small ones", reward.tx?.inputs.length === 1 && reward.fee === DEFAULT_MIN_FEE_TX);
  const band = await send(cases[0]!.utxos, 149_784_940, AT);
  ok("in the band the change output is dropped and the remainder is the fee", band.tx?.outputs.length === 1 && pays(band, ME).length === 0);

  // Coins worth no more than their own bytes at a node's price end the pass; nothing is signed for them.
  const wrap = (base: TxSigner) => { let calls = 0; const digests: string[] = []; return { signer: { addr: base.addr, signInputs: (d: string, n: number) => { calls++; digests.push(d); return base.signInputs(d, n); } }, calls: () => calls, digests }; };
  const dust = Array.from({ length: 400 }, (_, i) => coin(1_000, i));
  const w0 = wrap(curveSigner(PRIV));
  const none = await buildSendVerified({ outputs: [{ to: RCPT, value: 10_000 }], utxos: dust, verify: verifiedOwned(dust, ME), signer: w0.signer, ...AT });
  ok("400 coins of 1,000 (under the 1,430 their bytes cost) for 10,000: refused, no transaction signed (only the areas measured)",
    none.ok === false && none.tx === undefined && /insufficient confirmed balance/.test(none.error ?? "") && w0.calls() === 1 && w0.digests[0] === `0x${"00".repeat(32)}`);
  const w1 = wrap(curveSigner(PRIV));
  const many = cases[2]!.utxos;
  const once = await buildSendVerified({ outputs: [{ to: RCPT, value: 10_000 }], utxos: many, verify: verifiedOwned(many, ME), signer: w1.signer, ...AT });
  ok("a signer is asked once for its areas' lengths and once for the transaction", within(once) && w1.calls() === 2 && w1.digests[1] !== w1.digests[0]);
  // A signer whose areas differ from its measure: the fee no longer pays the bytes, and no transaction is returned.
  const curve = curveSigner(PRIV), longArea = `0x${"ab".repeat(12_000)}`;
  const shifty: TxSigner = { addr: ME, signInputs: (d, n) => (d === `0x${"00".repeat(32)}` ? curve.signInputs(d, n) : Array.from({ length: n }, () => longArea)) };
  const odd = await buildSendVerified({ outputs: [{ to: RCPT, value: 50_000 }], utxos: big, verify: verifiedOwned(big, ME), signer: shifty, ...AT });
  ok("a signer whose areas outgrow its measure: refused, no transaction returned", odd.ok === false && odd.tx === undefined && /No transaction was returned/.test(odd.error ?? ""));

  const b = KEY_RECORD_BINDING_TX;
  const kc = { txid: b.coin.txid, vout: b.coin.vout, value: b.coin.value, confirmations: 6 };
  const key = (height: number, fee?: number) => buildKeyRecordVerified({ pub32: KEY_RECORD_KEY_A.pub32, next: { height, keyRecordsFrom: H }, pqHeight: H,
    utxos: [kc], verify: async () => ({ ok: true, total: b.coin.value }), priv: b.oldPriv, ...(fee === undefined ? {} : { fee }) });
  const kAt = await key(H);
  ok("a key record from H with no fee pays the default price of its bytes, its change the one output", kAt.ok === true && kAt.fee === DEFAULT_MIN_FEE_TX &&
    kAt.tx?.outputs.length === 1 && kAt.change === b.coin.value - DEFAULT_MIN_FEE_TX && within(kAt));
  const kAtLow = await key(H, MIN_FEE_TX);
  ok("a key record from H at the rules' floor builds with a warning", kAtLow.ok === true && kAtLow.fee === MIN_FEE_TX && /default price/.test(kAtLow.warning ?? ""));
  const thin = await buildKeyRecordVerified({ pub32: KEY_RECORD_KEY_A.pub32, next: { height: H, keyRecordsFrom: H }, pqHeight: H,
    utxos: [{ ...kc, value: DEFAULT_MIN_FEE_TX + MIN_OUTPUT_VALUE - 1 }], verify: async () => ({ ok: true, total: DEFAULT_MIN_FEE_TX + MIN_OUTPUT_VALUE - 1 }), priv: b.oldPriv });
  const just = await buildKeyRecordVerified({ pub32: KEY_RECORD_KEY_A.pub32, next: { height: H, keyRecordsFrom: H }, pqHeight: H,
    utxos: [{ ...kc, value: DEFAULT_MIN_FEE_TX + MIN_OUTPUT_VALUE }], verify: async () => ({ ok: true, total: DEFAULT_MIN_FEE_TX + MIN_OUTPUT_VALUE }), priv: b.oldPriv });
  ok("a key record's one output holds the floor: a coin of price + floor - 1 is refused, price + floor builds", thin.ok === false && just.ok === true && just.change === MIN_OUTPUT_VALUE);
  const pair = [{ ...kc, value: DEFAULT_MIN_FEE_TX + MIN_OUTPUT_VALUE - 1 }, { txid: "0x" + "34".repeat(32), vout: 0, value: 50_000, confirmations: 6 }];
  const both = await buildKeyRecordVerified({ pub32: KEY_RECORD_KEY_A.pub32, next: { height: H, keyRecordsFrom: H }, pqHeight: H,
    utxos: pair, verify: async (ins) => ({ ok: true, total: ins.reduce((t, i) => t + pair.find((c) => c.txid === i.txid)!.value, 0) }), priv: b.oldPriv });
  ok("with a second coin that key record takes both, its one output above the floor", both.ok === true && both.tx?.inputs.length === 2 && within(both));
}

console.log("\nthe record builders compute no fee: the caller's, at every height, from H at or above the rules' floor:");
{
  const v = verifierOf(big);
  const pv = await buildProposeVerified({ domain: "app:topic", payloadHash: HASH, uri: "u", expiresEpoch: 9_999, fee: undefined as unknown as number, utxos: big, verify: v, priv: PRIV, ...AT });
  const av = await buildAttestVerified({ proposalId: PID, score: 1, confidence: 1, fee: undefined as unknown as number, utxos: big, verify: v, priv: PRIV, ...AT });
  ok("from H a Verified Propose or Attest with no fee is refused", pv.ok === false && /fee out of range/.test(pv.error ?? "") && av.ok === false && /fee out of range/.test(av.error ?? ""));
  const pf = await buildProposeVerified({ domain: "app:topic", payloadHash: HASH, uri: "u", expiresEpoch: 9_999, fee: MIN_FEE_TX, utxos: big, verify: v, priv: PRIV, ...AT });
  const af = await buildAttestVerified({ proposalId: PID, score: 1, confidence: 1, fee: MIN_FEE_TX, utxos: big, verify: v, priv: PRIV, ...AT });
  const pl = await buildProposeVerified({ domain: "app:topic", payloadHash: HASH, uri: "u", expiresEpoch: 9_999, fee: MIN_FEE_TX - 1, utxos: big, verify: v, priv: PRIV, ...AT });
  ok("paired: at exactly the rules' floor both build, the fee the caller's; one under it is refused", pf.ok === true && pf.fee === MIN_FEE_TX && af.ok === true && af.fee === MIN_FEE_TX && pl.ok === false);
}

console.log("\nthe signed transaction from H holds at most MAX_TX_BYTES:");
{
  const areaOf = (len: number): TxSigner => ({ addr: ME, signInputs: (_d, n) => Array.from({ length: n }, () => `0x${"ab".repeat(len)}`) });
  const build = (len: number) => buildSendVerified({ outputs: [{ to: RCPT, value: 50_000 }], fee: 2_000_000, utxos: big, verify: verifiedOwned(big, ME), signer: areaOf(len), ...AT });
  const probe = await build(1_000);
  const fit = 1_000 + MAX_TX_BYTES - size(probe);
  const at = await build(fit), over = await build(fit + 1);
  ok(`a custom signer's area that makes the transaction exactly ${MAX_TX_BYTES} bytes builds`, at.ok === true && size(at) === MAX_TX_BYTES);
  ok("one byte more is refused", over.ok === false && /over MAX_TX_BYTES/.test(over.error ?? ""));
}

console.log(`\n${fail === 0 ? "ALL PASS" : "FAILURES"}: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
