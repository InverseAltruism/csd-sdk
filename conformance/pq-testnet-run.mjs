#!/usr/bin/env node
// The signer on a test network: csd-tx's builders signing through csd-slh's transaction signer, sent to a node of
// upstream's post-quantum candidate run with a test height (its scripts/height.sh with KEEP=1), each step read back from
// the node's /key, /tx and the block. It SENDS transactions: a test network only. It refuses a node whose tip is at or
// above MAX_TEST_TIP (mainnet is far above it) or that names no H and K in /rules.
//
//   node conformance/pq-testnet-run.mjs --rpc <node url> --phrase-file <file> --priv-file <file> --coin <txid:vout>
//     [--expiry <epoch>] [--wait <seconds>]
//
// The test address A is the curve key's (--priv-file: 64 hex digits); --coin is a coin of A that is no young reward.
// The phrase (--phrase-file: the BIP-39 words, no passphrase) gives A's kind-2 keys of generations 0 and 1 and the
// kind-1 key of index 0, whose new address is N. The node's next block must lie in [K, H) at the start. The steps:
//   1. before H, A's key record for generation 0, signed in the old form: mined, and /key counts it from K;
//   2. from H, a payment from A to N signed in the new form by generation 0: mined;
//   3. an old-form spend of A by the curve key: refused by the node, for that reason;
//   4. N's first spend, in the new form by its own key: mined;
//   5. a change of A's key to generation 1, signed in the new form by generation 0: mined, and /key names it.
// Exit 0 when all five pass, 1 on the first failure, 2 on a usage error before any request.
import { pbkdf2Sync } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { MIN_FEE_PROPOSE, hb, headerHash, hx, serialize, sighash } from "../packages/codec/dist/index.js";
import { CsdClient, rpcHeaderToHeader, rpcTxToTx, verifyInputValues } from "../packages/client/dist/index.js";
import { addrFromPriv, isValidPriv, keyCommitment, newAddress, recoverSigner } from "../packages/crypto/dist/index.js";
import { bindBlockTxs } from "../packages/light/dist/index.js";
import { KIND_ADDRESS, KIND_NEW_ADDRESS, deriveKey, parseSigArea, slhTxSigner, verifyTxDigest } from "../packages/slh/dist/index.js";
import { buildKeyRecordVerified, buildSendVerified } from "../packages/tx/dist/index.js";

/** A node whose tip is at or above this is no test network of upstream's height script. */
export const MAX_TEST_TIP = 10_000;
/** What the node answers for an old-form spend of a bound address (upstream src/state/utxo.rs, check_inputs_pq). */
export const OLD_KEY_REFUSAL = /its old key signs nothing/;
/** What A pays N in step 2. */
export const PAY_N = 2_000_000;
const NAME = "pq-testnet-run";
const USAGE = `usage: node conformance/${NAME}.mjs --rpc <node url> --phrase-file <file> --priv-file <file> --coin <txid:vout> [--expiry <epoch>] [--wait <seconds>]`;

/** BIP-39's seed of a phrase with no passphrase: PBKDF2-HMAC-SHA512, 2,048 rounds, over the NFKD forms. */
export function phraseSeed(phrase) {
  const words = String(phrase).trim().split(/\s+/).join(" ").normalize("NFKD");
  return new Uint8Array(pbkdf2Sync(words, "mnemonic", 2048, 64, "sha512"));
}

/** The run's keys and addresses from the curve key and the phrase's seed. */
export function runKeys(priv, seed64) {
  const a = addrFromPriv(priv);
  const gen0 = deriveKey(seed64, { kind: KIND_ADDRESS, address: hb(a), generation: 0 });
  const gen1 = deriveKey(seed64, { kind: KIND_ADDRESS, address: hb(a), generation: 1 });
  const own = deriveKey(seed64, { kind: KIND_NEW_ADDRESS, index: 0 });
  return { a, n: newAddress(hx(own.publicKey)), gen0, gen1, own };
}

class StepFailure extends Error {}
const must = (cond, why) => { if (!cond) throw new StepFailure(why); };
const isHeightNum = (x) => Number.isSafeInteger(x) && x >= 0;

/** The node's price for a transaction of `bytes` from H: the larger of its flat floor and its floor per byte. */
const priceOf = (rules, bytes) => Math.max(rules.node_min_fee.per_tx, rules.node_min_fee.per_byte * bytes);

/**
 * The five steps against `node`: { client } a CsdClient (or its shape), and get(path) for /rules and /key as JSON.
 * `cfg`: { priv, seed64, coin: { txid, vout }, expiry?, waitMs, pollMs }. Logs one line per check; throws StepFailure
 * on the first that fails, naming the step.
 */
