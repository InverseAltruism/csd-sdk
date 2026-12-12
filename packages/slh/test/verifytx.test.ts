// csd-slh verifyTx against the node's transaction rules at adb01e2 (src/state/utxo.rs, the mempool admission path):
// for every reason code, a transaction built here that the node refuses for exactly that reason; the honest paths
// before and from H (the old form, the new form, mixed addresses with the new form on an address's first input and
// the byte 2 on its later ones, key records on both sides of H); the node's order where two rules fail; and refusals of
// a malformed call. Transactions go through the codec's serialize and deserialize, the shape a reader of the node's
// bytes passes, except those the decoder's own limits refuse.
import { readFileSync } from "node:fs";
import {
  COINBASE_TXID, COINBASE_VOUT, KEY_RECORD_DOMAIN, KEY_RECORD_URI, MIN_FEE_ATTEST, MIN_FEE_PROPOSE, MIN_FEE_TX, MIN_OUTPUT_VALUE,
  SCRIPTSIG_NEW_BYTES, deserialize, hb, hexToBytes, hx, serialize, sighash, type App, type Tx,
} from "@inversealtruism/csd-codec";
import { addrFromPriv, buildScriptSig, hash160, keyCommitment, newAddress, signDigest } from "@inversealtruism/csd-crypto";
import { KEY_RECORD_BINDING_TX, KEY_RECORD_BINDING_TX_700 } from "@inversealtruism/csd-vectors";
import {
  TX_REFUSALS, newSigArea, sameSigArea, signTxDigest, slhKeygen, verifyTx, type SpentCoin, type TxRefusal, type TxVerdict,
} from "../src/index.js";

let pass = 0, fail = 0;
const ok = (n: string, c: boolean) => { c ? pass++ : fail++; console.log(`  ${c ? "✅" : "❌"} ${n}`); };
const throws = (f: () => unknown): boolean => { try { f(); return false; } catch { return true; } };

const produced = new Set<string>();
/** `want`: the refusal, or the fee of an admitted transaction. */
function expect(name: string, v: TxVerdict, want: TxRefusal | bigint): void {
  if (!v.ok) produced.add(v.code);
  const good = typeof want === "bigint" ? v.ok && v.fee === want : !v.ok && v.code === want;
  ok(`${name}: ${typeof want === "bigint" ? `admitted, fee ${want}` : want}`, good);
  if (!good) console.log(`     got ${v.ok ? `admitted, fee ${v.fee}` : v.code}`);
}

const V = JSON.parse(readFileSync(new URL("./vectors.json", import.meta.url), "utf8")) as { keys: { seed: string }[] };
const K1 = slhKeygen(hexToBytes(V.keys[0]!.seed)), K2 = slhKeygen(hexToBytes(V.keys[1]!.seed));
const PRIV_A = "0x" + "11".repeat(32), PRIV_B = "0x" + "22".repeat(32);
const A = addrFromPriv(PRIV_A), B = addrFromPriv(PRIV_B), N1 = newAddress(hx(K1.publicKey));
const C1 = keyCommitment(hx(K1.publicKey)), C2 = keyCommitment(hx(K2.publicKey));
const PAYEE = "0x" + "77".repeat(20);
const NONE: App = { type: "None" };
// K, the height key records count from, is 1,000 wherever H is named (a key record carries it in its locktime).
const BEFORE = { height: 1_000, pqHeight: null, keyRecordsFrom: null }, BELOW_H = { height: 999, pqHeight: 1_000, keyRecordsFrom: 1_000 };
const FROM_H = { height: 1_000, pqHeight: 1_000, keyRecordsFrom: 1_000 };
type At = { height: number; pqHeight: number | null; keyRecordsFrom: number | null };

const txOf = (nIn: number, outs: bigint[], app: App = NONE, version = 1): Tx => ({
  version,
  inputs: Array.from({ length: nIn }, (_, n) => ({ prevTxid: "0x" + (n + 1).toString(16).padStart(64, "0"), vout: n, scriptSig: "0x" })),
  outputs: outs.map((value) => ({ value, scriptPubkey: PAYEE })),
  locktime: 0,
  app,
});
const withAreas = (tx: Tx, areas: Uint8Array[]): Tx => ({ ...tx, inputs: tx.inputs.map((i, n) => ({ ...i, scriptSig: hx(areas[n]!) })) });
const oldArea = (tx: Tx, priv: string): Uint8Array => { const s = signDigest(sighash(tx), priv); return hb(buildScriptSig(s.sig64, s.pub33)); };
const slhArea = (tx: Tx, key: { publicKey: Uint8Array; secretKey: Uint8Array }): Uint8Array => newSigArea(key.publicKey, signTxDigest(hb(sighash(tx)), key.secretKey));
/** The transaction with every input signed in the old form by `priv`, the 99 bytes repeated. */
const signedOld = (tx: Tx, priv: string): Tx => { const a = oldArea(tx, priv); return withAreas(tx, tx.inputs.map(() => a)); };
const coin = (address: string, value: bigint, o: { coinbase?: boolean; height?: number } = {}): SpentCoin =>
  ({ address, value, coinbase: o.coinbase ?? false, height: o.height ?? 1 });
