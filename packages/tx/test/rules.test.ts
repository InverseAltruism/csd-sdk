// The fee and change rules from H as csd-tx exports them for a caller that assembles its own transaction (a wallet
// keeping its own coin selection): shapeFee, settleChange and soleOutputFloor, each checked against the builders,
// which apply the same functions.
import { shapeOf, bytesOf, shapeFee, settleChange, soleOutputFloor, feeCap, buildSend, buildSendVerified, buildProposeVerified, LEAST_CHANGE, type Utxo, type TxSigner } from "../src/index.js";
import { serialize, MIN_OUTPUT_VALUE, MAX_TX_INPUTS, DEFAULT_MIN_FEE_TX, nodeFeeFloor } from "@inversealtruism/csd-codec";
import { addrFromPriv } from "@inversealtruism/csd-crypto";

let pass = 0, fail = 0;
const ok = (n: string, c: boolean) => { c ? pass++ : fail++; console.log(`  ${c ? "✅" : "❌"} ${n}`); };
const throwsRange = (f: () => unknown): boolean => { try { f(); return false; } catch (e) { return e instanceof RangeError; } };

const PRIV = "0x" + "11".repeat(32);
const ME = addrFromPriv(PRIV);
const RCPT = "0x" + "cc".repeat(20);
const H = 200_000;
const AT = { height: H, pqHeight: H }, BELOW = { height: H - 1, pqHeight: H };
const coin = (value: number, i = 0): Utxo => ({ txid: "0x" + (i + 1).toString(16).padStart(64, "0"), vout: 0, value, confirmations: 6 });
const owned = (pool: Utxo[]) => async (ins: { txid: string; vout: number }[]) =>
  ({ ok: true, total: ins.reduce((s, i) => s + pool.find((c) => c.txid === i.txid)!.value, 0), owners: ins.map(() => ME) });
const CURVE: readonly [number, number] = [99, 99];

console.log("settleChange: change under LEAST_CHANGE goes to the fee from H, within the cap:");
{
  const cap = feeCap(100_005_000);
  // A wallet's own assembly at H: 99,000,000 sent from a coin of 100,005,000 with a fee of 1,000,000 leaves 5,000.
  ok("from H, change of 5,000 beside a payment is added to the fee, no change output",
    JSON.stringify(settleChange({ change: 5_000, fee: 1_000_000, cap, outputs: 1 }, AT)) === JSON.stringify({ change: 0, fee: 1_005_000 }));
  ok("from H, change of LEAST_CHANGE - 1 is added to the fee",
    JSON.stringify(settleChange({ change: LEAST_CHANGE - 1, fee: 100_000, cap, outputs: 1 }, AT)) === JSON.stringify({ change: 0, fee: 100_000 + LEAST_CHANGE - 1 }));
  ok("paired: change of LEAST_CHANGE stays an output, the fee as given",
    JSON.stringify(settleChange({ change: LEAST_CHANGE, fee: 100_000, cap, outputs: 1 }, AT)) === JSON.stringify({ change: LEAST_CHANGE, fee: 100_000 }));
  ok("past the cap, change under MIN_OUTPUT_VALUE is stranded: null, it needs another coin",
    settleChange({ change: MIN_OUTPUT_VALUE - 1, fee: 100_000, cap: 100_000, outputs: 1 }, AT) === null);
  ok("past the cap, change of MIN_OUTPUT_VALUE stays an output",
    JSON.stringify(settleChange({ change: MIN_OUTPUT_VALUE, fee: 100_000, cap: 100_000, outputs: 1 }, AT)) === JSON.stringify({ change: MIN_OUTPUT_VALUE, fee: 100_000 }));
  ok("with no asked output the change is the one output: as given",
    JSON.stringify(settleChange({ change: 5_000, fee: 100_000, cap, outputs: 0 }, AT)) === JSON.stringify({ change: 5_000, fee: 100_000 }));
  ok("below H and with H null, change of 5,000 stays an output",
    [BELOW, { pqHeight: null, height: H }, { pqHeight: null }].every((at) => JSON.stringify(settleChange({ change: 5_000, fee: 1_000_000, cap, outputs: 1 }, at)) === JSON.stringify({ change: 5_000, fee: 1_000_000 })));
  ok("H named and no height: a RangeError", throwsRange(() => settleChange({ change: 5_000, fee: 1, cap, outputs: 1 }, { pqHeight: H })));
  ok("an amount that is not a non-negative safe integer: a RangeError",
    [{ change: -1 }, { fee: 1.5 }, { cap: 2 ** 53 }, { outputs: Number.NaN }].every((bad) => throwsRange(() => settleChange({ change: 5_000, fee: 1, cap, outputs: 1, ...bad }, AT))));

  // The builders apply the same rule: buildSend from H with change of LEAST_CHANGE - 1 signs that fee and no change.
  const fee = 200_000, send = 50_000, left = LEAST_CHANGE - 1;
  const pool = [coin(send + fee + left)];
  const r = buildSend({ outputs: [{ to: RCPT, value: send }], fee, utxos: pool, priv: PRIV, ...AT });
  const s = settleChange({ change: left, fee, cap: feeCap(pool[0]!.value), outputs: 1 }, AT);
  ok("buildSend from H signs settleChange's fee and change", r.ok && s !== null && r.fee === s.fee && r.change === s.change && r.tx?.outputs.length === 1);
  const stuck = buildSend({ outputs: [{ to: RCPT, value: send }], fee, utxos: [coin(send + fee + 5_000)], priv: PRIV, maxFee: fee, ...AT });
  ok("where settleChange says stranded and no coin is left, buildSend refuses",
    settleChange({ change: 5_000, fee, cap: fee, outputs: 1 }, AT) === null && stuck.ok === false && /under the output floor/.test(stuck.error ?? ""));
}

