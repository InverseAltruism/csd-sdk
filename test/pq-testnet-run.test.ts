// conformance/pq-testnet-run.mjs offline, against a stand-in node that answers the routes the run reads (/rules, /key,
// /utxos, /tx, /block, /tx/submit) and keeps the forms of upstream's check_inputs_pq for one address per transaction:
// below H the old form only; from H a bound address in the new form by its committed key and refused in the old form,
// an unbound one by a key that hashes to it. It mines a block whenever the run polls. What it pins is the run: the five
// steps in order, each read back, and a failure whenever the node does not do what upstream's candidate must.
//   pnpm exec tsx test/pq-testnet-run.test.ts   (offline; signs with SLH-DSA, about a minute)
import assert from "node:assert/strict";
import {
  COINBASE_TXID, COINBASE_VOUT, MIN_FEE_PROPOSE, POW_LIMIT_BITS, KEY_RECORD_DOMAIN, KEY_RECORD_URI, concatBytes, hb, headerHash, hx, merkleRoot,
  serialize, sighash, sigTreeRoot, txid, u64, type Tx,
} from "../packages/codec/src/index.js";
import { addrFromPriv, keyCommitment, newAddress, recoverSigner } from "../packages/crypto/src/index.js";
import { parseSigArea, verifyTxDigest } from "../packages/slh/src/index.js";
import type { NodeTxJson } from "../packages/tx/src/index.js";
import { KEY_DERIVATION_PHRASES } from "../packages/vectors/src/index.js";
import { MAX_TEST_TIP, parseCli, phraseSeed, runKeys, runSteps, type RunNode } from "../conformance/pq-testnet-run.mjs";

let pass = 0;
const ok = (name: string) => { pass++; console.log(`  ok ${name}`); };

const PRIV = "0x" + "2a".repeat(32);
const A = addrFromPriv(PRIV);
const SEED = hb(KEY_DERIVATION_PHRASES[0]!.seed64);
const H = 40, K = 30;
const NODE_FEE = { per_tx: 100_000, per_byte: 10 };

type Coin = { value: number; owner: string; height: number; coinbase: boolean };
type Mined = { hash: string; height: number; json: unknown };
interface Quirks { oldFormForBound?: "take" | "refuse-otherwise"; hideKey?: boolean; tipAt?: number; noHeight?: boolean }

const txJson = (tx: Tx) => ({
  txid: txid(tx), version: tx.version, locktime: tx.locktime,
  inputs: tx.inputs.map((i) => ({ prev_txid: i.prevTxid, vout: i.vout, script_sig: i.scriptSig })),
  outputs: tx.outputs.map((o) => ({ value: o.value, script_pubkey: o.scriptPubkey })),
  app: tx.app.type === "Propose" ? { type: "Propose", domain: tx.app.domain, payload_hash: tx.app.payloadHash, uri: tx.app.uri, expires_epoch: tx.app.expiresEpoch }
    : tx.app.type === "Attest" ? { type: "Attest", proposal_id: tx.app.proposalId, score: tx.app.score, confidence: tx.app.confidence } : { type: "None" },
});
const fromSubmit = (j: NodeTxJson): Tx => {
  const a = j.app as { Propose?: { domain: string; payload_hash: number[]; uri: string; expires_epoch: number } } | "None";
  return {
    version: j.version, locktime: j.locktime,
    inputs: j.inputs.map((i) => ({ prevTxid: hx(Uint8Array.from(i.prevout.txid)), vout: i.prevout.vout, scriptSig: hx(Uint8Array.from(i.script_sig)) })),
    outputs: j.outputs.map((o) => ({ value: o.value, scriptPubkey: hx(Uint8Array.from(o.script_pubkey)) })),
    app: a === "None" || !a.Propose ? { type: "None" }
      : { type: "Propose", domain: a.Propose.domain, payloadHash: hx(Uint8Array.from(a.Propose.payload_hash)), uri: a.Propose.uri, expiresEpoch: a.Propose.expires_epoch },
  };
};