export async function runSteps(node, cfg, log) {
  const { client } = node;
  const k = runKeys(cfg.priv, cfg.seed64);
  const commit0 = keyCommitment(hx(k.gen0.publicKey)), commit1 = keyCommitment(hx(k.gen1.publicKey));
  const sleep = (ms) => new Promise((go) => setTimeout(go, ms));
  async function until(what, read) {
    const end = Date.now() + cfg.waitMs;
    for (;;) {
      const v = await read();
      if (v) return v;
      must(Date.now() < end, `waited ${cfg.waitMs / 1000} s for ${what}`);
      await sleep(cfg.pollMs);
    }
  }
  const rules = async () => {
    const r = await node.get("/rules");
    must(r?.ok === true && isHeightNum(r.next_height), "/rules did not answer");
    return r;
  };
  const keyOf = async (addr) => {
    const r = await node.get(`/key/${addr}`);
    must(r?.ok === true, `/key/${addr} did not answer`);
    return r;
  };
  // A key record's expiry: --expiry, else csd-tx's default (keyRecordExpiry of the next block).
  const expiry = cfg.expiry === undefined ? {} : { expiresEpoch: cfg.expiry };
  const coinsOf = async (addr) => (await client.utxos(addr)).utxos.filter((u) => u.confirmations >= 1);
  const verify = (ins) => verifyInputValues(client, ins);

  log(`A ${k.a} (the curve key's), N ${k.n} (the phrase's new address of index 0)`);
  const r0 = await rules();
  const tip = await client.tip();
  must(isHeightNum(tip?.height) && tip.height < MAX_TEST_TIP, `the node's tip ${tip?.height} is not a test network's (at or above ${MAX_TEST_TIP}): nothing sent`);
  const H = r0.switch_on_height, K = r0.key_records_from;
  must(isHeightNum(H) && H > 0 && isHeightNum(K) && K > 0 && K <= H, `/rules names no H and K (switch_on_height ${H}, key_records_from ${K}): nothing sent`);
  log(`H ${H}, K ${K}, next block ${r0.next_height}`);
  must((await keyOf(k.a)).key === null, `A already has a key record: take a fresh test address`);
  must((await keyOf(k.n)).key === null, `N already has a key record`);

  /** The mined transaction `id`, read back: /tx names its block, the block's header hashes to its hash, its body binds
   *  to the header's merkle root (from H with the coinbase's signature root, so every signature area is the block's). */
  async function readBack(id) {
    const info = await until(`${id} in a block`, async () => { const t = await client.tx(id); return t?.ok && isHeightNum(t.height) ? t : null; });
    const b = await client.blockByHash(info.block_hash);
    must(b.height === info.height, `the block of ${id} is at ${b.height}, /tx says ${info.height}`);
    const header = rpcHeaderToHeader(b.header);
    must(headerHash(header).toLowerCase() === String(b.hash).toLowerCase(), `block ${b.height}: its header does not hash to ${b.hash}`);
    const bound = bindBlockTxs(b.txs, { height: b.height, hash: b.hash, header, chainwork: 0n }, H);
    must(bound.ok, `block ${b.height}: ${bound.kind ?? ""} ${bound.reason ?? ""}`);
    const t = bound.txs.find((x) => x.txid === id.toLowerCase());
    must(t, `block ${b.height} does not hold ${id}`);
    const tx = rpcTxToTx(t.json);
    log(`  ${id} mined at ${b.height}, read back from /tx and the block`);
    return { tx, height: b.height };
  }
  const areaOf = (tx, i) => parseSigArea(hb(tx.inputs[i].scriptSig));
  const newFormBy = (tx, pub) => {
    const a = areaOf(tx, 0);
    return a?.form === "new" && hx(a.pub) === hx(pub) && verifyTxDigest(hb(sighash(tx)), a.sig, a.pub) &&
      tx.inputs.slice(1).every((_, i) => areaOf(tx, i + 1)?.form === "same");
  };
  async function send(built, what) {
    must(built.ok, `${what}: the builder refused: ${built.error}`);
    const s = await client.submit(built.nodeJson);
    must(s?.ok === true, `${what}: the node refused it: ${s?.err ?? "no answer"}`);
    log(`  ${what}: sent ${built.txid}`);
    return built.txid;
  }
  /** A build at the node's price for its final size: built again until the fee covers the signed bytes. */
  async function priced(build, rules) {
    let fee = rules.node_min_fee.per_tx;
    for (let round = 0; round < 3; round++) {
      const r = await build(fee);
      if (!r.ok) return r;
      const want = priceOf(rules, serialize(r.tx).length);
      if (r.fee >= want) {
        must(r.change === 0 || r.change >= rules.min_output, `the change ${r.change} is under the least output ${rules.min_output}`);
        return r;
      }
      fee = want;
    }
    throw new StepFailure("the fee did not settle in three builds");
  }

  // 1. Before H: A's key record, old form.
  log("1. before H: A's key record for generation 0, signed in the old form");
  const r1 = await until(`the next block to reach K ${K}`, async () => { const r = await rules(); return r.next_height >= K ? r : null; });
  must(r1.next_height < H, `the next block ${r1.next_height} is at or past H ${H}: start the network with a higher H`);
  const coin = await until(`the coin ${cfg.coin.txid}:${cfg.coin.vout} confirmed`, async () =>
    (await coinsOf(k.a)).find((u) => u.txid.toLowerCase() === cfg.coin.txid.toLowerCase() && u.vout === cfg.coin.vout));
  const id1 = await send(await buildKeyRecordVerified({ pub32: hx(k.gen0.publicKey), ...expiry,
    next: { height: r1.next_height, keyRecordsFrom: K }, utxos: [coin], priv: cfg.priv, verify }), "the key record");
  const m1 = await readBack(id1);
  must(m1.height >= K && m1.height < H, `the key record was mined at ${m1.height}, outside [K, H)`);
  must(areaOf(m1.tx, 0)?.form === "old" && recoverSigner(m1.tx.inputs[0].scriptSig, sighash(m1.tx)) === k.a, "the key record is not signed in the old form by A's key");
  must(m1.tx.app.type === "Propose" && m1.tx.app.payloadHash === commit0, "the mined record does not commit to generation 0");
  await until("/key/A to name generation 0", async () => {
    const r = await keyOf(k.a);
    return r.key_records_from === K && r.key?.commitment === commit0 && r.key.txid === id1 && r.key.height === m1.height;
  });
  log(`ok 1: /key/A names generation 0 (${commit0}) from the record at ${m1.height}, counted from K ${K}`);

  // 2. From H: a payment from A in the new form.
  log("2. from H: A pays N, signed in the new form by generation 0");
  const r2 = await until(`the next block to reach H ${H}`, async () => { const r = await rules(); return r.new_rules === true ? r : null; });
  const signerA = slhTxSigner(k.gen0, k.a);
  const coinsA = await until("a confirmed coin of A", async () => { const c = await coinsOf(k.a); return c.length ? c : null; });
  const id2 = await send(await priced((fee) => buildSendVerified({ outputs: [{ to: k.n, value: PAY_N }], fee, utxos: coinsA, verify, signer: signerA }), r2), "the payment");
  const m2 = await readBack(id2);
  must(m2.height >= H, `the payment was mined at ${m2.height}, below H`);
  must(newFormBy(m2.tx, k.gen0.publicKey), "the mined payment is not one new-form signature of generation 0, then the byte 2");
  must((await keyOf(k.a)).key?.commitment === commit0, "/key/A no longer names generation 0");
  log(`ok 2: the payment is in block ${m2.height} with our hedged new-form signature`);

  // 3. An old-form spend of the bound address: refused.
  log("3. an old-form spend of A by the curve key: the node must refuse it");
  const r3 = await rules();
  const coinsA3 = await until("a confirmed coin of A", async () => { const c = await coinsOf(k.a); return c.length ? c : null; });
  const old = await priced((fee) => buildSendVerified({ outputs: [{ to: k.n, value: PAY_N }], fee, utxos: coinsA3, verify, priv: cfg.priv }), r3);
  must(old.ok, `the old-form spend: the builder refused: ${old.error}`);
  const s3 = await client.submit(old.nodeJson);
  must(s3?.ok !== true, `the node TOOK an old-form spend of a bound address (${old.txid})`);
  must(OLD_KEY_REFUSAL.test(String(s3?.err ?? "")), `the node refused the old-form spend for another reason: ${s3?.err ?? "no answer"}`);
  const t3 = await client.tx(old.txid);
  must(!(t3?.ok && isHeightNum(t3.height)), "the refused spend is in a block");
  must((await keyOf(k.a)).key?.commitment === commit0, "/key/A changed");
  log(`ok 3: refused: ${s3.err}`);

  // 4. N's first spend, new form by its own key.
  log("4. N's first spend, signed in the new form by the key N is the hash of");
  const r4 = await rules();
  const coinsN = await until("N's coin confirmed", async () => { const c = await coinsOf(k.n); return c.length ? c : null; });
  const totalN = coinsN.reduce((s, c) => s + c.value, 0);
  const signerN = slhTxSigner(k.own, k.n);
  const id4 = await send(await priced((fee) => buildSendVerified({ outputs: [{ to: k.a, value: totalN - fee }], fee, utxos: coinsN, verify, signer: signerN }), r4), "N's spend");
  const m4 = await readBack(id4);
  const a4 = areaOf(m4.tx, 0);
  must(newFormBy(m4.tx, k.own.publicKey) && a4 && newAddress(hx(a4.pub)) === k.n, "N's spend is not signed in the new form by the key N is the hash of");
  must((await keyOf(k.n)).key === null, "/key/N names a key");
  log(`ok 4: N's spend is in block ${m4.height}`);

  // 5. A changes its key to generation 1, signed by generation 0.
  log("5. A's change of key to generation 1, signed in the new form by generation 0");
  const r5 = await rules();
  const coinsA5 = await until("a confirmed coin of A", async () => { const c = await coinsOf(k.a); return c.length ? c : null; });
  const id5 = await send(await buildKeyRecordVerified({ pub32: hx(k.gen1.publicKey), ...expiry,
    next: { height: r5.next_height, keyRecordsFrom: K }, fee: Math.max(MIN_FEE_PROPOSE, r5.node_min_fee.per_tx), utxos: coinsA5, verify, signer: signerA }), "the change of key");
  const m5 = await readBack(id5);
  must(newFormBy(m5.tx, k.gen0.publicKey) && m5.tx.app.type === "Propose" && m5.tx.app.payloadHash === commit1, "the change of key is not generation 1's record signed by generation 0");
  await until("/key/A to name generation 1", async () => {
    const r = await keyOf(k.a);
    return r.key?.commitment === commit1 && r.key.txid === id5 && r.key.height === m5.height;
  });
  log(`ok 5: /key/A names generation 1 (${commit1}) from the record at ${m5.height}`);
}