console.log("\nsoleOutputFloor: the least the one output of a transaction with no other output holds:");
{
  ok("1 with H null and below H", soleOutputFloor({ pqHeight: null, height: H }) === 1 && soleOutputFloor({ pqHeight: null }) === 1 && soleOutputFloor(BELOW) === 1);
  ok("MIN_OUTPUT_VALUE from H", soleOutputFloor(AT) === MIN_OUTPUT_VALUE && soleOutputFloor({ height: H + 7, pqHeight: H }) === MIN_OUTPUT_VALUE);
  ok("H named and no height: a RangeError", throwsRange(() => soleOutputFloor({ pqHeight: H })));
  // The builders select for it: a record with no output whose coin leaves less than the floor over the fee takes another.
  const fee = 100_000, floor = soleOutputFloor(AT);
  const pool = [coin(fee + floor - 1, 0), coin(fee + floor, 1)];
  const r = await buildProposeVerified({ domain: "d", payloadHash: "0x" + "ab".repeat(32), uri: "u", expiresEpoch: 1, fee, utxos: pool, verify: owned(pool), priv: PRIV, ...AT });
  ok("buildProposeVerified from H with no output selects a coin leaving soleOutputFloor", r.ok && r.change === floor && r.tx?.outputs.length === 1);
}

