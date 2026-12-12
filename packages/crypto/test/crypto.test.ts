// @inversealtruism/csd-crypto conformance: address derivation, LOW-S determinism, verify, against the
// node's funded key (block-21043 era) + property checks.
import { readFileSync } from "node:fs";
import { hash160, pubFromPriv, addrFromPriv, addrFromPub, isValidAddr, isValidPriv, keygen, signDigest, verifyDigest, buildScriptSig, parseScriptSig, signerAddrFromScriptSig, recoverSigner, authorOf, recordAuthor, keyCommitment, newAddress } from "../src/index.js";
import { hb, deserialize, sighash, txid, merkleRoot, COINBASE_TXID, COINBASE_VOUT, SCRIPTSIG_NEW_BYTES, SCRIPTSIG_NEW_TAG, SCRIPTSIG_SAME_TAG, SLH_SIG_BYTES, type Tx } from "@inversealtruism/csd-codec";
import { GOLDEN_TX, GOLDEN_PROPOSE_TX, GOLDEN_ATTEST_TX, GOLDEN_PROPOSE_SOURCE_TX, GOLDEN_ATTEST_SOURCE_TX, SIG_VECTORS, KEY_RECORD_KEYS, KEY_RECORD_BINDING_TX, KEY_RECORD_FOLD_CASES } from "@inversealtruism/csd-vectors";

let pass = 0, fail = 0;
const ok = (n: string, c: boolean) => { c ? pass++ : fail++; console.log(`  ${c ? "✅" : "❌"} ${n}`); };

// known vector: privkey → pub → addr (a deterministic keypair)
const PRIV = "0x" + "11".repeat(32);
const pub = pubFromPriv(PRIV);
ok("pubFromPriv is 33-byte compressed (0x02/0x03 prefix)", /^0x0[23][0-9a-f]{64}$/.test(pub));
ok("addrFromPriv == addrFromPub(pub)", addrFromPriv(PRIV) === addrFromPub(pub));
ok("addr is a valid 0x..40 address", isValidAddr(addrFromPriv(PRIV)));
ok("hash160 is 0x..40", /^0x[0-9a-f]{40}$/.test(hash160(new Uint8Array(33))));
ok("isValidPriv accepts a 32-byte key / rejects junk", isValidPriv(PRIV) && !isValidPriv("0x00") && !isValidPriv("0xzz"));

// signing: deterministic (RFC6979) + LOW-S + verifies; tamper fails
const sh = sighash(GOLDEN_TX.tx as any);
const a = signDigest(sh, PRIV), b = signDigest(sh, PRIV);
ok("signDigest is deterministic (RFC6979)", a.sig64 === b.sig64);
ok("signature verifies", verifyDigest(a.sig64, a.pub33, sh));
ok("verify rejects a wrong digest", !verifyDigest(a.sig64, a.pub33, "0x" + "00".repeat(32)));
// LOW-S malleability guard: actually CONSTRUCT the high-S twin (s' = N - s) of the valid signature
// and assert verifyDigest REJECTS it. (r, N-s) is a valid ECDSA pair; accepting it would allow
// signature/txid malleability. The old test only checked the genuine sig's S was low (tautology).
{
  const raw = a.sig64.replace(/^0x/, "");
  const r = raw.slice(0, 64);
  const S = BigInt("0x" + raw.slice(64));
  const N = BigInt("0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141");
  ok("the genuine signature is low-S", S <= N / 2n);
  const highSig = "0x" + r + (N - S).toString(16).padStart(64, "0");
  ok("the constructed twin is genuinely high-S", N - S > N / 2n);
  ok("verify REJECTS the high-S twin (malleability blocked)", verifyDigest(highSig, a.pub33, sh) === false);
}
ok("buildScriptSig is 99 bytes (0x40+64+0x21+33)", buildScriptSig(a.sig64, a.pub33).slice(2).length / 2 === 99);

