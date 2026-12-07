// Block rule of the post-quantum height, cross-language: the signature tree over csd-vectors' RFC 9162 reference
// entries and over seeded random entry lists, a block's signature root over seeded random blocks, and the coinbase
// rule's verdict on honest and broken coinbases, through the shipping JS (csd-codec sigTreeRootOfEntries and
// sigTreeRoot, csd-light bindBlockTxs) and the independent Python reference (pqblock_ref.py, which reads each
// transaction from its bytes). Exits 1 on any disagreement. Run: node conformance/pqblock-crosslang.mjs (after pnpm -r build).
import { spawnSync } from "node:child_process";
import { COINBASE_TXID, COINBASE_VOUT, hb, headerHash, hx, merkleRoot, serialize, sigTreeRoot, sigTreeRootOfEntries, txid, u64 } from "../packages/codec/dist/index.js";
import { bindBlockTxs } from "../packages/light/dist/index.js";
import { SIG_TREE_RFC9162 } from "../packages/vectors/dist/index.js";

let pass = 0, fail = 0;
const ok = (name, c, detail = "") => { if (c) pass++; else { fail++; console.error(`  FAIL ${name} ${detail}`); } };

let st = 0x2545f491;
const rnd = () => { st ^= st << 13; st >>>= 0; st ^= st >>> 17; st ^= st << 5; st >>>= 0; return st; };
const rbytes = (n) => Uint8Array.from({ length: n }, () => rnd() & 0xff);

const spend = (i) => ({ version: 1, inputs: [{ prevTxid: hx(rbytes(32)), vout: rnd() % 4, scriptSig: hx(rbytes(rnd() % 120)) }],
  outputs: [{ value: 1 + (rnd() % 1_000_000), scriptPubkey: hx(rbytes(20)) }], locktime: i, app: { type: "None" } });
const areaOf = (height, root, memo = 0, version = 1) => {
  const r = new Uint8Array(41 + memo);
  r.set(u64(height), 0); r[8] = version; r.set(hb(root), 9); r.set(rbytes(memo), 41);
  return r;
};
const coinbase = (area, version = 1) => ({ version, inputs: [{ prevTxid: COINBASE_TXID, vout: COINBASE_VOUT, scriptSig: hx(area) }],
  outputs: [{ value: 5_000_000_000, scriptPubkey: hx(rbytes(20)) }], locktime: 0, app: { type: "None" } });
const toRpc = (tx) => ({ txid: txid(tx), version: tx.version, locktime: tx.locktime, app: { type: "None" },
  inputs: tx.inputs.map((i) => ({ prev_txid: i.prevTxid, vout: i.vout, script_sig: i.scriptSig })),
  outputs: tx.outputs.map((o) => ({ value: o.value, script_pubkey: o.scriptPubkey })) });

const trees = [...SIG_TREE_RFC9162.roots.map((_, i) => SIG_TREE_RFC9162.entries.slice(0, i + 1)), [],
  ...Array.from({ length: 60 }, () => Array.from({ length: rnd() % 40 }, () => hx(rbytes(rnd() % 50))))];
const blocks = Array.from({ length: 40 }, (_, k) => [coinbase(areaOf(k + 1, "0x" + "00".repeat(32))), ...Array.from({ length: rnd() % 20 }, (_, i) => spend(i))]);