/** The stand-in node. `fund` coins are paid to their owners by block 1's coinbase. */
function standIn(fund: { owner: string; value: number }[], q: Quirks = {}) {
  const coins = new Map<string, Coin>(), keys = new Map<string, { commitment: string; txid: string; height: number }>();
  const mined = new Map<string, Mined>(), blocks = new Map<string, unknown>();
  let height = 0, prev = "0x" + "00".repeat(32), pool: Tx[] = [];
  const submitted: string[] = [];
  const op = (id: string, vout: number) => `${id}:${vout}`;
  function mine(txs: Tx[]) {
    const h = height + 1;
    const cbOuts = fund.length && h === 1 ? fund.map((f) => ({ value: f.value, scriptPubkey: f.owner })) : [{ value: 1, scriptPubkey: "0x" + "99".repeat(20) }];
    const cb: Tx = { version: 1, locktime: 0, app: { type: "None" }, outputs: cbOuts, inputs: [{ prevTxid: COINBASE_TXID, vout: COINBASE_VOUT, scriptSig: hx(u64(h)) }] };
    if (h >= H) cb.inputs[0]!.scriptSig = hx(concatBytes(u64(h), Uint8Array.of(1), hb(sigTreeRoot([cb, ...txs]))));
    const all = [cb, ...txs];
    const header = { version: h >= H ? 2 : 1, prev, merkle: merkleRoot(all.map(txid)), time: 1_800_000_000 + h * 120, bits: POW_LIMIT_BITS, nonce: 0 };
    const hash = headerHash(header);
    for (const tx of all) {
      const id = txid(tx);
      for (const i of tx.inputs) coins.delete(op(i.prevTxid, i.vout));
      tx.outputs.forEach((o, v) => coins.set(op(id, v), { value: Number(o.value), owner: o.scriptPubkey, height: h, coinbase: tx === cb }));
      mined.set(id, { hash, height: h, json: txJson(tx) });
      const app = tx.app;
      if (tx !== cb && app.type === "Propose" && app.domain === KEY_RECORD_DOMAIN && app.uri === KEY_RECORD_URI && h >= K) {
        const author = (tx as Tx & { author: string }).author;
        if (h >= H || !keys.has(author)) keys.set(author, { commitment: app.payloadHash, txid: id, height: h });
      }
    }
    blocks.set(hash, { ok: true, hash, height: h, header, txs: all.map(txJson) });
    height = h; prev = hash; pool = [];
  }
  /** upstream's check_inputs_pq, one address per transaction, and the fee a record or a node asks. */
  function admit(tx: Tx): string | null {
    const next = height + 1, pq = next >= H;
    const ins = tx.inputs.map((i) => coins.get(op(i.prevTxid, i.vout)));
    if (ins.some((c) => !c) || tx.inputs.some((i) => pool.some((p) => p.inputs.some((x) => x.prevTxid === i.prevTxid && x.vout === i.vout)))) return "missing utxo";
    const fee = ins.reduce((s, c) => s + c!.value, 0) - tx.outputs.reduce((s, o) => s + Number(o.value), 0);
    if (fee < 0) return "outputs exceed inputs";
    if (!pq && tx.app.type === "Propose" && fee < MIN_FEE_PROPOSE) return "fee too low for propose";
    if (pq && fee < Math.max(NODE_FEE.per_tx, NODE_FEE.per_byte * serialize(tx).length)) return "fee below this node's floor";
    const owner = ins[0]!.owner, digest = sighash(tx);
    if (ins.some((c) => c!.owner !== owner)) return "the stand-in takes one address per transaction";
    const first = parseSigArea(hb(tx.inputs[0]!.scriptSig)), bound = keys.get(owner);
    if (first?.form === "new") {
      if (!pq) return "bad scriptsig len";
      if (bound ? keyCommitment(hx(first.pub)) !== bound.commitment : newAddress(hx(first.pub)) !== owner) return "not the key this address's key record commits to";
      if (!verifyTxDigest(hb(digest), first.sig, first.pub)) return "bad signature";
      if (tx.inputs.slice(1).some((i) => i.scriptSig !== "0x02")) return "a later input of an address that signed in the new form carries the single byte 2";
    } else {
      if (pq && bound && q.oldFormForBound !== "take") return q.oldFormForBound === "refuse-otherwise" ? "fee below this node's floor" : "this address has a key record: its old key signs nothing for it";
      if (tx.inputs.some((i) => recoverSigner(i.scriptSig, digest) !== owner)) return "bad signature";
    }
    (tx as Tx & { author: string }).author = owner;
    return null;
  }
  const tipHeight = () => q.tipAt ?? height;
  const node: RunNode = {
    client: {
      tip: async () => ({ tip: prev, height: tipHeight(), chainwork: "0" }),
      tx: async (id) => {
        const m = mined.get(id.toLowerCase());
        if (!m) { if (pool.some((p) => txid(p) === id)) mine(pool); return { ok: false, txid: id, err: "not found" }; }
        return { ok: true, txid: id, block_hash: m.hash, height: m.height, tx: m.json as never };
      },
      blockByHash: async (hash) => blocks.get(hash) as never,
      utxos: async (addr) => {
        const utxos = [...coins].filter(([o, c]) => c.owner === addr.toLowerCase() && !pool.some((p) => p.inputs.some((i) => op(i.prevTxid, i.vout) === o)))
          .map(([o, c]) => ({ txid: o.split(":")[0]!, vout: Number(o.split(":")[1]), value: c.value, height: c.height, confirmations: height - c.height + 1, coinbase: c.coinbase }));
        return { ok: true, addr20: addr, count: utxos.length, confirmed_balance: 0, utxos };
      },
      submit: async (j) => {
        const tx = fromSubmit(j as NodeTxJson), id = txid(tx);
        submitted.push(id);
        const err = admit(tx);
        if (err) return { ok: false, txid: id, err };
        pool.push(tx);
        return { ok: true, txid: id };
      },
    },
    get: async (path) => {
      if (path === "/rules") {
        mine(pool);
        const next = height + 1, named = !q.noHeight;
        return { ok: true, next_height: next, switch_on_height: named ? H : null, key_records_from: named ? K : null, new_rules: named && next >= H,
          node_min_fee: next >= H ? NODE_FEE : null, min_output: next >= H ? 10_000 : 0 };
      }
      const addr = path.slice("/key/".length);
      const key = q.hideKey ? undefined : keys.get(addr.toLowerCase());
      return { ok: true, address: addr, tip_height: height, key_records_from: q.noHeight ? null : K, key: key ?? null, pending: null };
    },
  };
  mine([]);
  const fundTx = (blocks.get(prev) as { txs: { txid: string }[] }).txs[0]!.txid;
  return { node, keys, submitted, fundTx, height: () => height };
}