// The real Propose and Attest vectors: the mined signature verifies against the pinned sighash, which
// ties expectedSighash to what the node accepted rather than to this SDK's own sighash().
for (const [name, v] of [["Propose", GOLDEN_PROPOSE_TX], ["Attest", GOLDEN_ATTEST_TX]] as const) {
  const p = parseScriptSig(v.tx.inputs[0]!.scriptSig);
  ok(`${name} vector: the on-chain signature verifies against expectedSighash`, !!p && verifyDigest(p.sig64, p.pub33, v.expectedSighash));
  ok(`${name} vector: the same signature fails against a one-bit-different digest`,
    !!p && !verifyDigest(p.sig64, p.pub33, v.expectedSighash.slice(0, -1) + (v.expectedSighash.endsWith("0") ? "1" : "0")));
}

const g = keygen();
ok("keygen produces a valid self-consistent keypair", isValidPriv(g.priv) && addrFromPriv(g.priv) === g.addr);

// ── scriptSig parsing: the two contracts (Plan 57 B4; see the src block comment) ──
{
  const ss = buildScriptSig(a.sig64, a.pub33);           // a REAL signed script for this digest
  const expectAddr = addrFromPriv(PRIV);

  // round-trip: build -> parse recovers the exact fields
  const p = parseScriptSig(ss);
  ok("parseScriptSig round-trips buildScriptSig (sig64+pub33)", p !== null && p.sig64 === a.sig64 && p.pub33 === a.pub33);
  ok("signerAddrFromScriptSig == hash160(pub) == the signer's addr", signerAddrFromScriptSig(ss) === expectAddr);

  // SCANNER contract: trailing bytes tolerated (matches chainscan.ts/decode.ts byte-for-byte)
  const trailing = ss + "deadbeef";
  ok("scanner contract: trailing bytes tolerated by parse + addr", parseScriptSig(trailing) !== null && signerAddrFromScriptSig(trailing) === expectAddr);
  // WALLET contract: exact length + signature must verify
  ok("strict contract: recoverSigner REJECTS trailing bytes", recoverSigner(trailing, sh) === null);
  ok("recoverSigner authenticates the honest script", recoverSigner(ss, sh) === expectAddr);
  ok("recoverSigner rejects a wrong digest (anti re-attribution)", recoverSigner(ss, "0x" + "00".repeat(32)) === null);
  {
    // substitute another key's pubkey into the script: structural parse still succeeds (scanner
    // attributes to the substituted key; the node validated the real spend), strict recover fails.
    const forged = "0x40" + a.sig64.slice(2) + "21" + pubFromPriv("0x" + "22".repeat(32)).slice(2);
    ok("substituted pubkey: scanner parses (structural), strict recover REFUSES", parseScriptSig(forged) !== null && recoverSigner(forged, sh) === null);
  }
  // malformations: both contracts refuse
  ok("wrong sig-length prefix refused", parseScriptSig("0x41" + ss.slice(4)) === null);
  ok("wrong pub-length marker refused", parseScriptSig(ss.slice(0, 132) + "22" + ss.slice(134)) === null);
  ok("too-short script refused", parseScriptSig(ss.slice(0, 100)) === null && recoverSigner(ss.slice(0, 100), sh) === null);
  ok("non-hex garbage refused without throwing", parseScriptSig("0x40" + "zz".repeat(64) + "21" + "aa".repeat(33)) === null);
  {
    // uppercase-hex script: both contracts normalize case (node RPC emits lowercase; defense only)
    const upper = "0x" + ss.slice(2).toUpperCase();
    ok("uppercase hex normalizes in both contracts", signerAddrFromScriptSig(upper) === expectAddr && recoverSigner(upper, sh) === expectAddr);
  }
  ok("null/undefined refused", parseScriptSig(null) === null && signerAddrFromScriptSig(undefined) === null && recoverSigner(null, sh) === null);
}