console.log("\nshapeFee: from H, the fee buildSendVerified computes for a shape:");
{
  const outs = [{ value: 50_000, scriptPubkey: RCPT }];
  const shape = shapeOf(outs, { type: "None" }, CURVE);
  const pool = [coin(100_000_000)];
  const r = await buildSendVerified({ outputs: [{ to: RCPT, value: 50_000 }], utxos: pool, verify: owned(pool), priv: PRIV, ...AT });
  const fee = shapeFee(shape, { inputs: 1, total: 100_000_000, sumOut: 50_000, cap: feeCap(100_000_000) });
  ok("one coin with room for change: shapeFee is the builder's fee, a node's price of the signed bytes",
    r.ok && r.tx !== undefined && fee === r.fee && fee === nodeFeeFloor(serialize(r.tx).length) && bytesOf(shape, 1, true) === serialize(r.tx).length);
  // A remainder under LEAST_CHANGE over the price is the fee, no change output.
  const price = nodeFeeFloor(bytesOf(shape, 1, false));
  const total = 50_000 + price + 60_000;
  const small = [coin(total)];
  const r2 = await buildSendVerified({ outputs: [{ to: RCPT, value: 50_000 }], utxos: small, verify: owned(small), priv: PRIV, ...AT });
  const f2 = shapeFee(shape, { inputs: 1, total, sumOut: 50_000, cap: feeCap(total) });
  ok("a remainder of 60,000 over the price: shapeFee is the remainder, as the builder signs it", r2.ok && f2 === price + 60_000 && r2.fee === f2 && r2.tx?.outputs.length === 1);
  // A signer whose areas are 7,889 bytes on the first input and 1 on the next (csd-slh's new form), two coins.
  const slh: TxSigner = { addr: ME, areaBytes: [7_889, 1], signInputs: (_d, n) => Array.from({ length: n }, (_x, i) => "0x" + (i === 0 ? "ab".repeat(7_889) : "02")) };
  const two = [coin(30_000_000, 0), coin(25_000_000, 1)];
  const r3 = await buildSendVerified({ outputs: [{ to: RCPT, value: 40_000_000 }], utxos: two, verify: owned(two), signer: slh, ...AT });
  const s3 = shapeOf([{ value: 40_000_000, scriptPubkey: RCPT }], { type: "None" }, [7_889, 1]);
  ok("a signer of 7,889 and 1 byte areas over two coins: shapeFee is the builder's fee",
    r3.ok && r3.tx?.inputs.length === 2 && shapeFee(s3, { inputs: 2, total: 55_000_000, sumOut: 40_000_000, cap: feeCap(55_000_000) }) === r3.fee);
  ok("with no asked output the change is the one output: priced with it, holding MIN_OUTPUT_VALUE",
    (() => { const sole = shapeOf([], { type: "None" }, CURVE), p = nodeFeeFloor(bytesOf(sole, 1, true));
      return shapeFee(sole, { inputs: 1, total: p + MIN_OUTPUT_VALUE, sumOut: 0, cap: 1e8 }) === p && shapeFee(sole, { inputs: 1, total: p + MIN_OUTPUT_VALUE - 1, sumOut: 0, cap: 1e8 }) === null; })());
  ok("coins that do not pay the price: null", shapeFee(shape, { inputs: 1, total: 50_000 + price - 1, sumOut: 50_000, cap: 1e8 }) === null);
  ok("a cap under the price: null", shapeFee(shape, { inputs: 1, total: 100_000_000, sumOut: 50_000, cap: price - 1 }) === null);
  ok("inputs of 0 or above MAX_TX_INPUTS, or an amount that is not a safe integer: a RangeError",
    [{ inputs: 0 }, { inputs: MAX_TX_INPUTS + 1 }, { inputs: 1.5 }, { total: 1.5 }, { sumOut: -1 }, { cap: 2 ** 53 }].every((bad) =>
      throwsRange(() => shapeFee(shape, { inputs: 1, total: 100_000_000, sumOut: 50_000, cap: 1e8, ...bad }))));
  // Two coins whose areas are 7,889 bytes each put the shape past 10,000 bytes, where the price is per byte: the
  // input count then moves the fee.
  const wide: TxSigner = { addr: ME, areaBytes: [7_889, 7_889], signInputs: (_d, n) => Array.from({ length: n }, () => "0x" + "ab".repeat(7_889)) };
  const pair = [coin(30_000_000, 0), coin(25_000_000, 1)];
  const r4 = await buildSendVerified({ outputs: [{ to: RCPT, value: 40_000_000 }], utxos: pair, verify: owned(pair), signer: wide, ...AT });
  const s4 = shapeOf([{ value: 40_000_000, scriptPubkey: RCPT }], { type: "None" }, [7_889, 7_889]);
  const f4 = shapeFee(s4, { inputs: 2, total: 55_000_000, sumOut: 40_000_000, cap: feeCap(55_000_000) });
  ok("two inputs of 7,889-byte areas: shapeFee is the builder's per-byte fee, above the flat price",
    r4.ok && r4.tx?.inputs.length === 2 && f4 === r4.fee && f4 !== null && f4 > DEFAULT_MIN_FEE_TX && f4 === nodeFeeFloor(bytesOf(s4, 2, true)));
  ok("paired: MAX_TX_INPUTS inputs is a shape", typeof shapeFee(shape, { inputs: MAX_TX_INPUTS, total: 100_000_000, sumOut: 50_000, cap: 1e8 }) === "number");
}

console.log(`\n${fail === 0 ? "ALL PASS" : "FAILURES"}: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