/** The options of the command line, or a thrown usage error. */
export function parseCli(argv, env) {
  const known = ["rpc", "phrase-file", "priv-file", "coin", "expiry", "wait"];
  const o = {};
  for (let i = 0; i < argv.length; i += 2) {
    const name = argv[i], v = argv[i + 1];
    if (!name?.startsWith("--") || !known.includes(name.slice(2)) || v === undefined) throw new Error(`unknown or incomplete option ${name ?? ""}`);
    o[name.slice(2)] = v;
  }
  const rpc = o.rpc ?? env.CSD_RPC;
  if (!rpc) throw new Error("no node: pass --rpc or set CSD_RPC");
  if (!o["phrase-file"] || !o["priv-file"] || !o.coin) throw new Error("--phrase-file, --priv-file and --coin are required");
  const m = /^(0x)?([0-9a-fA-F]{64}):([0-9]+)$/.exec(o.coin);
  if (!m) throw new Error("--coin must be <txid>:<vout>");
  const priv = "0x" + readFileSync(o["priv-file"], "utf8").trim().replace(/^0x/, "");
  if (!isValidPriv(priv)) throw new Error("--priv-file must hold a secp256k1 key, 64 hex digits");
  const phrase = readFileSync(o["phrase-file"], "utf8").trim();
  if (phrase.split(/\s+/).length < 12) throw new Error("--phrase-file must hold a BIP-39 phrase");
  const num = (v, what) => { if (v === undefined) return undefined; if (!/^[0-9]+$/.test(v) || !Number.isSafeInteger(Number(v))) throw new Error(`${what} must be a whole number`); return Number(v); };
  return { rpc, priv, seed64: phraseSeed(phrase), coin: { txid: "0x" + m[2].toLowerCase(), vout: Number(m[3]) },
    expiry: num(o.expiry, "--expiry"), waitMs: (num(o.wait, "--wait") ?? 3600) * 1000, pollMs: 2_000 };
}

async function main() {
  let cfg;
  try { cfg = parseCli(process.argv.slice(2), process.env); } catch (e) { console.error(`${NAME}: ${e.message}\n${USAGE}`); process.exit(2); }
  const base = cfg.rpc.replace(/\/+$/, "");
  const client = new CsdClient({ baseUrl: base, timeoutMs: 20_000, retries: 2 });
  const get = async (path) => {
    const r = await fetch(`${base}${path}`, { signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new Error(`GET ${path} → HTTP ${r.status}`);
    return r.json();
  };
  try {
    await runSteps({ client, get }, cfg, (line) => console.log(line));
    console.log(`${NAME}: ALL PASS: 5 of 5 steps`);
  } catch (e) {
    console.error(`${NAME}: FAIL: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