// The node takes exactly 32 digest bytes (Message::from_digest_slice). noble reads a longer digest by its leftmost
// 256 bits and a shorter one as a smaller integer, so each case below verifies or signs in noble without the check.
{
  const long = sh + "00";                                  // reads as sh after truncation
  const short = "0x" + sh.slice(4);                        // 31 bytes, the integer 0x00 || short
  const overShort = signDigest("0x00" + sh.slice(4), PRIV);
  const throws = (f: () => unknown) => { try { f(); return false; } catch { return true; } };
  ok("verifyDigest refuses a 33-byte digest whose first 32 bytes are the signed digest", !verifyDigest(a.sig64, a.pub33, long));
  ok("verifyDigest refuses a 31-byte digest equal as an integer to the signed digest",
    !verifyDigest(overShort.sig64, overShort.pub33, short));
  ok("signDigest throws on a 31-byte and on a 33-byte digest", throws(() => signDigest(short, PRIV)) && throws(() => signDigest(long, PRIV)));
}

const base: Tx = {
  version: 1, locktime: 0,
  inputs: [{ prevTxid: "0x" + "ab".repeat(32), vout: 0, scriptSig: "0x" }],
  outputs: [{ value: 25_000_000n, scriptPubkey: "0x" + "cd".repeat(20) }],
  app: { type: "Propose", domain: "cairnx:v1", payloadHash: "0x" + "ef".repeat(32), uri: "u", expiresEpoch: 5000n },
};
const withScriptSig = (tx: Tx, scriptSig: string, i = 0): Tx =>
  ({ ...tx, inputs: tx.inputs.map((x, j) => (j === i ? { ...x, scriptSig } : x)) });

// authorOf: a block-body provider can swap input 0's scriptSig for another key's valid signature over the same
// sighash (txid and sighash strip scriptSigs, so the merkle root still matches). The author is the coin's owner.
{
  const owner = "0x" + "11".repeat(32), other = "0x" + "22".repeat(32);
  const signedBy = (priv: string): Tx => {
    const { sig64, pub33 } = signDigest(sighash(base), priv);
    return { ...base, inputs: [{ ...base.inputs[0]!, scriptSig: buildScriptSig(sig64, pub33) }] };
  };
  const honest = signedBy(owner), swapped = signedBy(other);
  const ownerSpk = addrFromPriv(owner);   // the node JSON form of the spent output's script_pubkey
  ok("authorOf: a swapped body has the same txid and merkle root",
    txid(honest) === txid(swapped) && merkleRoot([txid(honest)]) === merkleRoot([txid(swapped)]));
  ok("authorOf: recoverSigner alone attributes the swapped body to the swapper",
    recoverSigner(swapped.inputs[0]!.scriptSig, sighash(swapped)) === addrFromPriv(other).toLowerCase());
  ok("authorOf: the honest body's author is the coin owner", authorOf(honest, ownerSpk) === ownerSpk.toLowerCase());
  ok("authorOf: the swapped body has no author (signer does not own the spent coin)", authorOf(swapped, ownerSpk) === null);

  // Every input signs the same sighash; the author is input 0's owner, never another input's.
  const two: Tx = { ...base, inputs: [base.inputs[0]!, { prevTxid: "0x" + "ac".repeat(32), vout: 1, scriptSig: "0x" }] };
  const s0 = signDigest(sighash(two), owner), s1 = signDigest(sighash(two), other);
  const both = withScriptSig(withScriptSig(two, buildScriptSig(s0.sig64, s0.pub33), 0), buildScriptSig(s1.sig64, s1.pub33), 1);
  ok("authorOf: a two-input tx's author is input 0's owner", authorOf(both, ownerSpk) === ownerSpk.toLowerCase());
  ok("authorOf: input 1's owner is not the author", authorOf(both, addrFromPriv(other)) === null);
}