const wire = (tx: Tx): Tx => deserialize(serialize(tx));
const run = (tx: Tx, at: At, coins: (SpentCoin | null)[], keys: ReadonlyMap<string, string> = new Map()): TxVerdict => verifyTx(tx, { ...at, coins, keys });
const flip = (b: Uint8Array, at: number, x = 1): Uint8Array => { const c = b.slice(); c[at]! ^= x; return c; };
const fill = (n: number, first: number): Uint8Array => { const b = new Uint8Array(n).fill(0x5a); if (n > 0) b[0] = first; return b; };
const floorOf = (tx: Tx): bigint => { const n = BigInt(serialize(tx).length); return n > BigInt(MIN_FEE_TX) ? n : BigInt(MIN_FEE_TX); };
const propose = (o: Partial<{ domain: string; uri: string; payloadHash: string; expiresEpoch: number | bigint }> = {}): App =>
  ({ type: "Propose", domain: "csd.talk", uri: "hello", payloadHash: "0x" + "66".repeat(32), expiresEpoch: 40, ...o });
const attest = (proposalId = "0x" + "66".repeat(32)): App => ({ type: "Attest", proposalId, score: 1, confidence: 1 });

console.log("the honest paths before H (the 99-byte form, every input):");
{
  const t = signedOld(txOf(1, [90_000n]), PRIV_A);
  expect("one input, a payment paying no fee (the node's rules set no floor for it before H)", run(wire(t), BEFORE, [coin(A, 90_000n)]), 0n);
  const two = signedOld(txOf(2, [150_000n]), PRIV_A);
  expect("two inputs of one address, each with its 99 bytes", run(wire(two), BEFORE, [coin(A, 100_000n), coin(A, 60_000n)]), 10_000n);
  expect("the same, judged at H - 1 with H named", run(wire(two), BELOW_H, [coin(A, 100_000n), coin(A, 60_000n)]), 10_000n);
  const v2 = signedOld(txOf(1, [1n], NONE, 2), PRIV_A);
  expect("a version 2 and an output of 1: neither is read before H", run(wire(v2), BEFORE, [coin(A, 5n)]), 4n);
  expect("a reward spent the block after its own: no wait before H", run(wire(t), BEFORE, [coin(A, 90_000n, { coinbase: true, height: 999 })]), 0n);
  const rec = signedOld(txOf(1, [1_000_000_000n - BigInt(MIN_FEE_PROPOSE)], propose()), PRIV_A);
  expect("a record paying MIN_FEE_PROPOSE", run(wire(rec), BEFORE, [coin(A, 1_000_000_000n)]), BigInt(MIN_FEE_PROPOSE));
  const att = signedOld(txOf(1, [1_000_000_000n - BigInt(MIN_FEE_ATTEST)], attest()), PRIV_A);
  expect("an attestation paying MIN_FEE_ATTEST", run(wire(att), BEFORE, [coin(A, 1_000_000_000n)]), BigInt(MIN_FEE_ATTEST));
}

console.log("the honest paths from H:");
const BODY_N = txOf(2, [1_000_000n]);
const AREA_N = slhArea(BODY_N, K1);
const SIGNED_N = withAreas(BODY_N, [AREA_N, sameSigArea()]);
const FLOOR_N = floorOf(SIGNED_N);
const coinsN = (fee: bigint) => [coin(N1, 600_000n), coin(N1, 400_000n + fee)];
{
  expect("a new address: the new form on its first input, the byte 2 on its second, paying the floor exactly", run(wire(SIGNED_N), FROM_H, coinsN(FLOOR_N)), FLOOR_N);
  const t = signedOld(txOf(1, [90_000n]), PRIV_A);
  expect("an address with no key record in the old form, paying MIN_FEE_TX", run(wire(t), FROM_H, [coin(A, 100_000n)]), 10_000n);
  expect("a reward spent COINBASE_MATURITY blocks after its block", run(wire(t), FROM_H, [coin(A, 100_000n, { coinbase: true, height: 900 })]), 10_000n);
  const out = signedOld(txOf(1, [BigInt(MIN_OUTPUT_VALUE)]), PRIV_A);
  expect("an output of MIN_OUTPUT_VALUE", run(wire(out), FROM_H, [coin(A, 20_000n)]), 10_000n);
  const rec = signedOld(txOf(1, [90_000n], propose()), PRIV_A);
  expect("a record paying MIN_FEE_TX: the floors of before H are gone", run(wire(rec), FROM_H, [coin(A, 100_000n)]), 10_000n);
  const att = signedOld(txOf(1, [90_000n], attest()), PRIV_A);
  expect("an attestation paying MIN_FEE_TX", run(wire(att), FROM_H, [coin(A, 100_000n)]), 10_000n);
  const text = signedOld(txOf(1, [90_000n], propose({ uri: "a tab\tand a line\nfeed, é and \u0080", expiresEpoch: 2n ** 32n - 1n })), PRIV_A);
  expect("a text with tab, line feed and characters past ASCII, and an expiry of 2^32 - 1", run(wire(text), FROM_H, [coin(A, 100_000n)]), 10_000n);
}
// Mixed addresses: A (an old address whose key record commits to K1) and B (an old address with no record), in the order
// A, B, A, B: A's first input in the new form and its second the byte 2; B's 99 bytes on both.
const BODY_M = txOf(4, [1_000_000n]);
const AREA_M = slhArea(BODY_M, K1), OLD_B = oldArea(BODY_M, PRIV_B);
const SIGNED_M = withAreas(BODY_M, [AREA_M, OLD_B, sameSigArea(), OLD_B]);
const COINS_M = [coin(A, 400_000n), coin(B, 300_000n), coin(A, 200_000n), coin(B, 200_000n)];
expect("mixed addresses, the 1-and-2 layout for the bound address and the 99 bytes twice for the other", run(wire(SIGNED_M), FROM_H, COINS_M, new Map([[A, C1]])), 100_000n);

