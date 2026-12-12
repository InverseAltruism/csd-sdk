// csd-slh's transaction signer through csd-tx's builders: the frozen known answer of the key record set (section 3's
// transaction, the historical locktime-0 fixture, signed in the new form by key A, section 4), the key record csd-tx builds where K is
// 700 (section 3 with 700 in its locktime) signed by key A, one signature then the single byte 2, hedged signatures
// verified before they are returned, and the key record of a change of key signed by the current key.
import { SCRIPTSIG_NEW_BYTES, SCRIPTSIG_SAME_BYTES, hb, hexToBytes, hx, nodeFeeFloor, serialize, sighash, strippedTx, bytesToHex, type Tx } from "@inversealtruism/csd-codec";
import { addrFromPriv, keyCommitment, newAddress } from "@inversealtruism/csd-crypto";
import { buildKeyRecordVerified, buildSendVerified, curveSigner, signTx, type Utxo } from "@inversealtruism/csd-tx";
import { KEY_RECORD_BINDING_TX, KEY_RECORD_BINDING_TX_700, KEY_RECORD_KEY_A, KEY_RECORD_KEY_B, KEY_RECORD_NEW_FORM_SIG, KEY_DERIVATION_PHRASES } from "@inversealtruism/csd-vectors";
import { sha256 } from "@noble/hashes/sha2.js";
import { deriveKey, KIND_ADDRESS, KIND_NEW_ADDRESS } from "../src/derive.js";
import { parseSigArea } from "../src/sigarea.js";
import { signTxDigest, signTxDigestDeterministic, slhKeygen, verifyTxDigest } from "../src/sign.js";
import { slhTxSigner, txSignerWith } from "../src/txsigner.js";
import { verifyTx } from "../src/verifytx.js";

let pass = 0, fail = 0;
const ok = (n: string, c: boolean) => { c ? pass++ : fail++; console.log(`  ${c ? "✅" : "❌"} ${n}`); };
const throws = (f: () => unknown, re: RegExp): boolean => { try { f(); return false; } catch (e) { return re.test(String((e as Error).message)); } };
const sha = (h: string) => "0x" + bytesToHex(sha256(hb(h)));

const keyA = slhKeygen(hexToBytes(KEY_RECORD_KEY_A.keygenInput.slice(2)));
const keyB = slhKeygen(hexToBytes(KEY_RECORD_KEY_B.keygenInput.slice(2)));
const b = KEY_RECORD_BINDING_TX, K = 160_000;
const coinOf = (txid: string, vout: number, value: number): Utxo => ({ txid, vout, value, confirmations: 6 });
/** A verifier as csd-client verifyInputValues answers: each coin's value, and its owner (every coin here is `owner`'s). */
const verifyAll = (coins: Utxo[], owner: string) => async (ins: { txid: string; vout: number }[]) =>
  ({ ok: true, total: ins.reduce((s, i) => s + coins.find((c) => c.txid === i.txid && c.vout === i.vout)!.value, 0), owners: ins.map(() => owner) });
/** Each input's form, and whether the one signature verifies over the transaction's digest by the key it carries. */
function forms(tx: Tx): { forms: string; pub: string | null; verifies: boolean } {
  const digest = hb(sighash(tx));
  let pub: string | null = null, verifies = false;
  const f = tx.inputs.map((i) => {
    const a = parseSigArea(hb(i.scriptSig));
    if (a?.form === "new") { pub = hx(a.pub); verifies = verifyTxDigest(digest, a.sig, a.pub); }
    return a?.form ?? "none";
  });
  return { forms: f.join(","), pub, verifies };
}

console.log("the known answer: section 3's body (the historical locktime-0 fixture) signed in the new form by key A (section 4):");
{
  const r = signTx(strippedTx(b.tx as Tx), txSignerWith(keyA, b.author, signTxDigestDeterministic));
  ok("the body is section 3's: the same stripped bytes, txid and digest", hx(serialize(strippedTx(r.tx))) === b.strippedBytes && r.txid === b.txid &&
    r.sighash === b.sighash && r.sighash === KEY_RECORD_NEW_FORM_SIG.digest);
  const area = r.tx.inputs[0]!.scriptSig;
  ok("its signature area is section 4's, by its sha256", hb(area).length === SCRIPTSIG_NEW_BYTES && sha(area) === KEY_RECORD_NEW_FORM_SIG.areaSha256);
  ok("the signature in it is section 4's", hx(hb(area).subarray(33, 49)) === KEY_RECORD_NEW_FORM_SIG.sigFirst16 && sha(hx(hb(area).subarray(33))) === KEY_RECORD_NEW_FORM_SIG.sigSha256);
}