// The node reads the 64 signature bytes as compact r || s only (crypto/mod.rs verify_sig, Signature::from_compact)
// and requires low S. csd-vectors' SIG_VECTORS carry the node crate's verdict on each: two compact signatures whose
// bytes are also DER-shaped (accepted) and one 64-byte DER signature (refused). Each identity primitive must agree.
ok("SIG_VECTORS hold signatures the node accepts and one it refuses", SIG_VECTORS.some((v) => v.nodeAccepts) && SIG_VECTORS.some((v) => !v.nodeAccepts));
for (const v of SIG_VECTORS) {
  const ss = v.tx.inputs[0]!.scriptSig;
  const author = v.nodeAccepts ? v.owner : null;
  const verdict = v.nodeAccepts ? "accepts" : "refuses";
  ok(`${v.name}: the vector's sighash and owner re-derive`, sighash(v.tx as Tx) === v.expectedSighash && addrFromPub(v.pub33) === v.owner);
  ok(`${v.name}: verifyDigest ${verdict} as the node does`, verifyDigest(v.sig64, v.pub33, v.expectedSighash) === v.nodeAccepts);
  ok(`${v.name}: recoverSigner names ${author ? "the signer" : "no signer"}`, recoverSigner(ss, v.expectedSighash) === author);
  ok(`${v.name}: authorOf names ${author ? "the coin owner" : "no author"}`, authorOf(v.tx as Tx, v.owner) === author);
}