console.log("key records on both sides of H:");
{
  const record = (expiresEpoch: number | bigint = 40) => propose({ domain: KEY_RECORD_DOMAIN, uri: KEY_RECORD_URI, payloadHash: C1, expiresEpoch });
  const before = signedOld(txOf(1, [1_000_000_000n - BigInt(MIN_FEE_PROPOSE)], record()), PRIV_A);
  expect("before H, an address's key record in the old form paying MIN_FEE_PROPOSE", run(wire(before), BEFORE, [coin(A, 1_000_000_000n)]), BigInt(MIN_FEE_PROPOSE));
  const withK = (locktime: number): Tx => ({ ...txOf(1, [90_000n], record()), locktime });
  const from = signedOld(withK(FROM_H.keyRecordsFrom), PRIV_B);
  expect("from H, an unbound address's first key record (locktime K) in the old form paying MIN_FEE_TX", run(wire(from), FROM_H, [coin(B, 100_000n)]), 10_000n);
  for (const locktime of [0, FROM_H.keyRecordsFrom - 1, FROM_H.keyRecordsFrom + 1, 2 ** 32 - 1])
    expect(`from H, the same record with locktime ${locktime}, not K`, run(wire(signedOld(withK(locktime), PRIV_B)), FROM_H, [coin(B, 100_000n)]), "key-topic-not-key-record");
  expect("before H, the same record with locktime 0 is an ordinary record", run(wire(signedOld(withK(0), PRIV_B)), { ...BELOW_H, height: 999 }, [coin(B, 1_000_000_000n)]), 999_910_000n);
  // Section 3 where K is 700 and H 1,000, at 1,005: the node's maintainer's WHOLE_TX_700 is admitted, the frozen
  // locktime-0 body refused.
  const at1005 = { height: 1_005, pqHeight: 1_000, keyRecordsFrom: KEY_RECORD_BINDING_TX_700.keyRecordsFrom };
  const s3coin = [coin(KEY_RECORD_BINDING_TX.author, BigInt(KEY_RECORD_BINDING_TX.coin.value))];
  expect("from H, section 3 with locktime 700 where K is 700", run(deserialize(hb(KEY_RECORD_BINDING_TX_700.bytes)), at1005, s3coin), BigInt(KEY_RECORD_BINDING_TX_700.fee));
  expect("from H, the frozen section 3 (locktime 0) where K is 700", run(deserialize(hb(KEY_RECORD_BINDING_TX.bytes)), at1005, s3coin), "key-topic-not-key-record");
  const other = signedOld(txOf(1, [1_000_000_000n - BigInt(MIN_FEE_PROPOSE)], propose({ domain: KEY_RECORD_DOMAIN, uri: "slh-dsa-sha2-128" })), PRIV_A);
  expect("before H, another text in the key topic is an ordinary record", run(wire(other), BEFORE, [coin(A, 1_000_000_000n)]), BigInt(MIN_FEE_PROPOSE));
  expect("from H, the same record", run(wire(other), FROM_H, [coin(A, 1_000_000_000n)]), "key-topic-not-key-record");
  const otherAtK = signedOld({ ...txOf(1, [90_000n], propose({ domain: KEY_RECORD_DOMAIN, uri: "slh-dsa-sha2-128", payloadHash: C1 })), locktime: FROM_H.keyRecordsFrom }, PRIV_B);
  expect("from H, another text in the key topic with locktime K (beside the record above that K admits)", run(wire(otherAtK), FROM_H, [coin(B, 100_000n)]), "key-topic-not-key-record");
  const late = signedOld(txOf(1, [90_000n], record(2n ** 32n)), PRIV_B);
  expect("from H, a key record expiring past 2^32 - 1 (refused for the expiry, the earlier rule)", run(wire(late), FROM_H, [coin(B, 100_000n)]), "expiry-too-large");
}

