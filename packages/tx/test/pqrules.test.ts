// csd-tx under the rules from H, the fork height: every new rule judged by the height of the block a transaction is
// built for, with H passed as `pqHeight` (csd-codec PQ_HEIGHT stays null). Upstream f4a47b3: the reward wait
// src/state/utxo.rs:965-970.
import { selectInputs, type Utxo } from "../src/index.js";
import { COINBASE_MATURITY } from "@inversealtruism/csd-codec";

let pass = 0, fail = 0;
const ok = (n: string, c: boolean) => { c ? pass++ : fail++; console.log(`  ${c ? "✅" : "❌"} ${n}`); };

const H = 200_000;
const coin = (value: number, i = 0, conf = 6, coinbase = false): Utxo => ({ txid: "0x" + (i + 1).toString(16).padStart(64, "0"), vout: 0, value, confirmations: conf, coinbase });
const big = [coin(100_000_000)];

console.log("which rules: H named needs the block's height; H null reads none:");
{
  let threw: unknown = null;
  try { selectInputs(big, 1, undefined, undefined, H); } catch (e) { threw = e; }
  ok("selectInputs with H named and no height throws a RangeError", threw instanceof RangeError);
  ok("paired: selectInputs with H named and a height selects", selectInputs(big, 1, undefined, H, H)?.total === 100_000_000);
  ok("an H of 0, -1 or 1.5 throws", [0, -1, 1.5].every((h) => { try { selectInputs(big, 1, undefined, H, h); return false; } catch (e) { return e instanceof RangeError; } }));
}

console.log("\nblock rewards from H: COINBASE_MATURITY confirmations:");
{
  const reward = (conf: number) => [coin(1_000_000, 0, conf, true)];
  ok("from H a reward with 99 confirmations is not selected", selectInputs(reward(COINBASE_MATURITY - 1), 1, undefined, H, H) === null);
  ok("paired: from H a reward with 100 confirmations is selected", selectInputs(reward(COINBASE_MATURITY), 1, undefined, H, H)?.total === 1_000_000);
  ok("below H, and with H null, a reward with 1 confirmation is selected",
    selectInputs(reward(1), 1, undefined, H - 1, H)?.total === 1_000_000 && selectInputs(reward(1), 1)?.total === 1_000_000);
  ok("from H a coin that is not a reward needs 1 confirmation as before", selectInputs([coin(1_000_000, 0, 1)], 1, undefined, H, H)?.total === 1_000_000);
}

console.log(`\n${fail === 0 ? "ALL PASS" : "FAILURES"}: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