// Coinbase cases: each a block whose transactions are served as built; `served` changes a body after the merkle root
// is taken from the built one (a signature byte, which the txid leaves out).
const H = 300_000;
const cases = [];
const add = (name, txs, height, want, served = txs) => cases.push({ name, txs, height, want, served });
for (let k = 0; k < 30; k++) {
  const rest = Array.from({ length: rnd() % 12 }, (_, i) => spend(i));
  const root = sigTreeRoot([coinbase(new Uint8Array(41)), ...rest]);
  const cb = coinbase(areaOf(H + k, root, rnd() % 216));
  add(`random block ${k}, honest`, [cb, ...rest], H + k, "ok");
  if (rest.length) {
    const j = rnd() % rest.length, bad = structuredClone(rest);
    const s = hb(bad[j].inputs[0].scriptSig.length > 2 ? bad[j].inputs[0].scriptSig : "0x00");
    s[s.length - 1] ^= 1; bad[j].inputs[0].scriptSig = hx(s);
    add(`random block ${k}, a signature byte changed`, [cb, ...rest], H + k, "root", [cb, ...bad]);
  }
}
{
  const rest = [spend(0), spend(1)], root = sigTreeRoot([coinbase(new Uint8Array(41)), ...rest]);
  add("another height in the coinbase", [coinbase(areaOf(H + 1, root)), ...rest], H, "height");
  add("version byte 2", [coinbase(areaOf(H, root, 0, 2)), ...rest], H, "version-byte");
  add("coinbase transaction version 2", [coinbase(areaOf(H, root), 2), ...rest], H, "coinbase-version");
  add("an area of 40 bytes", [coinbase(areaOf(H, root).slice(0, 40)), ...rest], H, "area-length");
  add("an area of 257 bytes", [coinbase(areaOf(H, root, 216)), ...rest], H, "area-length");
  add("an area of 256 bytes", [coinbase(areaOf(H, root, 215)), ...rest], H, "ok");
  add("the first transaction not a coinbase", [...rest], H, "not-coinbase");
  const twoIn = coinbase(areaOf(H, root));
  twoIn.inputs.push({ prevTxid: hx(rbytes(32)), vout: 0, scriptSig: "0x" });
  add("a coinbase with a second input", [twoIn, ...rest], H, "not-coinbase");
  add("a coinbase alone", [coinbase(areaOf(H, SIG_TREE_RFC9162.empty))], H, "ok");
}
const key = (r) => r.ok ? "ok" : /not a coinbase/.test(r.reason) ? "not-coinbase" : /coinbase's version is/.test(r.reason) ? "coinbase-version"
  : /bytes, not 41/.test(r.reason) ? "area-length" : /height/.test(r.reason) ? "height" : /version byte/.test(r.reason) ? "version-byte"
  : /signature root/.test(r.reason) ? "root" : `other: ${r.reason}`;

const job = {
  trees,
  blocks: blocks.map((b) => b.map((t) => hx(serialize(t)))),
  coinbases: cases.map((c) => ({ height: c.height, txs: c.served.map((t) => hx(serialize(t))) })),
};
const py = spawnSync("python3", ["-I", new URL("./pqblock_ref.py", import.meta.url).pathname], { input: JSON.stringify(job), encoding: "utf8" });
if (py.status !== 0) { console.error("pqblock_ref.py failed:", py.stderr); process.exit(1); }
const p = JSON.parse(py.stdout);

for (const [i, es] of trees.entries()) {
  const js = sigTreeRootOfEntries(es.map(hb));
  const want = i < SIG_TREE_RFC9162.roots.length ? SIG_TREE_RFC9162.roots[i] : i === SIG_TREE_RFC9162.roots.length ? SIG_TREE_RFC9162.empty : js;
  ok(`tree ${i} (${es.length} entries): JS, Python${i <= SIG_TREE_RFC9162.roots.length ? " and the reference" : ""} agree`, js === p.trees[i] && js === want, `JS ${js}, Python ${p.trees[i]}`);
}
for (const [i, b] of blocks.entries()) ok(`block ${i} (${b.length} transactions): JS and Python give one root`, sigTreeRoot(b) === p.roots[i], `JS ${sigTreeRoot(b)}, Python ${p.roots[i]}`);
for (const [i, c] of cases.entries()) {
  const header = { version: 2, prev: "0x" + "00".repeat(32), merkle: merkleRoot(c.txs.map(txid)), time: 0, bits: 0, nonce: 0 };
  const js = key(bindBlockTxs(c.served.map(toRpc), { height: c.height, hash: headerHash(header), header, chainwork: 0n }, H));
  ok(`coinbase rule, ${c.name}: JS and Python say ${c.want}`, js === c.want && p.verdicts[i] === c.want, `JS ${js}, Python ${p.verdicts[i]}`);
}

console.log(`pqblock-crosslang: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