console.log("the key record csd-tx builds where K is 700, signed in the new form by key A:");
{
  const b7 = KEY_RECORD_BINDING_TX_700, K7 = b7.keyRecordsFrom, coin = coinOf(b.coin.txid, b.coin.vout, b.coin.value);
  const r = await buildKeyRecordVerified({ pqHeight: null, keyRecordsFrom: null, pub32: KEY_RECORD_KEY_A.pub32, expiresEpoch: b.tx.app.expiresEpoch, next: { height: K7 + 1, keyRecordsFrom: K7 },
    utxos: [coin], verify: verifyAll([coin], b.author), signer: txSignerWith(keyA, b.author, signTxDigestDeterministic) });
  ok("it builds, the change to the signer's address", r.ok === true && r.tx?.outputs.length === 1 && r.tx.outputs[0]!.scriptPubkey === b.author);
  ok("the body is section 3's where K is 700: the same stripped bytes, txid and digest, 700 in its locktime", !!r.tx && r.tx.locktime === 700 &&
    hx(serialize(strippedTx(r.tx))) === b7.strippedBytes && r.txid === b7.txid && r.sighash === b7.sighash);
  const f = r.tx ? forms(r.tx) : null;
  ok("its one area is key A's, and the signature verifies over that digest", f?.forms === "new" && f.pub === hx(keyA.publicKey) && f.verifies === true);
}