console.log("a coinbase and the structure:");
{
  const cb: Tx = { ...txOf(1, [50n]), inputs: [{ prevTxid: COINBASE_TXID, vout: COINBASE_VOUT, scriptSig: hx(new Uint8Array(99)) }] };
  expect("one input spending the coinbase sentinel", run(wire(cb), BEFORE, [null]), "coinbase");
  expect("the same with no outputs: the coinbase test comes first", run({ ...cb, outputs: [] }, FROM_H, [null]), "coinbase");
  const two: Tx = { ...cb, inputs: [cb.inputs[0]!, { ...cb.inputs[0]!, prevTxid: "0x" + "01".repeat(32) }] };
  expect("the sentinel on one of two inputs is no coinbase: its coin is missing", run(wire(two), BEFORE, [null, null]), "missing-coin");
  const v2 = signedOld(txOf(1, [90_000n], NONE, 2), PRIV_A);
  expect("from H, version 2", run(wire(v2), FROM_H, [coin(A, 100_000n)]), "version");
  expect("from H, version 2 and no inputs: the version first", run({ ...v2, inputs: [] }, FROM_H, []), "version");
  expect("no inputs", run(txOf(0, [1n]), BEFORE, []), "no-inputs");
  expect("no inputs and no outputs: the inputs first", run(txOf(0, []), BEFORE, []), "no-inputs");
  expect("no outputs", run(signedOld(txOf(1, []), PRIV_A), BEFORE, [coin(A, 1n)]), "no-outputs");
  const big = withAreas(txOf(1, [1n]), [new Uint8Array(100_001)]);
  expect("over MAX_TX_BYTES encoded (before the area's length is read)", run(big, BEFORE, [coin(A, 2n)]), "too-large");
  const bigNew = withAreas(txOf(13, [1n]), Array.from({ length: 13 }, () => fill(SCRIPTSIG_NEW_BYTES, 1)));
  expect("from H, 13 new-form areas, over MAX_TX_BYTES", run(bigNew, FROM_H, Array.from({ length: 13 }, () => coin(A, 2n))), "too-large");
  const many = withAreas(txOf(513, [1n]), Array.from({ length: 513 }, () => fill(99, 64)));
  expect("513 inputs", run(many, BEFORE, Array.from({ length: 513 }, () => null)), "too-many-inputs");
  const outs = signedOld(txOf(1, Array.from({ length: 513 }, () => 1n)), PRIV_A);
  expect("513 outputs", run(outs, BEFORE, [coin(A, 1_000n)]), "too-many-outputs");
  for (const [name, at, area] of [
    ["before H, a 7,889-byte area", BEFORE, fill(SCRIPTSIG_NEW_BYTES, 1)], ["at H - 1, the new form", BELOW_H, AREA_N],
    ["before H, the single byte 2", BEFORE, sameSigArea()], ["from H, 98 bytes", FROM_H, fill(98, 64)],
    ["from H, 100 bytes", FROM_H, fill(100, 64)], ["from H, no bytes", FROM_H, new Uint8Array(0)], ["from H, 2 bytes", FROM_H, fill(2, 2)],
  ] as const) {
    expect(name, run(wire(withAreas(txOf(1, [10_000n]), [area])), at, [coin(A, 100_000n)]), "area-length");
  }
  const low = signedOld(txOf(1, [BigInt(MIN_OUTPUT_VALUE) - 1n, 50_000n]), PRIV_A);
  expect("from H, an output under MIN_OUTPUT_VALUE", run(wire(low), FROM_H, [coin(A, 100_000n)]), "output-below-floor");
  const dup = signedOld({ ...txOf(1, [10_000n]), inputs: [{ prevTxid: "0x" + "ab".repeat(32), vout: 3, scriptSig: "0x" }, { prevTxid: "0x" + "ab".repeat(32), vout: 3, scriptSig: "0x" }] }, PRIV_A);
  expect("one outpoint twice", run(wire(dup), BEFORE, [coin(A, 20_000n), coin(A, 20_000n)]), "duplicate-input");
  const spelled: Tx = { ...dup, inputs: [dup.inputs[0]!, { ...dup.inputs[1]!, prevTxid: "AB".repeat(32) }] };
  expect("one outpoint twice, the second txid in upper case without 0x: compared as bytes", run(spelled, FROM_H, [coin(A, 20_000n), coin(A, 20_000n)]), "duplicate-input");
}

console.log("the coins and the fee floor:");
{
  const t2 = signedOld(txOf(2, [10_000n]), PRIV_A);
  expect("before H, no coin for an input", run(wire(t2), BEFORE, [coin(A, 20_000n), null]), "missing-coin");
  expect("from H, no coin for an input", run(wire(t2), FROM_H, [null, coin(A, 20_000n)]), "missing-coin");
  const big = 2n ** 63n;
  expect("before H, inputs summing past 2^64 - 1", run(wire(t2), BEFORE, [coin(A, big), coin(A, big)]), "value-overflow");
  expect("from H, inputs summing past 2^64 - 1", run(wire(t2), FROM_H, [coin(A, big), coin(A, big)]), "value-overflow");
  const outs = signedOld(txOf(1, [big, big]), PRIV_A);
  expect("before H, outputs summing past 2^64 - 1", run(wire(outs), BEFORE, [coin(A, 1n)]), "value-overflow");
  expect("from H, outputs summing past 2^64 - 1", run(wire(outs), FROM_H, [coin(A, 1n)]), "value-overflow");
  const t1 = signedOld(txOf(1, [100_001n]), PRIV_A);
  expect("before H, outputs above the inputs", run(wire(t1), BEFORE, [coin(A, 100_000n)]), "outputs-exceed-inputs");
  expect("from H, outputs above the inputs", run(wire(t1), FROM_H, [coin(A, 100_000n)]), "outputs-exceed-inputs");
  const t = signedOld(txOf(1, [90_000n]), PRIV_A);
  expect("from H, a reward one block short of COINBASE_MATURITY", run(wire(t), FROM_H, [coin(A, 100_000n, { coinbase: true, height: 901 })]), "immature-reward");
  expect("from H, an ordinary coin of the block before", run(wire(t), FROM_H, [coin(A, 100_000n, { height: 999 })]), 10_000n);
  expect("from H, a fee of MIN_FEE_TX - 1", run(wire(t), FROM_H, [coin(A, 99_999n)]), "fee-below-floor");
  expect("from H, a new-form transaction one under its floor of MIN_FEE_TX", run(wire(SIGNED_N), FROM_H, coinsN(FLOOR_N - 1n)), "fee-below-floor");
  // 80 inputs of one address: over 10,000 bytes, so the floor is one a byte of the whole encoding.
  const wide = signedOld(txOf(80, [1_000_000n]), PRIV_A), size = BigInt(serialize(wide).length);
  ok(`the 80-input transaction is ${size} bytes, over MIN_FEE_TX`, size > BigInt(MIN_FEE_TX));
  const wideCoins = (fee: bigint) => Array.from({ length: 80 }, (_, n) => coin(A, n === 0 ? 1_000_000n + fee : 0n));
  expect("from H, 80 inputs paying one a byte exactly", run(wire(wide), FROM_H, wideCoins(size)), size);
  expect("from H, 80 inputs paying one a byte less one", run(wire(wide), FROM_H, wideCoins(size - 1n)), "fee-below-floor");
}