// recordAuthor: the author is the owner of the coin input 0 spends, read from the source transaction the caller passes
// (its txid recomputed here). Input 0 must also carry that owner's 99-byte signature over the sighash (authorOf's rule)
// at every height, except from H, where an input 0 in the new form's shape gives the owner on its own.
{
  const H = 500_000, BELOW = { height: H - 1, pqHeight: H }, AT = { height: H, pqHeight: H }, UNNAMED = { height: H, pqHeight: null };
  const A = "0x" + "11".repeat(32), C = "0x" + "33".repeat(32), addrA = addrFromPriv(A);
  const source: Tx = { version: 1, locktime: 0, inputs: [{ prevTxid: "0x" + "05".repeat(32), vout: 1, scriptSig: "0x" }],
    outputs: [{ value: 7n, scriptPubkey: "0x" + "99".repeat(20) }, { value: 100_000_000n, scriptPubkey: addrA }], app: { type: "None" } };
  const record: Tx = { ...base, inputs: [{ prevTxid: txid(source), vout: 1, scriptSig: "0x" }] };
  const sign = (tx: Tx, priv: string): Tx => { const { sig64, pub33 } = signDigest(sighash(tx), priv); return withScriptSig(tx, buildScriptSig(sig64, pub33)); };
  const honest = sign(record, A), resigned = sign(record, C);
  const newForm = withScriptSig(record, "0x" + SCRIPTSIG_NEW_TAG.toString(16).padStart(2, "0") + KEY_RECORD_KEYS[0]!.pub32.slice(2) + "ab".repeat(SLH_SIG_BYTES));
  const all = [BELOW, AT, UNNAMED];

  ok("recordAuthor: the new-form signature area is 7,889 bytes", (newForm.inputs[0]!.scriptSig.length - 2) / 2 === SCRIPTSIG_NEW_BYTES && SCRIPTSIG_NEW_BYTES === 7_889);
  ok("recordAuthor: an honest 99-byte record gives the coin's owner below H, from H and with H unnamed",
    all.every((at) => recordAuthor(honest, source, at) === addrA));
  ok("recordAuthor: below H it equals authorOf on the honest record", recordAuthor(honest, source, BELOW) === authorOf(honest, addrA));
  ok("recordAuthor: from H a new-form input 0 spending A's coin gives A", recordAuthor(newForm, source, AT) === addrA &&
    recordAuthor(newForm, source, { height: H + 10, pqHeight: H }) === addrA);
  ok("recordAuthor: the same new-form record below H and with H unnamed gives null",
    recordAuthor(newForm, source, BELOW) === null && recordAuthor(newForm, source, UNNAMED) === null);
  ok("recordAuthor: a body re-signed by another key gives null below H and with H unnamed (authorOf's answer)",
    recordAuthor(resigned, source, BELOW) === null && recordAuthor(resigned, source, UNNAMED) === null && authorOf(resigned, addrA) === null);
  ok("recordAuthor: from H an old-form body re-signed by another key gives null, as below H (an H named too low credits nobody by it)",
    recordAuthor(resigned, source, AT) === null && recordAuthor(resigned, source, { height: H + 10, pqHeight: H }) === null);
  ok("paired: from H an unbound address's honest old-form record keeps its author", recordAuthor(honest, source, AT) === addrA &&
    recordAuthor(honest, source, { height: H + 10, pqHeight: H }) === addrA);
  ok("recordAuthor: from H any other signature area (empty, the one byte 2, garbage, 7,889 bytes not starting 1) gives null without throwing",
    ["0x", "0x" + SCRIPTSIG_SAME_TAG.toString(16).padStart(2, "0"), "0x" + "ff".repeat(500), "0x" + "02" + newForm.inputs[0]!.scriptSig.slice(4)]
      .every((ss) => recordAuthor(withScriptSig(record, ss), source, AT) === null));

  const coinbase: Tx = { ...record, inputs: [{ prevTxid: COINBASE_TXID, vout: COINBASE_VOUT, scriptSig: "0x00" }] };
  ok("recordAuthor: a coinbase input 0 gives null below H, from H and with H unnamed", all.every((at) => recordAuthor(coinbase, source, at) === null));
  const forged: Tx = { ...source, outputs: [source.outputs[0]!, { value: 100_000_000n, scriptPubkey: addrFromPriv(C) }] };
  ok("recordAuthor: a source whose txid is not input 0's prevTxid gives null", all.every((at) => recordAuthor(honest, forged, at) === null && recordAuthor(resigned, forged, at) === null));
  const past = withScriptSig({ ...record, inputs: [{ ...record.inputs[0]!, vout: 2 }] }, "0x");
  ok("recordAuthor: a vout past the source's outputs gives null", all.every((at) => recordAuthor(past, source, at) === null));
  ok("recordAuthor: no source gives null", recordAuthor(honest, null, AT) === null && recordAuthor(honest, undefined, BELOW) === null);
  ok("recordAuthor: no input gives null", recordAuthor({ ...record, inputs: [] }, source, AT) === null);
  ok("recordAuthor: a malformed prevTxid or a vout outside [0, 2^32 - 1] gives null",
    ["0x" + "ab".repeat(31), "0x" + "zz".repeat(32), "", 5 as unknown as string, null as unknown as string].every((prevTxid) => recordAuthor({ ...record, inputs: [{ ...record.inputs[0]!, prevTxid }] }, source, AT) === null) &&
    [-1, 2 ** 32, 1.5].every((vout) => recordAuthor({ ...record, inputs: [{ ...record.inputs[0]!, vout }] }, source, AT) === null));
  ok("recordAuthor: a tx or a source that does not encode gives null",
    recordAuthor(withScriptSig(record, "0xzz"), source, AT) === null &&
    recordAuthor(honest, { ...source, outputs: [{ value: -1n, scriptPubkey: addrA }] }, AT) === null);
  ok("recordAuthor: a height or H that is not a non-negative safe integer gives null",
    [{ height: -1, pqHeight: H }, { height: 1.5, pqHeight: null }, { height: Number.NaN, pqHeight: H }, { height: H, pqHeight: -5 },
      { height: H, pqHeight: 2 ** 53 }, { height: H, pqHeight: undefined as unknown as null }].every((at) => recordAuthor(honest, source, at) === null));
  ok("recordAuthor: H at 0 (an unnamed H read as a number) gives null; H at 1 makes every later height from H",
    recordAuthor(newForm, source, { height: 0, pqHeight: 0 }) === null && recordAuthor(honest, source, { height: 5, pqHeight: 0 }) === null &&
    recordAuthor(newForm, source, { height: 1, pqHeight: 1 }) === addrA);
  // The second difference from authorOf below H: authorOf, given the coin's script_pubkey, never reads input 0's
  // prevTxid, and the sighash reads either spelling to the same bytes, so the signature still verifies.
  const upperPrev = sign({ ...record, inputs: [{ ...record.inputs[0]!, prevTxid: txid(source).toUpperCase().replace("0X", "0x") }] }, A);
  ok("with H unnamed and below H, an upper-case prevTxid: authorOf names A, recordAuthor nobody",
    authorOf(upperPrev, addrA) === addrA && recordAuthor(upperPrev, source, UNNAMED) === null && recordAuthor(upperPrev, source, BELOW) === null);
  ok("recordAuthor: a prevTxid not written as the codec writes a txid (upper case, no 0x) gives null",
    [txid(source).toUpperCase().replace("0X", "0x"), txid(source).slice(2), "0X" + txid(source).slice(2)]
      .every((prevTxid) => all.every((at) => recordAuthor({ ...honest, inputs: [{ ...honest.inputs[0]!, prevTxid }] }, source, at) === null)));
  // The one difference from authorOf below H: the whole transaction must encode. A later input whose scriptSig is not
  // hex leaves the sighash as it was (it is stripped), so authorOf still names the owner; recordAuthor names nobody.
  const later: Tx = { ...base, inputs: [{ prevTxid: txid(source), vout: 1, scriptSig: "0x" }, { prevTxid: "0x" + "ac".repeat(32), vout: 0, scriptSig: "0x" }] };
  const signedLater = sign(later, A);
  const badLater = withScriptSig(signedLater, "0xzz", 1);
  ok("paired: a two-input record signed by A gives A below H, with H unnamed and from H", all.every((at) => recordAuthor(signedLater, source, at) === addrA));
  ok("below H and with H unnamed, a later input whose scriptSig is not hex: authorOf names A, recordAuthor nobody",
    authorOf(badLater, addrA) === addrA && recordAuthor(badLater, source, BELOW) === null && recordAuthor(badLater, source, UNNAMED) === null &&
    recordAuthor(badLater, source, AT) === null);
}