console.log("one signature per transaction, hedged, verified:");
{
  const addr = "0x" + "42".repeat(20);
  const coins = [coinOf("0x" + "a1".repeat(32), 0, 40_000), coinOf("0x" + "b2".repeat(32), 1, 30_000), coinOf("0x" + "c3".repeat(32), 2, 20_000)];
  const send = () => buildSendVerified({ pqHeight: null, outputs: [{ to: "0x" + "77".repeat(20), value: 85_000 }], fee: 5_000, utxos: coins, verify: verifyAll(coins, addr), signer: slhTxSigner(keyA, addr) });
  const r1 = await send(), r2 = await send();
  const f1 = r1.tx ? forms(r1.tx) : null, f2 = r2.tx ? forms(r2.tx) : null;
  ok("three coins: the new form on the first input, the single byte 2 on the other two", r1.ok === true && f1?.forms === "new,same,same" &&
    r1.tx!.inputs[1]!.scriptSig === "0x02" && r1.tx!.inputs[2]!.scriptSig === "0x02");
  ok("the area carries the key, and the signature verifies over the digest", f1?.pub === hx(keyA.publicKey) && f1.verifies === true);
  ok("no change output when nothing is left", r1.tx?.outputs.length === 1);
  ok("hedged: two signatures of one transaction differ, the same txid, both verify", r1.txid === r2.txid && f2?.verifies === true &&
    r1.tx!.inputs[0]!.scriptSig !== r2.tx!.inputs[0]!.scriptSig);
  ok("signTx signs with it as the builders do", forms(signTx({ ...r1.tx!, inputs: r1.tx!.inputs.map((i) => ({ ...i, scriptSig: "0x" })) }, slhTxSigner(keyA, addr)).tx).forms === "new,same,same");

  // A signature that does not verify is never returned: a signing function that gives a changed bit, or another key's
  // signature, makes the signer throw, and the builder signs nothing.
  const flipped = txSignerWith(keyA, addr, (d, sk) => { const s = signTxDigest(d, sk); s[100]! ^= 1; return s; });
  const byB = txSignerWith(keyA, addr, (d) => signTxDigest(d, keyB.secretKey));
  ok("a changed bit: the signer throws", throws(() => flipped.signInputs(b.sighash, 1), /does not verify/));
  ok("another key's signature: the signer throws", throws(() => byB.signInputs(b.sighash, 1), /does not verify/));
  const refused = await buildSendVerified({ pqHeight: null, outputs: [{ to: "0x" + "77".repeat(20), value: 85_000 }], fee: 5_000, utxos: coins, verify: verifyAll(coins, addr), signer: flipped });
  ok("and the builder refuses with no transaction", refused.ok === false && refused.tx === undefined && /does not verify/.test(refused.error ?? ""));
  ok("paired: the real signer on the same call verifies (above), and one input gives the new form alone",
    JSON.stringify(slhTxSigner(keyA, addr).signInputs(b.sighash, 1).map((a) => hb(a).length)) === `[${SCRIPTSIG_NEW_BYTES}]`);
  ok("no input: the signer throws", throws(() => slhTxSigner(keyA, addr).signInputs(b.sighash, 0), /at least one input/));
  ok("a digest that is not 32 bytes: the signer throws", throws(() => slhTxSigner(keyA, addr).signInputs("0x" + "11".repeat(31), 1), /32 bytes/));
  ok("a public key that is not the secret key's: refused at once", throws(() => slhTxSigner({ publicKey: keyB.publicKey, secretKey: keyA.secretKey }, addr), /not the public key's/));
  ok("a key pair of the wrong lengths: refused at once", throws(() => slhTxSigner({ publicKey: keyA.publicKey.slice(1), secretKey: keyA.secretKey }, addr), /32 bytes/) &&
    throws(() => slhTxSigner({ publicKey: keyA.publicKey, secretKey: keyA.secretKey.slice(1) }, addr), /64 bytes/));
  const badAddr = await buildSendVerified({ pqHeight: null, outputs: [{ to: "0x" + "77".repeat(20), value: 85_000 }], fee: 5_000, utxos: coins, verify: verifyAll(coins, addr), signer: slhTxSigner(keyA, "0x42") });
  ok("an address that is not 20 bytes: csd-tx refuses it", badAddr.ok === false && /signer.addr/.test(badAddr.error ?? ""));
}

console.log("the keys of a phrase (the frozen derivation), as a wallet signs with them:");
{
  const seed = hexToBytes(KEY_DERIVATION_PHRASES[0]!.seed64.slice(2));
  const oldAddr = b.author;
  const gen0 = deriveKey(seed, { kind: KIND_ADDRESS, address: hb(oldAddr), generation: 0 });
  const gen1 = deriveKey(seed, { kind: KIND_ADDRESS, address: hb(oldAddr), generation: 1 });
  const own = deriveKey(seed, { kind: KIND_NEW_ADDRESS, index: 0 });
  const newAddr = newAddress(hx(own.publicKey));
  const coin = coinOf("0x" + "d4".repeat(32), 0, 100_000_000);
  // From H a bound address changes its key with the key it has: the record commits to generation 1, signed by
  // generation 0, change to the address.
  const change = await buildKeyRecordVerified({ pqHeight: null, keyRecordsFrom: null, pub32: hx(gen1.publicKey), expiresEpoch: 1_000_000, next: { height: K + 10, keyRecordsFrom: K },
    utxos: [coin], verify: verifyAll([coin], oldAddr), signer: slhTxSigner(gen0, oldAddr) });
  const fc = change.tx ? forms(change.tx) : null;
  ok("a change of key: the record commits to generation 1, signed in the new form by generation 0",
    change.ok === true && change.tx?.app.type === "Propose" && change.tx.app.payloadHash === keyCommitment(hx(gen1.publicKey)) &&
    fc?.forms === "new" && fc.pub === hx(gen0.publicKey) && fc.verifies && change.tx.outputs[0]!.scriptPubkey === oldAddr);
  // A new address spends with the key it is the hash of.
  const spend = await buildSendVerified({ pqHeight: null, outputs: [{ to: oldAddr, value: 50_000_000 }], fee: 100_000, utxos: [coin], verify: verifyAll([coin], newAddr), signer: slhTxSigner(own, newAddr) });
  const fs = spend.tx ? forms(spend.tx) : null;
  ok("a new address's spend: its key hashes to the address that takes the change",
    spend.ok === true && fs?.forms === "new" && fs.verifies && newAddress(fs.pub!) === newAddr && spend.tx!.outputs[1]!.scriptPubkey === newAddr);
}

console.log("\nthe signer names its areas' lengths, so a fee computed from H costs one signature:");
{
  const addr = "0x" + "42".repeat(20), H = 200_000;
  const signer = slhTxSigner(keyA, addr);
  ok("areaBytes is SCRIPTSIG_NEW_BYTES and SCRIPTSIG_SAME_BYTES", JSON.stringify(signer.areaBytes) === JSON.stringify([SCRIPTSIG_NEW_BYTES, SCRIPTSIG_SAME_BYTES]));
  let calls = 0;
  const counted = { ...signer, signInputs: (d: string, n: number) => { calls++; return signer.signInputs(d, n); } };
  const coins = [coinOf("0x" + "a1".repeat(32), 0, 40_000_000), coinOf("0x" + "b2".repeat(32), 1, 30_000_000)];
  const r = await buildSendVerified({ outputs: [{ to: "0x" + "77".repeat(20), value: 50_000_000 }], utxos: coins, verify: verifyAll(coins, addr), signer: counted,
    height: H, pqHeight: H });
  const f = r.tx ? forms(r.tx) : null;
  ok("a computed-fee send from H: the signer is called once, the fee a node's default price of its bytes", r.ok === true && calls === 1 &&
    r.fee === nodeFeeFloor(serialize(r.tx!).length) && f?.forms === "new,same" && f.verifies);
}

// A key record binds the owner of the coin input 0 spends, so its inputs are one address's coins. With a signer the
// builder spends only the signer's coins; with priv it signs every input with that one key, and a coin of another
// address then carries a key that does not hash to it, which the node refuses.
console.log("a key record's inputs are the signer's own coins:");
{
  const K7 = KEY_RECORD_BINDING_TX_700.keyRecordsFrom, X = b.author, PRIV_Y = "0x" + "00".repeat(31) + "02", Y = addrFromPriv(PRIV_Y);
  const coinX = coinOf("0x" + "e1".repeat(32), 0, 30_000_000), coinY = coinOf("0x" + "e2".repeat(32), 0, 40_000_000);
  const pool = [coinY, coinX], ownerOf = (i: { txid: string }) => (i.txid === coinX.txid ? X : Y);
  const verifyOwned = async (ins: { txid: string; vout: number }[]) =>
    ({ ok: true, total: ins.reduce((t, i) => t + pool.find((c) => c.txid === i.txid)!.value, 0), owners: ins.map(ownerOf) });
  const args = { pub32: KEY_RECORD_KEY_A.pub32, next: { height: K7 + 1, keyRecordsFrom: K7 }, fee: 25_000_000, utxos: pool, verify: verifyOwned };
  const bySigner = await buildKeyRecordVerified({ pqHeight: null, keyRecordsFrom: null, ...args, signer: curveSigner(b.oldPriv) });
  ok("with a signer, another address's larger coin in the list is passed over: input 0 and every input is the signer's",
    bySigner.ok === true && bySigner.tx!.inputs.length === 1 && bySigner.tx!.inputs[0]!.prevTxid === coinX.txid);
  const byPriv = await buildKeyRecordVerified({ pqHeight: null, keyRecordsFrom: null, ...args, fee: 65_000_000, verify: async () => ({ ok: true, total: 70_000_000 }), priv: b.oldPriv });
  const coins = byPriv.tx?.inputs.map((i) => ({ address: ownerOf({ txid: i.prevTxid }), value: BigInt(pool.find((c) => c.txid === i.prevTxid)!.value), coinbase: false, height: 1 }));
  ok("with priv and a verifier that names no owner, a mixed selection is signed with one key and refused as the node refuses it",
    byPriv.ok === true && byPriv.tx!.inputs.length === 2 && !!coins &&
    (verifyTx(byPriv.tx!, { height: K7 + 1, pqHeight: null, keyRecordsFrom: K7, coins, keys: new Map() }) as { code?: string }).code === "pubkey-hash-mismatch");
  ok("paired: the signer's own record verifies before H", !!bySigner.tx &&
    verifyTx(bySigner.tx, { height: K7 + 1, pqHeight: null, keyRecordsFrom: K7, coins: [{ address: X, value: 30_000_000n, coinbase: false, height: 1 }], keys: new Map() }).ok);
}

console.log(`\n${fail === 0 ? "ALL PASS" : "FAILURES"}: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