console.log("the 99-byte form:");
{
  const body = txOf(1, [90_000n]), good = oldArea(body, PRIV_A);
  const sigTag = good.slice(); sigTag[0] = 63;
  const pubTag = good.slice(); pubTag[65] = 32;
  for (const at of [BEFORE, FROM_H]) {
    const side = at === BEFORE ? "before H" : "from H";
    expect(`${side}, a first byte of 63`, run(wire(withAreas(body, [sigTag])), at, [coin(A, 100_000n)]), "old-sig-tag");
    expect(`${side}, byte 65 of 32`, run(wire(withAreas(body, [pubTag])), at, [coin(A, 100_000n)]), "old-pub-tag");
    expect(`${side}, B's signature on A's coin`, run(wire(signedOld(body, PRIV_B)), at, [coin(A, 100_000n)]), "pubkey-hash-mismatch");
    expect(`${side}, a bit of the signature flipped`, run(wire(withAreas(body, [flip(good, 10)])), at, [coin(A, 100_000n)]), "bad-ecdsa-signature");
  }
  // The same signature with s replaced by n - s: valid as ECDSA, refused by the node's low-S rule.
  const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
  const s = BigInt(hx(good.subarray(33, 65))), high = good.slice();
  high.set(hb((N - s).toString(16).padStart(64, "0")), 33);
  expect("before H, the high-S twin of a valid signature", run(wire(withAreas(body, [high])), BEFORE, [coin(A, 100_000n)]), "bad-ecdsa-signature");
  // A 33-byte key that is the byte 1 and an SLH-DSA key, on the coin of the address it hashes to (a new address).
  const k1 = new Uint8Array([1, ...K1.publicKey]), fake = new Uint8Array(99);
  fake[0] = 64; fake.fill(0x33, 1, 65); fake[65] = 33; fake.set(k1, 66);
  ok("that address is the new address of K1", hash160(k1) === N1);
  expect("from H, a key whose first byte is 1", run(wire(withAreas(body, [fake])), FROM_H, [coin(N1, 100_000n)]), "old-key-prefix");
  expect("before H, the same: no curve key", run(wire(withAreas(body, [fake])), BEFORE, [coin(N1, 100_000n)]), "bad-ecdsa-signature");
}

console.log("the forms by address, from H:");
{
  const n = (areas: Uint8Array[], keys: ReadonlyMap<string, string> = new Map(), coins = coinsN(1_000_000n)) => run(wire(withAreas(BODY_N, areas)), FROM_H, coins, keys);
  expect("the new form whose key is not the one the key record commits to", n([AREA_N, sameSigArea()], new Map([[N1, C2]])), "key-not-committed");
  expect("the new form on an address with no record that its key does not hash to", run(wire(SIGNED_N), FROM_H, [coin(B, 600_000n), coin(B, 1_400_000n)]), "pubkey-hash-mismatch");
  expect("the new form with a bit of its signature flipped", n([flip(AREA_N, 100), sameSigArea()]), "bad-slh-signature");
  expect("the new form with a bit of its key flipped, on the record's commitment of the flipped key",
    n([flip(AREA_N, 5), sameSigArea()], new Map([[N1, keyCommitment(hx(flip(AREA_N, 5).subarray(1, 33)))]])), "bad-slh-signature");
  expect("the new address's own key, also committed to by a key record", n([AREA_N, sameSigArea()], new Map([[N1, C1]])), 1_000_000n);
  const a = new Map([[A, C1]]);
  const oldA = oldArea(BODY_M, PRIV_A);
  expect("the old form on an address with a key record", run(wire(withAreas(BODY_M, [oldA, OLD_B, oldA, OLD_B])), FROM_H, COINS_M, a), "old-form-on-bound-address");
  expect("99 bytes of another layout on an address with a key record (the record is read first)",
    run(wire(withAreas(BODY_M, [fill(99, 0), OLD_B, sameSigArea(), OLD_B])), FROM_H, COINS_M, a), "old-form-on-bound-address");
  expect("the mixed transaction with A's record left out: its new-form key does not hash to A", run(wire(SIGNED_M), FROM_H, COINS_M), "pubkey-hash-mismatch");
  expect("the single byte 2 on an address's first input", n([sameSigArea(), AREA_N]), "first-input-form");
  const three = AREA_N.slice(); three[0] = 3;
  expect("7,889 bytes whose first byte is 3, the rest a valid area", n([three, sameSigArea()]), "first-input-form");
  expect("the single byte 0 on an address's first input", n([new Uint8Array(1), sameSigArea()]), "first-input-form");
  expect("the new form, then 99 bytes for the same address", n([AREA_N, fill(99, 64)]), "later-input-not-same");
  expect("the new form twice for one address", n([AREA_N, AREA_N]), "later-input-not-same");
  expect("the new form, then the single byte 3", n([AREA_N, Uint8Array.of(3)]), "later-input-not-same");
  const t2 = txOf(2, [10_000n]), old2 = oldArea(t2, PRIV_A);
  expect("the old form, then the single byte 2", run(wire(withAreas(t2, [old2, sameSigArea()])), FROM_H, [coin(A, 20_000n), coin(A, 20_000n)]), "later-input-not-old");
  expect("the old form, then a new-form area", run(wire(withAreas(t2, [old2, AREA_N])), FROM_H, [coin(A, 20_000n), coin(A, 20_000n)]), "later-input-not-old");
  expect("the old form, then 99 bytes of another layout", run(wire(withAreas(t2, [old2, fill(99, 0)])), FROM_H, [coin(A, 20_000n), coin(A, 20_000n)]), "old-sig-tag");
  expect("the old form twice, the 99 bytes repeated", run(wire(withAreas(t2, [old2, old2])), FROM_H, [coin(A, 20_000n), coin(A, 20_000n)]), 30_000n);
}

