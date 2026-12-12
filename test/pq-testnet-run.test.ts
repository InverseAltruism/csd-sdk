// conformance/pq-testnet-run.mjs offline, against a stand-in node that answers the routes the run reads (/rules, /key,
// /utxos, /tx, /block, /tx/submit) and keeps the forms of upstream's check_inputs_pq for one address per transaction:
// below H the old form only; from H a bound address in the new form by its committed key and refused in the old form,
// an unbound one by a key that hashes to it; from H no output under the floor. It mines a block whenever the run polls.
// What it pins is the run: the six steps in order, each read back, and a failure whenever the node does not do what
// upstream's candidate must, answers wrongly, or the heights move under it.
//   pnpm exec tsx test/pq-testnet-run.test.ts   (offline; signs with SLH-DSA, a few minutes)
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  COINBASE_TXID, COINBASE_VOUT, MIN_FEE_PROPOSE, POW_LIMIT_BITS, KEY_RECORD_DOMAIN, KEY_RECORD_URI, concatBytes, hb, headerHash, hx, merkleRoot,
  serialize, sighash, sigTreeRoot, txid, u64, type Tx,
} from "../packages/codec/src/index.js";
import { addrFromPriv, keyCommitment, newAddress, recoverSigner } from "../packages/crypto/src/index.js";
import { parseSigArea, verifyTxDigest } from "../packages/slh/src/index.js";
import type { NodeTxJson } from "../packages/tx/src/index.js";
import { KEY_DERIVATION_PHRASES } from "../packages/vectors/src/index.js";
import { MAX_TEST_TIP, MIN_COIN, REFUSED_PORTS, checkTarget, nodeOf, parseCli, phraseSeed, runKeys, runSteps, type RunNode } from "../conformance/pq-testnet-run.mjs";

let pass = 0;
const ok = (name: string) => { pass++; console.log(`  ok ${name}`); };

const PRIV = "0x" + "2a".repeat(32);
const A = addrFromPriv(PRIV);
const SEED = hb(KEY_DERIVATION_PHRASES[0]!.seed64);
const H = 40, K = 30, MIN_OUTPUT = 10_000;
const NODE_FEE = { per_tx: 100_000, per_byte: 10 };

type Coin = { value: number; owner: string; height: number; coinbase: boolean };
type Mined = { hash: string; height: number; json: unknown };
interface Quirks {
  oldFormForBound?: "take" | "refuse-otherwise"; hideKey?: boolean; tipAt?: number; noHeight?: boolean; rulesH?: number; rulesK?: number;
  /** the funding coins are paid in this block (1 by default); until then every /utxos read mines a block */
  fundAt?: number;
  /** every /tx read mines a block */
  mineOnTx?: boolean;
  /** the nth mined transaction of the run (1-based) is mined with one bit of input 0's signature changed */
  tamperNth?: number;
  /** the nth submitted transaction waits in the pool until the next block is `until` */
  delayNth?: { n: number; until: number };
  /** records mined from H leave /key as it was */
  staleKeyFromH?: boolean;
  /** each block is served with a header that does not hash to its hash */
  badHeaderHash?: boolean;
  /** each block's header carries another merkle root (and is served under that header's hash) */
  badMerkle?: boolean;
  /** A is bound before the run starts */
  preBound?: boolean;
  /** once A is bound, /rules names another H */
  moveHOnceBound?: boolean;
  /** the nth read of the tip (1-based) first mines blocks up to height `to` */
  tipJump?: { read: number; to: number };
  /** the nth read of /rules (1-based) names `next` as the next block, whatever the tip says */
  rulesNext?: { read: number; next: number };
}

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
/** The transaction with one bit of input 0's signature changed: the old form's signature, or the new form's. */
const tampered = (tx: Tx): Tx => {
  const area = hb(tx.inputs[0]!.scriptSig).slice();
  area[area.length > 99 ? 100 : 10]! ^= 1;
  return { ...tx, inputs: tx.inputs.map((i, n) => (n === 0 ? { ...i, scriptSig: hx(area) } : i)) };
};