// Honest path on the mined mainnet records: each with the source transaction the node serves for its input 0, the
// call shape of a reader. Their author is their coin's owner below H, with H unnamed and from H, as authorOf says.
// The heights are the records' own, as csd-vectors gives them (65,507 and 104,675).
for (const [name, rec, src, height] of [["Propose", GOLDEN_PROPOSE_TX, GOLDEN_PROPOSE_SOURCE_TX, 65_507], ["Attest", GOLDEN_ATTEST_TX, GOLDEN_ATTEST_SOURCE_TX, 104_675]] as const) {
  const tx = rec.tx as Tx, in0 = tx.inputs[0]!;
  ok(`${name} vector: its source recomputes to input 0's prevTxid and output ${in0.vout} pays the owner`,
    txid(src.tx as Tx) === in0.prevTxid && src.tx.outputs[in0.vout]!.scriptPubkey === src.owner);
  ok(`${name} vector: recordAuthor names the owner below H, with H unnamed and from H`,
    [{ height, pqHeight: height + 1 }, { height, pqHeight: null }, { height, pqHeight: height }, { height, pqHeight: 1 }]
      .every((at) => recordAuthor(tx, src.tx as Tx, at) === src.owner));
  ok(`${name} vector: authorOf names the same owner`, authorOf(tx, src.owner) === src.owner);
}