console.log("the fee floors before H:");
{
  const rec = signedOld(txOf(1, [1_000_000_000n - BigInt(MIN_FEE_PROPOSE) + 1n], propose()), PRIV_A);
  expect("a record paying MIN_FEE_PROPOSE - 1", run(wire(rec), BEFORE, [coin(A, 1_000_000_000n)]), "fee-below-propose-floor");
  const att = signedOld(txOf(1, [1_000_000_000n - BigInt(MIN_FEE_ATTEST) + 1n], attest()), PRIV_A);
  expect("an attestation paying MIN_FEE_ATTEST - 1", run(wire(att), BEFORE, [coin(A, 1_000_000_000n)]), "fee-below-attest-floor");
}

console.log("the payload:");
{
  const at = (app: App, side: At) => {
    const fee = side === BEFORE ? BigInt(MIN_FEE_PROPOSE) : 100_000n;
    return run(wire(signedOld(txOf(1, [1_000_000_000n - fee], app), PRIV_A)), side, [coin(A, 1_000_000_000n)]);
  };
  const okBefore = BigInt(MIN_FEE_PROPOSE), okFrom = 100_000n;
  expect("before H, a topic of Unicode White_Space only", at(propose({ domain: " \t\u0085　" }), BEFORE), "domain-empty");
  expect("before H, a topic of U+FEFF only, which str::trim keeps", at(propose({ domain: "﻿" }), BEFORE), okBefore);
  expect("before H, a text of a line feed and a space", at(propose({ uri: "\n " }), BEFORE), "uri-empty");
  expect("before H, a 130-byte topic of 65 characters", at(propose({ domain: "é".repeat(65) }), BEFORE), "domain-too-long");
  expect("before H, a 128-byte topic", at(propose({ domain: "é".repeat(64) }), BEFORE), okBefore);
  expect("before H, a 513-byte text", at(propose({ uri: "a".repeat(513) }), BEFORE), "uri-too-long");
  expect("before H, a 512-byte text with control characters and an expiry of 2^40", at(propose({ uri: "\u0000".repeat(512), expiresEpoch: 2n ** 40n }), BEFORE), okBefore);
  expect("before H, a zero payload hash", at(propose({ payloadHash: "0x" + "00".repeat(32) }), BEFORE), "payload-hash-zero");
  expect("before H, an attestation of the zero proposal", at(attest("0x" + "00".repeat(32)), BEFORE), "proposal-id-zero");
  expect("from H, an empty topic", at(propose({ domain: "" }), FROM_H), "domain-empty");
  expect("from H, an empty text", at(propose({ uri: "" }), FROM_H), "uri-empty");
  expect("from H, a topic of one space: not empty, a character outside the set", at(propose({ domain: " " }), FROM_H), "domain-chars");
  expect("from H, a 129-byte topic", at(propose({ domain: "a".repeat(129) }), FROM_H), "domain-too-long");
  expect("from H, a 513-byte text", at(propose({ uri: "a".repeat(513) }), FROM_H), "uri-too-long");
  for (const d of ["csd talk", "a+b", "café", "﻿csd", "csd\n"]) expect(`from H, the topic ${JSON.stringify(d)}`, at(propose({ domain: d }), FROM_H), "domain-chars");
  expect("from H, a topic of every allowed character", at(propose({ domain: "AZaz09._:/-" }), FROM_H), okFrom);
  for (const u of ["a\u0000b", "\r", "\u007f", "\u001b[0m"]) expect(`from H, the text ${JSON.stringify(u)}`, at(propose({ uri: u }), FROM_H), "uri-chars");
  expect("from H, an expiry of 2^32", at(propose({ expiresEpoch: 2n ** 32n }), FROM_H), "expiry-too-large");
  expect("from H, an expiry of 2^32 as a number", at(propose({ expiresEpoch: 2 ** 32 }), FROM_H), "expiry-too-large");
  expect("from H, a zero payload hash", at(propose({ payloadHash: "0x" + "00".repeat(32) }), FROM_H), "payload-hash-zero");
  expect("from H, an attestation of the zero proposal", at(attest("0x" + "00".repeat(32)), FROM_H), "proposal-id-zero");
}

console.log("the node's order where two rules fail:");
{
  const t = txOf(1, [100_001n]), bad = withAreas(t, [flip(oldArea(t, PRIV_A), 10)]);
  expect("before H, a bad signature and outputs above the inputs: the signature first", run(wire(bad), BEFORE, [coin(A, 100_000n)]), "bad-ecdsa-signature");
  expect("from H, the same: the coins first", run(wire(bad), FROM_H, [coin(A, 100_000n)]), "outputs-exceed-inputs");
  const f = txOf(1, [95_000n]), badF = withAreas(f, [flip(oldArea(f, PRIV_A), 10)]);
  expect("from H, a bad signature and a fee under the floor: the floor first", run(wire(badF), FROM_H, [coin(A, 100_000n)]), "fee-below-floor");
  const t2 = signedOld(txOf(2, [10_000n]), PRIV_A), young = coin(A, 20_000n, { coinbase: true, height: 950 });
  expect("from H, a young reward on input 0 and no coin for input 1", run(wire(t2), FROM_H, [young, null]), "immature-reward");
  expect("from H, no coin for input 0 and a young reward on input 1", run(wire(t2), FROM_H, [null, young]), "missing-coin");
  const badBefore2 = withAreas(t2, [flip(oldArea(t2, PRIV_A), 10), oldArea(t2, PRIV_A)]);
  expect("before H, a bad signature on input 0 and no coin for input 1: input by input", run(wire(badBefore2), BEFORE, [coin(A, 20_000n), null]), "bad-ecdsa-signature");
  const p = txOf(1, [1_000_000_000n - BigInt(MIN_FEE_PROPOSE)], propose({ domain: "" })), badP = withAreas(p, [flip(oldArea(p, PRIV_A), 10)]);
  expect("before H, a bad signature and an empty topic: the signature first", run(wire(badP), BEFORE, [coin(A, 1_000_000_000n)]), "bad-ecdsa-signature");
  expect("from H, the same, in mempool admission's order", run(wire(badP), FROM_H, [coin(A, 1_000_000_000n)]), "bad-ecdsa-signature");
  const cheap = signedOld(txOf(1, [1_000_000_000n - 1n], propose({ domain: "" })), PRIV_A);
  expect("before H, a record under its floor with an empty topic: the floor first", run(wire(cheap), BEFORE, [coin(A, 1_000_000_000n)]), "fee-below-propose-floor");
}

