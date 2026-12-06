// Key derivation cross-language differential: csd-vectors' frozen derivation vectors, the refusals of the frozen
// function and seeded random slots, run through the shipping JS (csd-slh deriveSecret, signingSeed, slhKeygen) and the
// independent Python reference (derive_ref.py, with its own SLH-DSA key generation), each against the vectors and
// against each other. Exits 1 on any disagreement. Run: node conformance/derive-crosslang.mjs (after pnpm -r build).
import { spawnSync } from "node:child_process";
import { hb, hx } from "../packages/codec/dist/index.js";
import { deriveSecret, signingSeed, slhKeygen } from "../packages/slh/dist/index.js";
import { KEY_DERIVATION_DOORWAY, KEY_DERIVATION_PHRASES, KEY_RECORD_KEYS } from "../packages/vectors/dist/index.js";

let pass = 0, fail = 0;
const ok = (name, c, detail = "") => { if (c) pass++; else { fail++; console.error(`  FAIL ${name} ${detail}`); } };

// One slot as the job carries it: hex for bytes, numbers and booleans as they are, so a refusal of a non-integer
// reaches both implementations unchanged.
const slotJob = (seed64, kind, index, generation, address) => ({ seed64, kind, index, generation, address });
const toSlot = (j) => {
  const s = { kind: j.kind, index: j.index, generation: j.generation };
  if (j.address !== null && j.address !== undefined) s.address = hb(j.address);
  return s;
};
const jsSecret = (j) => { try { return hx(deriveSecret(hb(j.seed64), toSlot(j))); } catch { return "refused"; } };
const jsSeed = (s) => { try { return hx(signingSeed(hb(s))); } catch { return "refused"; } };

const vectorSlots = KEY_DERIVATION_PHRASES.flatMap((p) => p.cases.map((c) => c.slot.kind === 1
  ? slotJob(p.seed64, 1, c.slot.index, 0, null)
  : slotJob(p.seed64, 2, 0, c.slot.generation, c.slot.address)));
const vectorCases = KEY_DERIVATION_PHRASES.flatMap((p) => p.cases);

const S = KEY_DERIVATION_PHRASES[0].seed64, A1 = "0x751e76e8199196d454941c45d1b3a323f1433bd6";
const ascii40 = hx(new TextEncoder().encode(A1.slice(2)));
const refusals = [
  ["kind 0", slotJob(S, 0, 0, 0, null)], ["kind 3", slotJob(S, 3, 0, 0, null)],
  ["kind 1 with an address", slotJob(S, 1, 0, 0, A1)], ["kind 1 with generation 1", slotJob(S, 1, 0, 1, null)],
  ["kind 2 without an address", slotJob(S, 2, 0, 0, null)], ["kind 2 with index 1", slotJob(S, 2, 1, 0, A1)],
  ["address of 19 bytes", slotJob(S, 2, 0, 0, A1.slice(0, 40))], ["address as 40 hex characters", slotJob(S, 2, 0, 0, ascii40)],
  ["seed of 63 bytes", slotJob(S.slice(0, 128), 1, 0, 0, null)], ["index 2^32", slotJob(S, 1, 2 ** 32, 0, null)],
  ["index -1", slotJob(S, 1, -1, 0, null)], ["generation 2^32", slotJob(S, 2, 0, 2 ** 32, A1)],
  ["generation -1", slotJob(S, 2, 0, -1, A1)], ["index true", slotJob(S, 1, true, 0, null)], ["index 1.5", slotJob(S, 1, 1.5, 0, null)],
];
const badSecrets = [["secret of 31 bytes", "0x" + "00".repeat(31)], ["secret of 64 bytes", "0x" + "00".repeat(64)]];

// Seeded random slots (a fixed xorshift, so a failure reproduces): any seed, both kinds, the whole u32 range.
let st = 0x9e3779b9;
const rnd = () => { st ^= st << 13; st >>>= 0; st ^= st >>> 17; st ^= st << 5; st >>>= 0; return st; };
const rhex = (n) => "0x" + Array.from({ length: n }, () => (rnd() & 0xff).toString(16).padStart(2, "0")).join("");
const random = Array.from({ length: 200 }, (_, i) => i % 2 === 0
  ? slotJob(rhex(64), 1, rnd(), 0, null)
  : slotJob(rhex(64), 2, 0, rnd(), rhex(20)));

const phrase1 = KEY_DERIVATION_PHRASES[0].cases;
const keygenInputs = [...phrase1.map((c) => c.seed48), KEY_DERIVATION_DOORWAY.seed48, ...KEY_RECORD_KEYS.map((k) => k.keygenInput)];
const job = {
  slots: [...vectorSlots, ...refusals.map(([, j]) => j), ...random],
  secrets: [...vectorCases.map((c) => c.secret32), KEY_DERIVATION_DOORWAY.secret32, ...badSecrets.map(([, s]) => s)],
  keygen: keygenInputs,
};
const py = spawnSync("python3", ["-I", new URL("./derive_ref.py", import.meta.url).pathname], { input: JSON.stringify(job), encoding: "utf8" });
if (py.status !== 0) { console.error("derive_ref.py failed:", py.stderr); process.exit(1); }
const p = JSON.parse(py.stdout);

for (const [i, c] of vectorCases.entries()) {
  const js = jsSecret(vectorSlots[i]);
  const name = `vector ${i} (kind ${c.slot.kind})`;
  ok(`${name}: JS secret32`, js === c.secret32, js);
  ok(`${name}: Python secret32`, p.secrets[i] === c.secret32, p.secrets[i]);
  ok(`${name}: JS and Python seed48`, jsSeed(c.secret32) === c.seed48 && p.seeds[i] === c.seed48);
}
for (const [k, [name, j]] of refusals.entries()) {
  const i = vectorSlots.length + k;
  ok(`refused by both: ${name}`, jsSecret(j) === "refused" && p.secrets[i] === "refused", `JS ${jsSecret(j)}, Python ${p.secrets[i]}`);
}
for (const [k, j] of random.entries()) {
  const i = vectorSlots.length + refusals.length + k;
  const js = jsSecret(j);
  ok(`random slot ${k}: JS and Python agree`, js !== "refused" && js === p.secrets[i], `JS ${js}, Python ${p.secrets[i]}`);
}
const d = vectorCases.length;
ok("Doorway's secret: JS and Python give its frozen seed", jsSeed(KEY_DERIVATION_DOORWAY.secret32) === KEY_DERIVATION_DOORWAY.seed48 && p.seeds[d] === KEY_DERIVATION_DOORWAY.seed48);
for (const [k, [name, s]] of badSecrets.entries()) ok(`refused by both: ${name}`, jsSeed(s) === "refused" && p.seeds[d + 1 + k] === "refused");

const wantPubs = [...phrase1.map((c) => c.pub32), KEY_DERIVATION_DOORWAY.pub32, ...KEY_RECORD_KEYS.map((k) => k.pub32)];
for (const [i, seed] of keygenInputs.entries()) {
  const js = hx(slhKeygen(hb(seed)).publicKey);
  ok(`key generation ${i}: the library and the independent Python give the vector's public key`, js === wantPubs[i] && p.pubs[i] === wantPubs[i], `JS ${js}, Python ${p.pubs[i]}`);
}

console.log(`derive-crosslang: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