const quiet: string[] = [];
const cfgFor = (fundTx: string) => ({ priv: PRIV, seed64: SEED, coin: { txid: fundTx, vout: 0 }, waitMs: 5_000, pollMs: 0 });
const failsWith = async (p: Promise<void>, re: RegExp) => { try { await p; return "passed"; } catch (e) { return re.test((e as Error).message) ? "matched" : (e as Error).message; } };

console.log("pq-testnet-run against the stand-in node:");
const k = runKeys(PRIV, SEED);
{
  const s = standIn([{ owner: A, value: 1_000_000_000 }]);
  const log: string[] = [];
  await runSteps(s.node, cfgFor(s.fundTx), (l) => log.push(l));
  assert.deepEqual(log.filter((l) => /^ok \d/.test(l)).map((l) => l.slice(0, 4)), ["ok 1", "ok 2", "ok 3", "ok 4", "ok 5"], log.join("\n"));
  assert.equal(s.keys.get(A)?.commitment, keyCommitment(hx(k.gen1.publicKey)));
  assert.equal(s.keys.get(k.n), undefined);
  assert.equal(s.submitted.length, 5);
  ok("an honest node: the five steps pass in order, A ends on generation 1, N has no record, five sends (one refused)");
}
{
  const s = standIn([{ owner: A, value: 1_000_000_000 }], { oldFormForBound: "take" });
  assert.equal(await failsWith(runSteps(s.node, cfgFor(s.fundTx), (l) => quiet.push(l)), /TOOK an old-form spend of a bound address/), "matched");
  ok("a node that takes an old-form spend of a bound address fails step 3");
}
{
  const s = standIn([{ owner: A, value: 1_000_000_000 }], { oldFormForBound: "refuse-otherwise" });
  assert.equal(await failsWith(runSteps(s.node, cfgFor(s.fundTx), (l) => quiet.push(l)), /refused the old-form spend for another reason: fee below/), "matched");
  ok("a node that refuses it for another reason fails step 3: the refusal must be the key rule's");
}
{
  const s = standIn([{ owner: A, value: 1_000_000_000 }], { hideKey: true });
  assert.equal(await failsWith(runSteps(s.node, { ...cfgFor(s.fundTx), waitMs: 200 }, (l) => quiet.push(l)), /\/key\/A to name generation 0/), "matched");
  ok("a node whose /key does not count the record fails step 1");
}
{
  const s = standIn([{ owner: A, value: 1_000_000_000 }], { tipAt: MAX_TEST_TIP });
  assert.equal(await failsWith(runSteps(s.node, cfgFor(s.fundTx), (l) => quiet.push(l)), /not a test network's .*nothing sent/), "matched");
  assert.equal(s.submitted.length, 0);
  const n = standIn([{ owner: A, value: 1_000_000_000 }], { noHeight: true });
  assert.equal(await failsWith(runSteps(n.node, cfgFor(n.fundTx), (l) => quiet.push(l)), /names no H and K .*nothing sent/), "matched");
  assert.equal(n.submitted.length, 0);
  ok("a node at mainnet's height, or one that names no H and K: refused before anything is sent");
}
{
  const s = standIn([{ owner: A, value: 1_000_000_000 }]);
  for (let i = 0; i < H; i++) await s.node.get("/rules");
  assert.equal(await failsWith(runSteps(s.node, cfgFor(s.fundTx), (l) => quiet.push(l)), /at or past H 40: start the network with a higher H/), "matched");
  assert.equal(s.submitted.length, 0);
  ok("a network already past H: refused before the key record is sent");
}

console.log("its inputs:");
{
  const p = KEY_DERIVATION_PHRASES[0]!;
  assert.equal(p.passphrase, "");
  assert.equal(hx(phraseSeed(`  ${p.mnemonic.replaceAll(" ", "\n")} `)), p.seed64);
  ok("the phrase's seed is BIP-39's (the derivation vectors' first phrase), whitespace as typed");
  assert.equal(k.n, p.cases.find((c) => c.slot.kind === 1 && c.slot.index === 0)!.newAddress);
  ok("N is the phrase's kind-1 address of index 0 in the derivation vectors");
  assert.throws(() => parseCli([], {}), /no node/);
  assert.throws(() => parseCli(["--rpc", "http://127.0.0.1:1"], {}), /are required/);
  assert.throws(() => parseCli(["--rpc", "http://127.0.0.1:1", "--phrase-file", "x", "--priv-file", "x", "--coin", "12:0"], {}), /<txid>:<vout>/);
  ok("the command line refuses a missing node, missing files and a coin that is not <txid>:<vout>");
}
console.log(`pq-testnet-run: ${pass} passed`);