console.log("the rules at their edges:");
{
  // A later 99-byte input from H is checked as the first one is: its key's first byte, its key's hash, its signature.
  const t2 = txOf(2, [10_000n]), old2 = oldArea(t2, PRIV_A), coinsA2 = [coin(A, 20_000n), coin(A, 20_000n)];
  const prefix1 = old2.slice(); prefix1[66] = 1;
  expect("from H, the old form, then 99 bytes of the old layout with a bit of its signature flipped", run(wire(withAreas(t2, [old2, flip(old2, 10)])), FROM_H, coinsA2), "bad-ecdsa-signature");
  expect("from H, the old form, then 99 bytes whose key begins with the byte 1", run(wire(withAreas(t2, [old2, prefix1])), FROM_H, coinsA2), "old-key-prefix");
  expect("from H, the old form, then B's 99 bytes on A's coin", run(wire(withAreas(t2, [old2, oldArea(t2, PRIV_B)])), FROM_H, coinsA2), "pubkey-hash-mismatch");
  // The key's first byte is read before its hash: a key beginning with 1 on a coin of an address it does not hash to.
  const one = oldArea(txOf(1, [90_000n]), PRIV_A); one[66] = 1;
  expect("from H, a key beginning with the byte 1 on the coin of an address it does not hash to", run(wire(withAreas(txOf(1, [90_000n]), [one])), FROM_H, [coin(A, 100_000n)]), "old-key-prefix");
  // An outpoint is the transaction and the output: two outputs of one transaction are two coins.
  const X = "0x" + "ab".repeat(32);
  const twoOuts = signedOld({ ...txOf(1, [30_000n]), inputs: [{ prevTxid: X, vout: 0, scriptSig: "0x" }, { prevTxid: X, vout: 1, scriptSig: "0x" }] }, PRIV_A);
  expect("before H, outputs 0 and 1 of one transaction", run(wire(twoOuts), BEFORE, [coin(A, 20_000n), coin(A, 20_000n)]), 10_000n);
  expect("from H, the same", run(wire(twoOuts), FROM_H, [coin(A, 20_000n), coin(A, 20_000n)]), 10_000n);
  expect("from H, version 0", run(wire(signedOld(txOf(1, [90_000n], NONE, 0), PRIV_A)), FROM_H, [coin(A, 100_000n)]), "version");
}
{
  // The text: from H it is empty only with no bytes; before H blank after the node's str::trim, which is not JavaScript's.
  const at = (app: App, side: At) => {
    const fee = side === BEFORE ? BigInt(MIN_FEE_PROPOSE) : 100_000n;
    return run(wire(signedOld(txOf(1, [1_000_000_000n - fee], app), PRIV_A)), side, [coin(A, 1_000_000_000n)]);
  };
  const okBefore = BigInt(MIN_FEE_PROPOSE), okFrom = 100_000n;
  expect("from H, a text of one space", at(propose({ uri: " " }), FROM_H), okFrom);
  expect("from H, a text of one tab", at(propose({ uri: "\t" }), FROM_H), okFrom);
  expect("before H, a text of U+FEFF only, which str::trim keeps and String.prototype.trim drops", at(propose({ uri: "\uFEFF" }), BEFORE), okBefore);
  expect("before H, a text of U+0085 only, which str::trim drops and String.prototype.trim keeps", at(propose({ uri: "\u0085" }), BEFORE), "uri-empty");
  // The text's length is its UTF-8 bytes: 257 characters of two bytes each are 514 bytes.
  for (const side of [BEFORE, FROM_H]) {
    const name = side === BEFORE ? "before H" : "from H", fine = side === BEFORE ? okBefore : okFrom;
    expect(`${name}, a text of 257 two-byte characters (514 bytes)`, at(propose({ uri: "é".repeat(257) }), side), "uri-too-long");
    expect(`${name}, a text of 256 two-byte characters (512 bytes)`, at(propose({ uri: "é".repeat(256) }), side), fine);
  }
}
{
  // Each limit is a ceiling the node admits: exactly MAX_TX_BYTES, 512 inputs, 512 outputs, sums of 2^64 - 1.
  const U64 = (1n << 64n) - 1n, half = 1n << 63n;
  const sums = signedOld(txOf(2, [half, half - 1n]), PRIV_A);
  expect("before H, inputs and outputs each summing to 2^64 - 1", run(wire(sums), BEFORE, [coin(A, half), coin(A, half - 1n)]), 0n);
  const inMax = signedOld(txOf(2, [half, half - 1n - 10_000n]), PRIV_A);
  expect("from H, inputs summing to 2^64 - 1", run(wire(inMax), FROM_H, [coin(A, half), coin(A, U64 - half)]), 10_000n);
  const ins512 = signedOld(txOf(512, [1_000_000n]), PRIV_A), size512 = BigInt(serialize(ins512).length);
  expect("from H, 512 inputs of one address", run(wire(ins512), FROM_H, Array.from({ length: 512 }, (_, n) => coin(A, n === 0 ? 1_000_000n + size512 : 0n))), size512);
  const outs512 = signedOld(txOf(1, Array.from({ length: 512 }, () => BigInt(MIN_OUTPUT_VALUE))), PRIV_A);
  expect("from H, 512 outputs of MIN_OUTPUT_VALUE", run(wire(outs512), FROM_H, [coin(A, 512n * BigInt(MIN_OUTPUT_VALUE) + 100_000n)]), 100_000n);
  // MAX_TX_BYTES exactly: the new forms of N1 and of K2's new address on inputs 0 and 1, then A's 99 bytes on `k`
  // inputs, outputs and a record's text filling the rest to the byte.
  const k = 500, N2 = newAddress(hx(K2.publicKey));
  const shape = (m: number, uri: string) => txOf(2 + k, Array.from({ length: m }, () => BigInt(MIN_OUTPUT_VALUE)), propose({ uri }));
  const placeholders = (t: Tx) => withAreas(t, [fill(SCRIPTSIG_NEW_BYTES, 1), fill(SCRIPTSIG_NEW_BYTES, 1), ...Array.from({ length: k }, () => fill(99, 64))]);
  let body: Tx | null = null;
  for (let m = 1; m <= 512 && !body; m++) {
    const rest = 100_000 - serialize(placeholders(shape(m, ""))).length;
    if (rest >= 1 && rest <= 512) body = shape(m, "a".repeat(rest));
  }
  ok("a body of exactly MAX_TX_BYTES signed is found", body !== null && serialize(placeholders(body)).length === 100_000);
  const old = oldArea(body!, PRIV_A), full = withAreas(body!, [slhArea(body!, K1), slhArea(body!, K2), ...Array.from({ length: k }, () => old)]);
  const outSum = full.outputs.reduce((x, o) => x + BigInt(o.value), 0n);
  ok("signed, it is MAX_TX_BYTES bytes", serialize(full).length === 100_000);
  expect("from H, a transaction of exactly MAX_TX_BYTES paying one a byte", run(wire(full), FROM_H, [coin(N1, outSum + 100_000n), coin(N2, 0n), ...Array.from({ length: k }, () => coin(A, 0n))]), 100_000n);
}