// The node's key record: the commitment and the new address of an SLH-DSA-SHA2-128s key (frozen vectors, sections 1-2).
for (const k of KEY_RECORD_KEYS) {
  ok(`key ${k.name}: keyCommitment and newAddress equal the frozen values`, keyCommitment(k.pub32) === k.commitment && newAddress(k.pub32) === k.newAddress);
}
{
  const throws = (f: () => unknown) => { try { f(); return false; } catch { return true; } };
  const pubA = KEY_RECORD_KEYS[0]!.pub32;
  ok("keyCommitment and newAddress refuse a key that is not 32 bytes or not 0x and lower-case hex",
    ["0x" + "20".repeat(31), "0x" + "20".repeat(33), "0x" + "zz".repeat(32), pubA.slice(2), "0x" + pubA.slice(2).toUpperCase(), " " + pubA]
      .every((p) => throws(() => keyCommitment(p)) && throws(() => newAddress(p))));
  ok("a new address is not the old address of the same bytes", newAddress(KEY_RECORD_KEYS[0]!.pub32) !== hash160(hb(KEY_RECORD_KEYS[0]!.pub32)));
  const b = KEY_RECORD_BINDING_TX;
  ok("the frozen binding transaction's author is its test key's address", addrFromPriv(b.oldPriv) === b.author && pubFromPriv(b.oldPriv) === b.oldPub33);
  // The shared fold cases whose entries give each input's source: a key record spending coins of two addresses. Its
  // author is the owner of the coin input 0 spends, at every height; the other input's owner is no author.
  const twoOwners = KEY_RECORD_FOLD_CASES.flatMap((c) => c.entries.filter((e) => e.sources).map((e) => ({ e, pqHeight: c.rules.pqHeight })));
  ok(`recordAuthor: each key record spending two addresses' coins is input 0's coin owner's (${twoOwners.length} entries)`, twoOwners.length === 2 &&
    twoOwners.every(({ e, pqHeight }) => {
      const tx = deserialize(hb(e.txBytes)), [s0, s1] = e.sources!.map((h) => deserialize(hb(h)));
      return [{ height: e.height, pqHeight }, { height: e.height, pqHeight: null }].every((at) => recordAuthor(tx, s0, at) === e.author) &&
        s1!.outputs[0]!.scriptPubkey !== e.author && recordAuthor(tx, s1, { height: e.height, pqHeight }) === null;
    }));
}

// The noble 1.x table: signDigest's outputs (RFC 6979 nonce, low S) and pubFromPriv for fixed keys and digests as
// they are today, so a later noble line can be shown to give the same signatures (test/vectors/noble1-table.json says how it
// was made). Rows marked rawHighS are low-S normalisation cases: the RFC 6979 signature had s above n/2.
{
  const T = JSON.parse(readFileSync(new URL("./vectors/noble1-table.json", import.meta.url), "utf8")) as { rows: { priv: string; digest: string; pub33: string; sig64: string; rawHighS: boolean }[] };
  const N = BigInt("0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141");
  const sOf = (sig64: string) => BigInt("0x" + sig64.slice(66));
  ok(`noble 1.x table: ${T.rows.length} rows, ${T.rows.filter((r) => r.rawHighS).length} of them low-S normalisation cases`,
    T.rows.length === 48 && T.rows.filter((r) => r.rawHighS).length === 27);
  ok("noble 1.x table: signDigest and pubFromPriv give every row", T.rows.every((r) => {
    const g = signDigest(r.digest, r.priv);
    return g.sig64 === r.sig64 && g.pub33 === r.pub33 && pubFromPriv(r.priv) === r.pub33;
  }));
  ok("noble 1.x table: every signature is low S and verifies; its high-S twin is refused", T.rows.every((r) => {
    const twin = r.sig64.slice(0, 66) + (N - sOf(r.sig64)).toString(16).padStart(64, "0");
    return sOf(r.sig64) <= N / 2n && verifyDigest(r.sig64, r.pub33, r.digest) && !verifyDigest(twin, r.pub33, r.digest);
  }));
}

console.log(`\n${fail === 0 ? "ALL PASS" : "FAILURES"}: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