/** The stand-in node. `fund` coins are paid to their owners by the coinbase of block `q.fundAt` (1 by default). */
function standIn(fund: { owner: string; value: number }[], q: Quirks = {}) {
  const coins = new Map<string, Coin>(), keys = new Map<string, { commitment: string; txid: string; height: number }>();
  const mined = new Map<string, Mined>(), blocks = new Map<string, unknown>();
  let height = 0, prev = "0x" + "00".repeat(32), pool: Tx[] = [], minedCount = 0;
  const submitted: string[] = [];
  const fundAt = q.fundAt ?? 1;
  const op = (id: string, vout: number) => `${id}:${vout}`;
  function mine() {
    const h = height + 1;
    const waiting = q.delayNth ? pool.filter((t) => submitted.indexOf(txid(t)) === q.delayNth!.n - 1 && h < q.delayNth!.until) : [];
    const txs = pool.filter((t) => !waiting.includes(t)).map((t) => (q.tamperNth === ++minedCount ? Object.assign(tampered(t), { author: (t as Tx & { author: string }).author }) : t));
    const cbOuts = fund.length && h === fundAt ? fund.map((f) => ({ value: f.value, scriptPubkey: f.owner })) : [{ value: 1, scriptPubkey: "0x" + "99".repeat(20) }];
    const cb: Tx = { version: 1, locktime: 0, app: { type: "None" }, outputs: cbOuts, inputs: [{ prevTxid: COINBASE_TXID, vout: COINBASE_VOUT, scriptSig: hx(u64(h)) }] };
    if (h >= H) cb.inputs[0]!.scriptSig = hx(concatBytes(u64(h), Uint8Array.of(1), hb(sigTreeRoot([cb, ...txs]))));
    const all = [cb, ...txs];
    const header = { version: h >= H ? 2 : 1, prev, merkle: q.badMerkle ? "0x" + "00".repeat(32) : merkleRoot(all.map(txid)), time: 1_800_000_000 + h * 120, bits: POW_LIMIT_BITS, nonce: 0 };
    const hash = headerHash(header);
    for (const tx of all) {
      const id = txid(tx);
      for (const i of tx.inputs) coins.delete(op(i.prevTxid, i.vout));
      tx.outputs.forEach((o, v) => coins.set(op(id, v), { value: Number(o.value), owner: o.scriptPubkey, height: h, coinbase: tx === cb }));
      mined.set(id, { hash, height: h, json: txJson(tx) });
      const app = tx.app;
      if (tx !== cb && app.type === "Propose" && app.domain === KEY_RECORD_DOMAIN && app.uri === KEY_RECORD_URI && tx.locktime === K && h >= K && !(q.staleKeyFromH && h >= H)) {
        const author = (tx as Tx & { author: string }).author;
        if (h >= H || !keys.has(author)) keys.set(author, { commitment: app.payloadHash, txid: id, height: h });
      }
    }
    const served = q.badHeaderHash ? { ...header, nonce: 1 } : header;
    blocks.set(hash, { ok: true, hash, height: h, header: served, txs: all.map(txJson) });
    height = h; prev = hash; pool = waiting;
  }
  /** upstream's check_inputs_pq, one address per transaction, the fee a record or a node asks, and the output floor. */
  function admit(tx: Tx): string | null {
    const next = height + 1, pq = next >= H;
    const ins = tx.inputs.map((i) => coins.get(op(i.prevTxid, i.vout)));
    if (ins.some((c) => !c) || tx.inputs.some((i) => pool.some((p) => p.inputs.some((x) => x.prevTxid === i.prevTxid && x.vout === i.vout)))) return "missing utxo";
    if (pq && tx.outputs.some((o) => Number(o.value) < MIN_OUTPUT)) return `output below the floor of ${MIN_OUTPUT}`;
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
  let tipReads = 0, rulesReads = 0;
  const tipHeight = () => {
    if (q.tipJump && ++tipReads === q.tipJump.read) while (height < q.tipJump.to) mine();
    return q.tipAt ?? height;
  };
  const node: RunNode = {
    client: {
      tip: async () => { const h = tipHeight(); return { tip: prev, height: h, chainwork: "0" }; },
      tx: async (id) => {
        if (q.mineOnTx) mine();
        const m = mined.get(id.toLowerCase());
        if (!m) { if (pool.some((p) => txid(p) === id)) mine(); return { ok: false, txid: id, err: "not found" }; }
        return { ok: true, txid: id, block_hash: m.hash, height: m.height, tx: m.json as never };
      },
      blockByHash: async (hash) => blocks.get(hash) as never,
      utxos: async (addr) => {
        if (height < fundAt) mine();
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
        mine();
        const next = q.rulesNext && ++rulesReads === q.rulesNext.read ? q.rulesNext.next : height + 1, named = !q.noHeight;
        const h = q.moveHOnceBound && keys.has(A) ? H + 1 : (q.rulesH ?? H);
        return { ok: true, next_height: next, switch_on_height: named ? h : null, key_records_from: named ? (q.rulesK ?? K) : null, new_rules: named && next >= H,
          node_min_fee: next >= H ? NODE_FEE : null, min_output: next >= H ? MIN_OUTPUT : 0 };
      }
      const addr = path.slice("/key/".length);
      const key = q.hideKey ? undefined : keys.get(addr.toLowerCase());
      return { ok: true, address: addr, tip_height: height, key_records_from: q.noHeight ? null : K, key: key ?? null, pending: null };
    },
  };
  if (q.preBound) keys.set(A, { commitment: "0x" + "11".repeat(32), txid: "0x" + "22".repeat(32), height: 1 });
  if (fundAt === 1) mine();
  const fundTx = () => [...mined].find(([, m]) => m.height === fundAt)![0];
  return { node, keys, submitted, fundTx, height: () => height };
}

const quiet: string[] = [];
const FUND = [{ owner: A, value: 1_000_000_000 }];
const cfg = (coin?: string) => ({ priv: PRIV, seed64: SEED, coin: coin === undefined ? undefined : { txid: coin, vout: 0 }, waitMs: 5_000, pollMs: 0 });
const failsWith = async (p: Promise<void>, re: RegExp) => { try { await p; return "passed"; } catch (e) { return re.test((e as Error).message) ? "matched" : (e as Error).message; } };
/** The run against a stand-in with `q`; the reason it failed must match `re`, and `sent` sends must have been made. */
async function refuses(q: Quirks, re: RegExp, sent?: number, opts: { fund?: typeof FUND; waitMs?: number } = {}) {
  const s = standIn(opts.fund ?? FUND, q);
  const c = { ...cfg(), ...(opts.waitMs ? { waitMs: opts.waitMs } : {}) };
  assert.equal(await failsWith(runSteps(s.node, c, (l) => quiet.push(l)), re), "matched");
  if (sent !== undefined) assert.equal(s.submitted.length, sent, `sends made: ${s.submitted.length}`);
}

console.log("pq-testnet-run against the stand-in node:");
const k = runKeys(PRIV, SEED);
{
  const s = standIn(FUND);
  const log: string[] = [];
  await runSteps(s.node, cfg(), (l) => log.push(l));
  assert.deepEqual(log.filter((l) => /^ok \d/.test(l)).map((l) => l.slice(0, 4)), ["ok 1", "ok 2", "ok 3", "ok 4", "ok 5", "ok 6"], log.join("\n"));
  assert.equal(s.keys.get(A)?.commitment, keyCommitment(hx(k.gen1.publicKey)));
  assert.equal(s.keys.get(k.n), undefined);
  assert.equal(s.submitted.length, 6);
  assert.ok(log.some((l) => l.includes(`the coin ${s.fundTx()}:0`)), "the run names the coin it found");
  ok("an honest node: the six steps pass in order, the coin found by the run, A ends on generation 1, N has no record, six sends (one refused)");
}
{
  const s = standIn(FUND);
  const log: string[] = [];
  await runSteps(s.node, cfg(s.fundTx()), (l) => log.push(l));
  assert.ok(log.some((l) => l.startsWith("ok 6")));
  ok("the same with the coin named by --coin");
}

console.log("what the node must do:");
await refuses({ oldFormForBound: "take" }, /TOOK an old-form spend of a bound address.*is now bound to generation 0/);
ok("a node that takes an old-form spend of a bound address fails step 3, and the failure says A is bound");
await refuses({ oldFormForBound: "refuse-otherwise" }, /refused the old-form spend for another reason: fee below/);
ok("a node that refuses it for another reason fails step 3: the refusal must be the key rule's");
await refuses({ hideKey: true }, /\/key\/A to name generation 0.*may now be bound/, 1, { waitMs: 1_000 });
ok("a node whose /key does not count the record fails step 1, and says A may be bound");

console.log("what the node must answer (each read-back check):");
await refuses({ tamperNth: 1 }, /the key record is not signed in the old form by A's key/);
ok("step 1: a mined record served with another signature fails the old-form check");
await refuses({ delayNth: { n: 1, until: H } }, /the key record was mined at 40, outside \[K, H\)/);
ok("step 1: a record mined at H fails the height check");
await refuses({ tamperNth: 2 }, /the mined payment is not one new-form signature of generation 0/);
ok("step 2: a payment mined with another signature fails the new-form check (its block still binds)");
await refuses({ tamperNth: 3 }, /N's spend is not signed in the new form by the key N is the hash of/);
ok("step 4: N's spend mined with another signature fails its check");
await refuses({ tamperNth: 4 }, /the two-coin spend is not two inputs with one new-form signature/);
ok("step 5: the two-coin spend mined with another signature fails its check");
await refuses({ tamperNth: 5 }, /the change of key is not generation 1's record signed by generation 0/);
ok("step 6: the change of key mined with another signature fails its check");
await refuses({ staleKeyFromH: true }, /\/key\/A to name generation 1.*is now bound to generation 0/, undefined, { waitMs: 1_000 });
ok("step 6: a /key that keeps generation 0 fails the read-back of the change of key");
await refuses({ badHeaderHash: true }, /its header does not hash to/);
ok("a block whose header does not hash to its hash fails the read-back");
await refuses({ badMerkle: true }, /block \d+: body-mismatch/);
ok("a block whose body does not bind to its header fails the read-back");
await refuses({ preBound: true }, /A already has a key record: take a fresh test address/, 0);
ok("an address already bound: refused before anything is sent");

console.log("the heights and the target:");
await refuses({ tipAt: MAX_TEST_TIP }, /not a test network's .*nothing sent/, 0);
await refuses({ noHeight: true }, /names no H below .*nothing sent/, 0);
await refuses({ rulesH: MAX_TEST_TIP }, /names no H below .*nothing sent/, 0);
await refuses({ rulesK: H }, /names no H below .*K above 0 and below it.*nothing sent/, 0);
ok("a tip or H at mainnet's height, no H and K, or K not below H: refused before anything is sent");
{
  const s = standIn(FUND);
  for (let i = 0; i < H; i++) await s.node.get("/rules");
  assert.equal(await failsWith(runSteps(s.node, cfg(), (l) => quiet.push(l)), /at or past H 40: start the network with a higher H/), "matched");
  assert.equal(s.submitted.length, 0);
  ok("a network already past H: refused before the key record is sent");
}
await refuses({ fundAt: H - 3, mineOnTx: true }, /the key record: the next block \d+ is no longer in \(K 30, H 40\): nothing sent/, 0);
ok("H reached while the record is built: refused right before the send, nothing sent");
// /rules is read, then the tip: a tip that reached H - 1 between the two reads means the next block is H.
await refuses({ tipJump: { read: 2, to: H - 1 } }, /the key record: the next block 40 is no longer in \(K 30, H 40\): nothing sent/, 0);
ok("the tip read right before the send has reached H - 1 while /rules still said otherwise: refused, nothing sent");
// The other way round: /rules, read right before the send, names H as the next block while the tip lags. Read 30 is
// that read in this stand-in (each /rules read mines a block, and the run waits for the tip to reach K); at another
// index the message differs and the check fails.
await refuses({ rulesNext: { read: 30, next: H } }, /the key record: the next block 40 is no longer in \(K 30, H 40\): nothing sent/, 0);
ok("/rules read right before the send names H as the next block while the tip lags: refused, nothing sent");
await refuses({ moveHOnceBound: true }, /the payment: \/rules now names H 41 and K 30, not 40 and 30: nothing sent/, 1);
ok("H moved after step 1: the next send is refused");

console.log("the coin the run finds:");
await refuses({}, /A holds 2 coins \(.*:0 1000000000, .*:1 500000000\): name one with --coin/, 0, { fund: [...FUND, { owner: A, value: 500_000_000 }] });
ok("two coins at A: refused, both listed, nothing sent");
await refuses({}, new RegExp(`holds ${MIN_COIN - 1}, less than ${MIN_COIN}`), 0, { fund: [{ owner: A, value: MIN_COIN - 1 }] });
ok(`a coin under ${MIN_COIN}: refused, nothing sent`);

console.log("its inputs:");
{
  const p = KEY_DERIVATION_PHRASES[0]!;
  assert.equal(p.passphrase, "");
  assert.equal(hx(phraseSeed(`  ${p.mnemonic.replaceAll(" ", "\n")} `)), p.seed64);
  ok("the phrase's seed is BIP-39's (the derivation vectors' first phrase), whitespace as typed");
  assert.equal(k.n, p.cases.find((c) => c.slot.kind === 1 && c.slot.index === 0)!.newAddress);
  ok("N is the phrase's kind-1 address of index 0 in the derivation vectors");
  const dir = mkdtempSync(join(tmpdir(), "csd-pq-run-test-"));
  writeFileSync(join(dir, "phrase"), p.mnemonic + "\n");
  writeFileSync(join(dir, "key"), PRIV.slice(2) + "\n");
  const files = ["--phrase-file", join(dir, "phrase"), "--priv-file", join(dir, "key")];
  assert.throws(() => parseCli([], {}), /no node/);
  assert.throws(() => parseCli(["--rpc", "http://127.0.0.1:1"], {}), /are required/);
  assert.throws(() => parseCli(["--rpc", "http://127.0.0.1:1", ...files, "--coin", "12:0"], {}), /<txid>:<vout>/);
  ok("the command line refuses a missing node, missing files and a coin that is not <txid>:<vout>");
  for (const host of ["10.0.0.5", "192.168.1.2", "example.com", "[::1]", "127.0.0.2"])
    assert.throws(() => parseCli(["--rpc", `http://${host}:28901`, ...files], {}), /is not loopback/, host);
  assert.throws(() => checkTarget("https://127.0.0.1:28901"), /http on loopback only/);
  for (const port of REFUSED_PORTS) assert.throws(() => parseCli(["--rpc", `http://127.0.0.1:${port}`, ...files], {}), /is a live unit's or the mining node's/, String(port));
  assert.deepEqual(REFUSED_PORTS, [8789, 8790, 8795, 28902]);
  ok("--rpc off loopback, not http, or on port 8789, 8790, 8795 or 28902: refused before any request");
  const honest = parseCli(["--rpc", "http://127.0.0.1:28901", ...files], {});
  assert.equal(honest.coin, undefined);
  assert.equal(honest.waitMs, 14_400_000);
  assert.equal(parseCli(["--rpc", "http://localhost:28901", ...files, "--coin", `${"ab".repeat(32)}:1`], {}).coin?.vout, 1);
  ok("paired: http://127.0.0.1:28901 and http://localhost:28901 pass; with no --coin the run finds it; each wait 14,400 s by default");
  rmSync(dir, { recursive: true });
}
console.log("its two HTTP paths refuse a redirect:");
{
  // Two loopback servers on ports the system picks: `target` answers JSON and counts what reaches it; `hop` answers every
  // request with a redirect to the same path at `target`, as a node could to move a signed transaction elsewhere.
  const listen = (srv: Server) => new Promise<string>((go) => srv.listen(0, "127.0.0.1", () => go(`http://127.0.0.1:${(srv.address() as { port: number }).port}`)));
  const reached: string[] = [];
  const target = createServer((req, res) => { reached.push(`${req.method} ${req.url}`); req.resume(); res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ ok: true, txid: "0x" + "00".repeat(32), next_height: 1 })); });
  const targetUrl = await listen(target);
  const hop = createServer((req, res) => { req.resume(); res.statusCode = Number(req.url?.includes("submit") ? 307 : 308); res.setHeader("location", `${targetUrl}${req.url}`); res.end(); });
  const hopUrl = await listen(hop);
  try {
    const viaHop = nodeOf(hopUrl);
    await assert.rejects(viaHop.get("/rules"));
    await assert.rejects(viaHop.client.submit({ version: 1 }));
    assert.deepEqual(reached, [], `followed a redirect: ${reached.join(", ")}`);
    ok("a 308 on /rules and a 307 on /tx/submit: both refused, nothing reaches the redirect's target");
    const direct = nodeOf(targetUrl);
    assert.equal(((await direct.get("/rules")) as { next_height: number }).next_height, 1);
    assert.equal((await direct.client.submit({ version: 1 })).ok, true);
    assert.deepEqual(reached, ["GET /rules", "POST /tx/submit"]);
    ok("paired: the same two requests to a node that answers them pass");
  } finally {
    await new Promise((go) => hop.close(go));
    await new Promise((go) => target.close(go));
  }
}
console.log(`pq-testnet-run: ${pass} passed`);