console.log("a call no node is asked: refused with a throw");
{
  const t = signedOld(txOf(1, [90_000n]), PRIV_A), c = [coin(A, 100_000n)];
  const cases: [string, () => unknown][] = [
    ["from H, a coin for each input missing", () => run(t, FROM_H, [])],
    ["before H, a coin for each input missing", () => run(t, BEFORE, [])],
    ["an address in upper case", () => run(t, FROM_H, [coin(A.toUpperCase().replace("0X", "0x"), 100_000n)])],
    ["a value as a number", () => run(t, FROM_H, [{ ...c[0]!, value: 100_000 as unknown as bigint }])],
    ["a value past 2^64 - 1", () => run(t, FROM_H, [coin(A, 2n ** 64n)])],
    ["a coin height of -1", () => run(t, FROM_H, [coin(A, 100_000n, { height: -1 })])],
    ["an H of 0", () => verifyTx(t, { height: 5, pqHeight: 0, keyRecordsFrom: null, coins: c, keys: new Map() })],
    ["a fractional height", () => verifyTx(t, { height: 1.5, pqHeight: null, keyRecordsFrom: null, coins: c, keys: new Map() })],
    ["a named H with K null", () => run(t, { ...FROM_H, keyRecordsFrom: null }, c)],
    ["a K of 0", () => run(t, { ...BEFORE, keyRecordsFrom: 0 }, c)],
    ["a K above H", () => run(t, { ...FROM_H, keyRecordsFrom: FROM_H.pqHeight + 1 }, c)],
    ["a K past 2^32 - 1", () => run(t, { height: 2 ** 32, pqHeight: 2 ** 32, keyRecordsFrom: 2 ** 32 }, c)],
    ["no K given", () => verifyTx(t, { height: 5, pqHeight: null, coins: c, keys: new Map() } as never)],
    ["keys that are no map", () => verifyTx(t, { ...FROM_H, coins: c, keys: {} as ReadonlyMap<string, string> })],
    ["from H, a commitment in upper case for the address read", () => run(t, FROM_H, c, new Map([[A, C1.toUpperCase().replace("0X", "0x")]]))],
    ["a signature area that is not hex", () => run({ ...t, inputs: [{ ...t.inputs[0]!, scriptSig: "0xzz" }] }, FROM_H, c)],
    ["an output value that is not a safe integer", () => run({ ...t, outputs: [{ value: 2 ** 60, scriptPubkey: PAYEE }] }, FROM_H, c)],
  ];
  for (const [name, f] of cases) ok(`${name}: throws`, throws(f));
  ok("before H a malformed commitment is never read", run(wire(t), BEFORE, c, new Map([[A, "nonsense"]])).ok);
}

console.log("the list of reasons:");
ok(`${TX_REFUSALS.length} reasons, each named once`, new Set(TX_REFUSALS).size === TX_REFUSALS.length && TX_REFUSALS.length === 38);
const missing = TX_REFUSALS.filter((c) => !produced.has(c)), extra = [...produced].filter((c) => !(TX_REFUSALS as readonly string[]).includes(c));
ok(`every reason has a transaction above refused for it${missing.length ? ` (none for ${missing.join(", ")})` : ""}, and no other reason appears`, missing.length === 0 && extra.length === 0);

console.log(`\n${fail === 0 ? "ALL PASS" : "FAILURES"}: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
