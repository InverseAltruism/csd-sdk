// @inversealtruism/csd-codec conformance — every output is checked against the Rust node's golden vectors.
// This is the gate: if any byte diverges from canonical Rust, the build fails.
import {
  serialize, deserialize, txid, sighash, strippedTx,
  serializeHeader, deserializeHeader, HEADER_BYTES, headerHash, bitsToTarget, powOk, merkleRoot, verifyMerkleProof, merkleBranch,
  payloadHash, canonicalJson, bytesToHex, hb, workForBits, MAX_U128,
  COINBASE_TXID, COINBASE_VOUT, isCoinbaseInput,
  blockReward, blockRewardBase, emittedSupplyBase, maxSupplyBase, INITIAL_REWARD, HALVING_INTERVAL,
  CHAIN_ID, CHAIN_ID_HASH, GENESIS_TIME, GENESIS_HASH, EPOCH_LEN, epochOf,
  SLH_PUB_BYTES, SLH_SIG_BYTES, SLH_TX_CONTEXT, SCRIPTSIG_OLD_BYTES, SCRIPTSIG_OLD_TAG, SCRIPTSIG_OLD_PUB_TAG, SCRIPTSIG_NEW_TAG, isHeight, SCRIPTSIG_NEW_BYTES, SCRIPTSIG_SAME_TAG,
  KEY_RECORD_DOMAIN, KEY_RECORD_URI, KEY_RECORD_EXPIRY_MAX, KEY_COMMIT_TAG, hx, u64, utf8ToBytes,
  wtxid, sigTreeRoot, sigTreeRootOfEntries, sha256d, HEADER_VERSION_PQ, MAX_FUTURE_DRIFT_SECS_PQ, COINBASE_VERSION_PQ, COINBASE_FIXED_BYTES_PQ,
  MAX_COINBASE_SCRIPTSIG_BYTES_PQ, PQ_HEIGHT, KEY_RECORDS_FROM, SLH_SIGNIN_CONTEXT, type Tx,
  TX_VERSION, MIN_OUTPUT_VALUE, MIN_FEE_TX, MIN_FEE_PER_BYTE, MIN_FEE_PROPOSE, MIN_FEE_ATTEST, COINBASE_MATURITY, SCRIPTSIG_SAME_BYTES,
  rulesFeeFloor, nodeFeeFloor, DEFAULT_MIN_FEE_TX, DEFAULT_MIN_FEE_PER_BYTE,
  MAX_TX_BYTES, MAX_TX_INPUTS, MAX_TX_OUTPUTS, MAX_DOMAIN_BYTES, MAX_URI_BYTES, MAX_BLOCK_BYTES, MAX_BLOCK_BYTES_PQ,
  MAX_BLOCK_BYTES_WITHOUT_SIGNATURES_PQ, deserializeBlock, blockBytesWithoutSignatures, concatBytes, rustTrim, isBytes, isBytesOf, isNewSigArea,
  isKeyRecordsFrom, keyRecordCommitment, keyRecordShapeCommitment,
} from "../src/index.js";
import { Buffer } from "node:buffer";
import { runInNewContext } from "node:vm";
import { sha256 } from "@noble/hashes/sha256";
import { GOLDEN_HEADER, GOLDEN_TX, GOLDEN_POW, GOLDEN_GENESIS, TX_VECTORS, HEADER_VECTORS, LIVE_BLOCKS, KEY_RECORD_FIXED, KEY_RECORD_BINDING_TX, KEY_RECORD_BINDING_TX_700, KEY_RECORD_KEYS, KEY_RECORD_NEW_FORM_SIG, SIG_TREE_RFC9162, PQ_BLOCK_PARAMS } from "@inversealtruism/csd-vectors";

let pass = 0, fail = 0;
const eq = (n: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  ok ? pass++ : fail++;
  console.log(`  ${ok ? "✅" : "❌"} ${n}`);
  if (!ok) console.log(`     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`);
};
const hxOf = (b: Uint8Array) => "0x" + bytesToHex(b);

console.log("— transaction codec (golden_vectors.rs) —");
for (const v of TX_VECTORS) {
  eq("serialize(tx) == expected bincode bytes", hxOf(serialize(v.tx)), v.expectedConsensusBytes);
  eq("txid(tx) == expected (stripped)", txid(v.tx), v.expectedTxid);
  eq("sighash(tx) == expected (CSD_SIG_V1)", sighash(v.tx), v.expectedSighash);
  // round-trip: deserialize(serialize(tx)) reproduces the struct (compare via re-serialize)
  eq("deserialize ∘ serialize round-trips", hxOf(serialize(deserialize(serialize(v.tx)))), v.expectedConsensusBytes);
}
// stripped serialization differs from full (script_sig cleared on the non-coinbase input)
eq("stripped tx clears the non-coinbase script_sig", strippedTx(GOLDEN_TX.tx).inputs[0]!.scriptSig, "0x");

console.log("\n— block header (golden_vectors.rs) —");
for (const v of HEADER_VECTORS) {
  eq("serializeHeader == expected 84-byte bytes", hxOf(serializeHeader(v.header)), v.expectedConsensusBytes);
  eq("serializeHeader length == 84", serializeHeader(v.header).length, 84);
  eq("headerHash == expected", headerHash(v.header), v.expectedHeaderHash);
}

console.log("\n- deserializeHeader: the inverse of serializeHeader -");
for (const h of [...HEADER_VECTORS.map((v) => v.header), ...LIVE_BLOCKS.map((b) => b.header)]) {
  const rec = serializeHeader(h);
  eq("serializeHeader(deserializeHeader(rec)) == rec", hxOf(serializeHeader(deserializeHeader(rec))), hxOf(rec));
  eq("deserializeHeader(rec) has the source fields", deserializeHeader(rec), { ...h, time: Number(h.time) });
}
{
  const big = { ...GOLDEN_HEADER.header, time: 2n ** 60n + 1n };
  const back = deserializeHeader(serializeHeader(big));
  eq("a u64 time above 2^53 comes back as the exact bigint", typeof back.time === "bigint" && back.time === big.time, true);
  const errOf = (b: Uint8Array) => { try { deserializeHeader(b); return ""; } catch (e) { return String(e); } };
  eq("a record one byte short is refused", /84 bytes/.test(errOf(serializeHeader(GOLDEN_HEADER.header).subarray(1))), true);
  eq("a record one byte long is refused", /84 bytes/.test(errOf(new Uint8Array(HEADER_BYTES + 1))), true);
}

console.log("\n— PoW target (compact bits) —");
eq("bitsToTarget(POW_LIMIT_BITS) == expected BE target", hxOf(bitsToTarget(GOLDEN_POW.bits)), GOLDEN_POW.expectedTargetBE);
// a hash equal to the target passes; sanity: all-FF hash must fail vs the pow-limit target
eq("powOk: all-0x00 hash passes pow-limit", powOk(new Uint8Array(32), GOLDEN_POW.bits), true);
eq("powOk: all-0xff hash fails pow-limit", powOk(new Uint8Array(32).fill(0xff), GOLDEN_POW.bits), false);
// NEW-1 regression: bits EASIER than the pow limit must be rejected even for a trivially-small hash —
// the node gates on bits_within_pow_limit (chain/pow.rs); without it the SDK light client would deem
// an out-of-consensus low-difficulty header "valid". workForBits must likewise yield NO work.
eq("powOk: REJECTS easier-than-limit bits (NEW-1)", powOk(new Uint8Array(32), GOLDEN_POW.beyondLimitBits), false);
eq("workForBits: 0 for easier-than-limit bits (NEW-1)", workForBits(GOLDEN_POW.beyondLimitBits).toString(), "0");
// the golden header uses the frozen 0x1f00ffff (beyond-limit) serialization bits; powOk must still mirror
// the node: easier-than-limit ⇒ false, regardless of the hash.
eq("powOk matches the node for the golden header", powOk(hb(GOLDEN_HEADER.expectedHeaderHash), GOLDEN_HEADER.header.bits),
  (() => { const t = bitsToTarget(GOLDEN_HEADER.header.bits); const lim = bitsToTarget(GOLDEN_POW.bits);
    const gt = (x: Uint8Array, y: Uint8Array) => { for (let i = 0; i < 32; i++) { if (x[i]! > y[i]!) return true; if (x[i]! < y[i]!) return false; } return false; };
    if (t.every((b) => b === 0) || gt(t, lim)) return false; // invalid or easier than pow limit
    const h = hb(GOLDEN_HEADER.expectedHeaderHash); for (let i = 0; i < 32; i++) { if (h[i]! < t[i]!) return true; if (h[i]! > t[i]!) return false; } return true; })());

console.log("\n— merkle —");
// single tx → root == txid
eq("merkleRoot([txid]) == txid (single tx)", merkleRoot([GOLDEN_TX.expectedTxid]), GOLDEN_TX.expectedTxid);
// build a 5-leaf tree, prove every leaf via its branch
const leaves = Array.from({ length: 5 }, (_, i) => "0x" + bytesToHex(new Uint8Array(32).fill(i + 1)));
const root = merkleRoot(leaves);
let allProofs = true;
leaves.forEach((leaf, i) => { if (!verifyMerkleProof(leaf, i, merkleBranch(leaves, i), root)) allProofs = false; });
eq("merkleBranch+verify round-trips for all 5 leaves (odd-row dup)", allProofs, true);
eq("a wrong position fails verification", verifyMerkleProof(leaves[0]!, 1, merkleBranch(leaves, 0), root), false);
// B8-sdklow (REBIND, audit LOW): the function DECLARES boolean but used to THROW on a malformed
// sibling/txid/root (non-hex, odd length). A verifier that crashes on hostile input instead of refusing
// is an availability hole at a trust boundary; malformed proof material is a FAILED verification.
eq("malformed sibling hex -> false, not a throw", verifyMerkleProof(leaves[0]!, 0, ["not-hex!"], root), false);
eq("malformed txid hex -> false, not a throw", verifyMerkleProof("0xzz", 0, merkleBranch(leaves, 0), root), false);
eq("malformed root hex -> false, not a throw", verifyMerkleProof(leaves[0]!, 0, merkleBranch(leaves, 0), "junk!"), false);
eq("odd-length sibling hex -> false, not a throw", verifyMerkleProof(leaves[0]!, 0, ["0xabc"], root), false);

console.log("\n— content addressing —");
eq("canonicalJson sorts keys + is compact", canonicalJson({ b: 1, a: [2, { d: 4, c: 3 }] }), '{"a":[2,{"c":3,"d":4}],"b":1}');
eq("payloadHash is a 0x..64 sha256", /^0x[0-9a-f]{64}$/.test(payloadHash({ x: 1 })), true);
// hardening: undefined values are dropped (valid, re-parseable JSON) — no {a:undefined} collision
eq("canonicalJson drops undefined keys", canonicalJson({ a: undefined, b: 1 }), '{"b":1}');
eq("canonicalJson {a:undefined,b:1} == {b:1}", payloadHash({ a: undefined, b: 1 }), payloadHash({ b: 1 }));
eq("canonicalJson output is always valid JSON", (() => { try { JSON.parse(canonicalJson({ a: undefined, b: [undefined, 1] })); return true; } catch { return false; } })(), true);
// hardening: deep nesting throws (DoS guard) rather than overflowing the stack
{
  let deep: any = 1; for (let i = 0; i < 5000; i++) deep = [deep];
  let threw = false; try { canonicalJson(deep); } catch { threw = true; }
  eq("canonicalJson rejects pathologically deep input (no stack overflow)", threw, true);
}

console.log("\n— u64 encoding guards (consensus primitive) —");
eq("u64 rejects a Number ≥ 2^53 (precision loss)", (() => { try { serialize({ version: 1, locktime: 0, app: { type: "None" }, inputs: [], outputs: [{ value: 9007199254740993, scriptPubkey: "0x" + "cd".repeat(20) }] } as any); return false; } catch { return true; } })(), true);
eq("u64 rejects a negative value", (() => { try { serialize({ version: 1, locktime: 0, app: { type: "None" }, inputs: [], outputs: [{ value: -1, scriptPubkey: "0x" + "cd".repeat(20) }] } as any); return false; } catch { return true; } })(), true);
eq("u64 ACCEPTS a large value as bigint (no precision loss)", (() => { try { serialize({ version: 1, locktime: 0, app: { type: "None" }, inputs: [], outputs: [{ value: 90000000000000000n, scriptPubkey: "0x" + "cd".repeat(20) }] } as any); return true; } catch { return false; } })(), true);

console.log("\n— u32 encoding guards (symmetry with u64; no silent >>>0 wrap) —");
const serU32 = (patch: any) => { try { serialize({ version: 1, locktime: 0, app: { type: "None" }, inputs: [{ prevTxid: "0x" + "11".repeat(32), vout: 0, scriptSig: "0x" }], outputs: [], ...patch } as any); return false; } catch { return true; } };
eq("u32 rejects version ≥ 2^32 (would wrap to a different signed value)", serU32({ version: 4294967296 }), true);
eq("u32 rejects a negative vout (would wrap to the 0xffffffff coinbase sentinel)", serU32({ inputs: [{ prevTxid: "0x" + "11".repeat(32), vout: -1, scriptSig: "0x" }] }), true);
eq("u32 ACCEPTS vout = 4294967295 (real coinbase sentinel, a valid u32)", (() => { try { serialize({ version: 1, locktime: 0, app: { type: "None" }, inputs: [{ prevTxid: "0x".padEnd(66, "0"), vout: 4294967295, scriptSig: "0x" }], outputs: [] } as any); return true; } catch { return false; } })(), true);
eq("u32 rejects an Attest score ≥ 2^32", (() => { try { serialize({ version: 1, locktime: 0, app: { type: "Attest", proposalId: "0x" + "22".repeat(32), score: 4294967296, confidence: 0 }, inputs: [{ prevTxid: "0x" + "11".repeat(32), vout: 0, scriptSig: "0x" }], outputs: [] } as any); return false; } catch { return true; } })(), true);

console.log("\n— real mainnet blocks (live regression) —");
for (const b of LIVE_BLOCKS) {
  eq(`block ${b.height}: headerHash == on-chain hash`, headerHash(b.header), b.hash);
  eq(`block ${b.height}: powOk(hash, bits) == true`, powOk(hb(b.hash), b.header.bits), true);
  eq(`block ${b.height}: merkleRoot(txids) == header.merkle`, merkleRoot(b.txids), b.header.merkle);
}

console.log("\n— deserialize untrusted-input guards (C-S1: match node MAX_TX limits + canonicality) —");
const throwsD = (b: Uint8Array) => { try { deserialize(b); return false; } catch { return true; } };
const validBytes = serialize(TX_VECTORS[0]!.tx);
eq("deserialize accepts a valid tx", throwsD(validBytes), false);
eq("deserialize REJECTS trailing bytes (non-canonical)", throwsD(new Uint8Array([...validBytes, 0x00])), true);
eq("deserialize REJECTS oversized input (> 100,000 bytes)", throwsD(new Uint8Array(100_001)), true);
// version(4)=1 ‖ nIn(8 LE)=513 → caps before any allocation/loop
eq("deserialize REJECTS too many inputs (513 > 512) before allocating", throwsD(new Uint8Array([1,0,0,0, 1,2,0,0,0,0,0,0])), true);
// version ‖ nIn=0 ‖ nOut=513
eq("deserialize REJECTS too many outputs (513 > 512) before allocating", throwsD(new Uint8Array([1,0,0,0, 0,0,0,0,0,0,0,0, 1,2,0,0,0,0,0,0])), true);
// The accept side of each node limit, at its literal value (a limit that drifts down fails here).
{
  const base = TX_VECTORS[0]!.tx;
  const inp = base.inputs[0]!, out = base.outputs[0]!;
  const sized = (uriLen: number) => serialize({ ...base, app: { type: "Propose", domain: "d", payloadHash: "0x" + "11".repeat(32), uri: "u".repeat(uriLen), expiresEpoch: 0 } });
  const fill = 100_000 - sized(0).length;
  eq("a tx of exactly 100,000 bytes decodes", sized(fill).length === 100_000 && !throwsD(sized(fill)), true);
  eq("the same tx one byte longer is refused", sized(fill + 1).length === 100_001 && throwsD(sized(fill + 1)), true);
  eq("a tx with 512 inputs decodes", throwsD(serialize({ ...base, inputs: Array.from({ length: 512 }, () => inp) })), false);
  eq("a tx with 512 outputs decodes", throwsD(serialize({ ...base, outputs: Array.from({ length: 512 }, () => out) })), false);
  // A complete 513-input (513-output) tx, so the refusal can only come from the count limit, not a short buffer.
  const errD = (b: Uint8Array) => { try { deserialize(b); return ""; } catch (e) { return String((e as Error).message); } };
  eq("a complete tx with 513 inputs is refused on the input limit", /too many inputs/.test(errD(serialize({ ...base, inputs: Array.from({ length: 513 }, () => inp) }))), true);
  eq("a complete tx with 513 outputs is refused on the output limit", /too many outputs/.test(errD(serialize({ ...base, outputs: Array.from({ length: 513 }, () => out) }))), true);
}

console.log("\n— chainwork u128 faithfulness (A-S4: clamp per-block work to u128 like the node) —");
eq("workForBits clamps an extreme low-target to MAX_U128", workForBits(0x10000001) === MAX_U128, true);
eq("MAX_U128 is the node's u128 ceiling, 2^128 - 1", workForBits(0x10000001) === (1n << 128n) - 1n, true);
eq("workForBits at real difficulty is NOT clamped (< MAX_U128)", workForBits(LIVE_BLOCKS[0]!.header.bits) < MAX_U128, true);
eq("workForBits at real difficulty is > 0", workForBits(LIVE_BLOCKS[0]!.header.bits) > 0n, true);

console.log("\n- chain identity params match the node's -");
eq("CHAIN_ID_HASH is sha256(CHAIN_ID)", "0x" + bytesToHex(sha256(new TextEncoder().encode(CHAIN_ID))), "0x" + bytesToHex(CHAIN_ID_HASH));
eq("CHAIN_ID is the mainnet id", CHAIN_ID, "compute-substrate-mainnet");
eq("GENESIS_TIME and GENESIS_HASH match the node's genesis anchor", [GENESIS_TIME, GENESIS_HASH], [GOLDEN_GENESIS.time, GOLDEN_GENESIS.hash]);

console.log("\n— coinbase sentinels + exact-bigint emission (Plan 57 B4) —");
eq("coinbase sentinel exports match the wire constants", COINBASE_TXID === "0x" + "00".repeat(32) && COINBASE_VOUT === 0xffffffff, true);
eq("isCoinbaseInput: true only for the exact sentinel pair",
  isCoinbaseInput({ prevTxid: COINBASE_TXID, vout: COINBASE_VOUT, scriptSig: "0x" })
  && !isCoinbaseInput({ prevTxid: COINBASE_TXID, vout: 0, scriptSig: "0x" })
  && !isCoinbaseInput({ prevTxid: "0x" + "11".repeat(32), vout: COINBASE_VOUT, scriptSig: "0x" }), true);
eq("blockRewardBase mirrors blockReward across era boundaries",
  [0, 1, HALVING_INTERVAL - 1, HALVING_INTERVAL, HALVING_INTERVAL * 2, HALVING_INTERVAL * 63, HALVING_INTERVAL * 64]
    .every((h) => blockRewardBase(h) === BigInt(blockReward(h))), true);
eq("emittedSupplyBase: a genesis-only chain has emitted one reward (blocks 0..0)", emittedSupplyBase(0) === BigInt(INITIAL_REWARD), true);
// Live-chain pin (2026-07-02, tip 45560): the indexer's DB-derived emitted supply
// (SUM(coinbase) - SUM(fees)) was 227805000000000 = 45561 blocks x 50 CSD. This is the
// off-by-one contract consumers must rely on: blocks 0..height INCLUSIVE.
eq("emittedSupplyBase matches the live indexer emitted_supply at height 45560", emittedSupplyBase(45560) === 227_805_000_000_000n, true);
eq("emittedSupplyBase crosses the first halving exactly (one era-1 block)",
  emittedSupplyBase(HALVING_INTERVAL) === BigInt(HALVING_INTERVAL) * BigInt(INITIAL_REWARD) + BigInt(INITIAL_REWARD) / 2n, true);
eq("maxSupplyBase matches the live indexer max_supply", maxSupplyBase() === 10_511_999_988_436_800n, true);
eq("emittedSupplyBase saturates at maxSupplyBase past the last era", emittedSupplyBase(HALVING_INTERVAL * 64 + 12_345) === maxSupplyBase(), true);
eq("emittedSupplyBase: negative/NaN heights emit 0n", emittedSupplyBase(-5) === 0n && emittedSupplyBase(NaN) === 0n, true);

console.log("\nMF-16: leading BOM (U+FEFF) preserved on decode (byte round-trip + txid stability)");
{
  // A Propose whose domain LEGITIMATELY begins with U+FEFF: the Rust node's bincode read_string stores
  // the bytes verbatim, so the SDK decoder must too. Pre-fix TextDecoder stripped the leading BOM, so
  // serialize(deserialize(x)) != x and the re-derived txid diverged from the node. RED-first: removing
  // `ignoreBOM: true` flips all three assertions (round-trip unequal, domain length 6, txid unequal).
  const mkBom = (domain: string): Parameters<typeof serialize>[0] => ({
    version: 1, locktime: 0,
    inputs: [{ prevTxid: "0x" + "00".repeat(32), vout: 0, scriptSig: "0x" }],
    outputs: [{ value: 1, scriptPubkey: "0x" + "cd".repeat(20) }],
    app: { type: "Propose", domain, payloadHash: "0x" + "11".repeat(32), uri: "u", expiresEpoch: 0 },
  });
  const bomTx = mkBom("﻿domain");
  const back = deserialize(serialize(bomTx));
  const backDomain = back.app.type === "Propose" ? back.app.domain : "";
  eq("MF-16: serialize(deserialize(serialize(tx))) is byte-identical (BOM preserved)", hxOf(serialize(back)), hxOf(serialize(bomTx)));
  eq("MF-16: decoded domain keeps the leading U+FEFF as content", backDomain.charCodeAt(0), 0xfeff);
  eq("MF-16: decoded domain length preserved (BOM not dropped)", backDomain.length, 7);
  eq("MF-16: txid is stable across a decode round-trip (no silent BOM drop)", txid(back), txid(bomTx));
  // PAIRED HAPPY PATH: a normal-string domain round-trips byte-identical and txid is stable (unchanged).
  const plainTx = mkBom("plain");
  const plainBack = deserialize(serialize(plainTx));
  eq("MF-16 happy path: a normal-string tx round-trips byte-identical", hxOf(serialize(plainBack)), hxOf(serialize(plainTx)));
  eq("MF-16 happy path: txid is stable for a normal-string tx", txid(plainBack), txid(plainTx));
}

console.log("\nInvalid UTF-8 in a string field is rejected on decode (the node's bincode read_string refuses it)");
{
  // `fatal: true` on the decoder: a lossy decode would turn 0xff into U+FFFD, so the decoded tx would
  // re-serialize to different bytes and a different txid than the node holds.
  const tx: Parameters<typeof serialize>[0] = {
    version: 1, locktime: 0,
    inputs: [{ prevTxid: "0x" + "00".repeat(32), vout: 0, scriptSig: "0x" }],
    outputs: [{ value: 1, scriptPubkey: "0x" + "cd".repeat(20) }],
    app: { type: "Propose", domain: "plain", payloadHash: "0x" + "11".repeat(32), uri: "u", expiresEpoch: 0 },
  };
  const good = serialize(tx);
  const at = good.length - 9;   // the one uri byte, followed only by the u64 expiresEpoch
  eq("the uri byte sits where the fixture expects it", good[at], 0x75);
  const bad = good.slice();
  bad[at] = 0xff;
  let threw = false;
  try { deserialize(bad); } catch { threw = true; }
  eq("a Propose whose uri is invalid UTF-8 fails to decode", threw, true);
  eq("the same tx with valid UTF-8 decodes to its own bytes", hxOf(serialize(deserialize(good))), hxOf(good));
}

console.log("epochOf: the one epoch selector, EPOCH_LEN blocks per epoch");
eq("EPOCH_LEN is 30", EPOCH_LEN, 30);
eq("epochOf at and around the first boundaries", [0, 29, 30, 59, 60].map(epochOf), [0, 0, 1, 1, 2]);
eq("epochOf(V29 = 88,000) floors to 2,933", epochOf(88_000), 2_933);

// The post-quantum constants against the frozen key-record vectors (sections 1 to 4) and the node's specification.
{
  const ok = (n: string, c: boolean) => eq(n, c, true);
  const F = KEY_RECORD_FIXED, b = KEY_RECORD_BINDING_TX;
  ok("KEY_COMMIT_TAG hashes to the frozen tag hash", hx(sha256(utf8ToBytes(KEY_COMMIT_TAG))) === F.tagSha256 && KEY_COMMIT_TAG.length === 10);
  ok("KEY_RECORD_DOMAIN and KEY_RECORD_URI are the frozen topic and text bytes",
    hx(utf8ToBytes(KEY_RECORD_DOMAIN)) === F.topicBytes && hx(utf8ToBytes(KEY_RECORD_URI)) === F.textBytes && KEY_RECORD_URI.length === 17);
  ok("SLH_TX_CONTEXT is the frozen context bytes", hx(utf8ToBytes(SLH_TX_CONTEXT)) === F.txContextBytes);
  ok("SLH_SIGNIN_CONTEXT is the 11 bytes of csd/siwc/v1", hx(utf8ToBytes(SLH_SIGNIN_CONTEXT)) === "0x6373642f736977632f7631");
  ok("the frozen expiry encodes as its 8 bytes; KEY_RECORD_EXPIRY_MAX is 2^32 - 1", hx(u64(F.expiry)) === F.expiryBytes && KEY_RECORD_EXPIRY_MAX === 2 ** 32 - 1);
  ok("SLH-DSA-SHA2-128s lengths: a 32-byte key (the frozen keys) and a 7,856-byte signature",
    SLH_PUB_BYTES === 32 && KEY_RECORD_KEYS.every((k) => hb(k.pub32).length === SLH_PUB_BYTES) && SLH_SIG_BYTES === 7_856);
  ok("signature areas: the old form is the frozen 99 bytes, the new is the tag 1, the key and the signature, the same-address form the tag 2",
    hb(b.scriptSig).length === SCRIPTSIG_OLD_BYTES && hb(b.scriptSig)[0] === SCRIPTSIG_OLD_TAG && hb(b.scriptSig)[65] === SCRIPTSIG_OLD_PUB_TAG && SCRIPTSIG_OLD_PUB_TAG === 33 && SCRIPTSIG_NEW_TAG === 1 && SCRIPTSIG_NEW_BYTES === 1 + 32 + 7_856 && SCRIPTSIG_SAME_TAG === 2);
  ok("the frozen binding transaction: its 279 bytes, 180 stripped bytes, txid and digest", hx(serialize(b.tx)) === b.bytes &&
    hx(serialize(strippedTx(b.tx))) === b.strippedBytes && txid(b.tx) === b.txid && sighash(b.tx) === b.sighash && KEY_RECORD_NEW_FORM_SIG.digest === b.sighash);
  ok("isHeight: a non-negative safe integer and nothing else", [0, 1, 2 ** 53 - 1].every(isHeight) &&
    ![-1, 1.5, 2 ** 53, Number.NaN, Number.POSITIVE_INFINITY, "1", null, undefined, 1n].some(isHeight));
  const back = deserialize(hb(b.bytes));
  ok("the 279 bytes decode to the same transaction", hx(serialize(back)) === b.bytes && txid(back) === b.txid);
  ok("each frozen 84-byte record is the binding transaction's payload with that key's commitment", KEY_RECORD_KEYS.every((k) => {
    const bytes = serialize({ ...b.tx, app: { ...b.tx.app, payloadHash: k.commitment } });
    return hb(k.record).length === 84 && hx(bytes.subarray(bytes.length - 84)) === k.record;
  }));
}

// A key record carries K in its transaction's locktime: section 3 where K is 700 (the node's maintainer's WHOLE_TX_700).
{
  const ok = (n: string, c: boolean) => eq(n, c, true);
  const b = KEY_RECORD_BINDING_TX, b7 = KEY_RECORD_BINDING_TX_700, A = KEY_RECORD_KEYS[0]!.commitment;
  ok("section 3 where K is 700: its 279 bytes, stripped bytes, txid and digest", hx(serialize(b7.tx)) === b7.bytes && hb(b7.bytes).length === 279 &&
    hx(serialize(strippedTx(b7.tx))) === b7.strippedBytes && txid(b7.tx) === b7.txid && sighash(b7.tx) === b7.sighash && b7.tx.locktime === 700);
  const s0 = hb(b.strippedBytes), s7 = hb(b7.strippedBytes);
  ok("its stripped bytes differ from section 3's in bytes 92 and 93 alone: 700 is bc 02 00 00",
    s0.length === 180 && s7.length === 180 && [...s7].flatMap((x, i) => (x === s0[i] ? [] : [i])).join() === "92,93" && hx(s7.subarray(92, 96)) === "0xbc020000");
  ok("it is a key record of key A where K is 700, and at no other K", keyRecordCommitment(b7.tx, 700) === A &&
    [1, 699, 701, 2 ** 32 - 1].every((k) => keyRecordCommitment(b7.tx, k) === null) && keyRecordCommitment(b7.tx, null) === null);
  ok("the frozen section 3, locktime 0, is a key record at no K, and has a key record's payload",
    [1, 700, 2 ** 32 - 1, null].every((k) => keyRecordCommitment(b.tx, k) === null) && keyRecordShapeCommitment(b.tx.app) === A);
  ok("isKeyRecordsFrom: null or a height from 1 to 2^32 - 1", [null, 1, 700, 2 ** 32 - 1].every(isKeyRecordsFrom) &&
    ![0, -1, 2 ** 32, 700.5, undefined, "700", 700n].some(isKeyRecordsFrom));
  ok("keyRecordCommitment throws a RangeError on a K isKeyRecordsFrom refuses", [0, 2 ** 32, -1, 700.5, undefined].every((k) => {
    try { keyRecordCommitment(b7.tx, k as number); return false; } catch (e) { return e instanceof RangeError; }
  }));
}

// The block rules of H: the node's constants, the whole-transaction hash and the signature tree (RFC 9162).
{
  const ok = (n: string, c: boolean) => eq(n, c, true);
  const P = PQ_BLOCK_PARAMS, T = SIG_TREE_RFC9162, b = KEY_RECORD_BINDING_TX;
  ok("the header version, the clock bound and the coinbase area of H are the node's", HEADER_VERSION_PQ === P.headerVersion &&
    MAX_FUTURE_DRIFT_SECS_PQ === P.maxTimeAheadSecs && COINBASE_VERSION_PQ === P.coinbaseVersion && COINBASE_FIXED_BYTES_PQ === P.coinbaseFixedBytes &&
    MAX_COINBASE_SCRIPTSIG_BYTES_PQ === P.coinbaseMaxBytes);
  ok("the tree over the first n reference entries is the reference root, n = 1 to 8", T.roots.every((r, i) => sigTreeRootOfEntries(T.entries.slice(0, i + 1).map(hb)) === r));
  ok("the empty tree is SHA-256 of nothing", sigTreeRootOfEntries([]) === T.empty);
  ok("wtxid is sha256d of the whole transaction, its signature area inside", wtxid(b.tx) === hx(sha256d(hb(b.bytes))) && wtxid(b.tx) !== b.txid);
  const resigned = { ...b.tx, inputs: [{ ...b.tx.inputs[0]!, scriptSig: b.scriptSig.slice(0, -2) + "99" }] };
  ok("another signature over the same body: the same txid, another wtxid", txid(resigned) === b.txid && wtxid(resigned) !== wtxid(b.tx));
  const cb: Tx = { version: 1, inputs: [{ prevTxid: COINBASE_TXID, vout: COINBASE_VOUT, scriptSig: hx(u64(5)) }], outputs: [{ value: 50, scriptPubkey: "0x" + "01".repeat(20) }], locktime: 5, app: { type: "None" } };
  const leaf = (tx: Tx) => hx(sha256(new Uint8Array([0, ...hb(wtxid(tx))])));
  ok("a block's root leaves out the coinbase: alone it is the empty tree's, with one transaction that transaction's leaf",
    sigTreeRoot([cb]) === T.empty && sigTreeRoot([cb, b.tx]) === leaf(b.tx) && sigTreeRoot([{ ...cb, locktime: 6 }, b.tx]) === leaf(b.tx));
  ok("a changed signature or another order changes the root", sigTreeRoot([cb, b.tx, resigned]) !== sigTreeRoot([cb, b.tx, b.tx]) &&
    sigTreeRoot([cb, b.tx, resigned]) !== sigTreeRoot([cb, resigned, b.tx]));
}

// H and K: unnamed (null, not undefined) until the release that names them; once named, a pair a node build can have.
{
  const ok = (n: string, c: boolean) => eq(n, c, true);
  ok("PQ_HEIGHT and KEY_RECORDS_FROM are null while the node names neither", PQ_HEIGHT === null && KEY_RECORDS_FROM === null);
  const k = KEY_RECORDS_FROM as number | null, h = PQ_HEIGHT as number | null;
  ok("K and H are named together (a node reports K only with H): both null, or K a height above 0 at or below H",
    (k === null) === (h === null) && (k === null || (isHeight(k) && k > 0 && isHeight(h) && k <= h)));
}

// The node's values at adb01e2, src/params/mod.rs: MAX_TX_BYTES :30, MAX_TX_INPUTS :31, MAX_TX_OUTPUTS :32,
// MAX_SCRIPTSIG_BYTES :33, MAX_DOMAIN_BYTES :34, MAX_URI_BYTES :35, MAX_BLOCK_BYTES :39, MIN_FEE_PROPOSE :105,
// MIN_FEE_ATTEST :106, SCRIPTSIG_NEW_BYTES :167, COINBASE_MATURITY :177, MIN_FEE_TX :195, MIN_FEE_PER_BYTE :196,
// MIN_OUTPUT_VALUE :197, TX_VERSION :200, MAX_BLOCK_BYTES_PQ :329, MAX_BLOCK_BYTES_WITHOUT_SIGNATURES_PQ :346; the
// single byte of the same form, src/state/utxo.rs:798 (validate_tx_structure_noncoinbase).
{
  const ok = (n: string, c: boolean) => eq(n, c, true);
  ok("the transaction limits: 100,000 bytes, 512 inputs, 512 outputs; a topic 128 bytes, a text 512",
    MAX_TX_BYTES === 100_000 && MAX_TX_INPUTS === 512 && MAX_TX_OUTPUTS === 512 && MAX_DOMAIN_BYTES === 128 && MAX_URI_BYTES === 512);
  ok("the signature areas' lengths: 99, 7,889 and 1", SCRIPTSIG_OLD_BYTES === 99 && SCRIPTSIG_NEW_BYTES === 7_889 && SCRIPTSIG_SAME_BYTES === 1);
  ok("the fee floors before H: 25,000,000 a record, 5,000,000 an attestation", MIN_FEE_PROPOSE === 25_000_000 && MIN_FEE_ATTEST === 5_000_000);
  ok("from H: version 1, outputs of 10,000 at least, a fee of 10,000 and 1 a byte at least, a reward's wait of 100 blocks",
    TX_VERSION === 1 && MIN_OUTPUT_VALUE === 10_000 && MIN_FEE_TX === 10_000 && MIN_FEE_PER_BYTE === 1 && COINBASE_MATURITY === 100);
  ok("the block limits: 2 MiB before H, 8 MiB from H with 2 MiB of it outside signatures",
    MAX_BLOCK_BYTES === 2_097_152 && MAX_BLOCK_BYTES_PQ === 8_388_608 && MAX_BLOCK_BYTES_WITHOUT_SIGNATURES_PQ === 2_097_152);
}

// The rules' fee floor from H (enforce_app_fee_floor, src/state/utxo.rs:1117-1128 at f4a47b3) and a node's default
// price (src/net/mempool.rs:40-41, own_floor_unpaid 178-191): the larger of the flat part and the bytes times the rate.
{
  const ok = (n: string, c: boolean) => eq(n, c, true);
  ok("the rules' floor: 10,000 up to 10,000 bytes, then 1 a byte", rulesFeeFloor(0) === 10_000 && rulesFeeFloor(250) === 10_000 &&
    rulesFeeFloor(10_000) === 10_000 && rulesFeeFloor(10_001) === 10_001 && rulesFeeFloor(100_000) === 100_000);
  ok("a node's default price: 100,000 and 10 a byte", DEFAULT_MIN_FEE_TX === 100_000 && DEFAULT_MIN_FEE_PER_BYTE === 10 &&
    nodeFeeFloor(250) === 100_000 && nodeFeeFloor(10_000) === 100_000 && nodeFeeFloor(10_001) === 100_010 && nodeFeeFloor(100_000) === 1_000_000);
  ok("the default price is never under the rules' floor, for every size a transaction can have",
    Array.from({ length: MAX_TX_BYTES + 1 }, (_, b) => b).every((b) => nodeFeeFloor(b) >= rulesFeeFloor(b)));
}

// rustTrim: the node's str::trim, Unicode White_Space, which JS String#trim does not match.
eq("rustTrim strips tab, NEL, NBSP and U+3000 and keeps U+FEFF and U+200B", ["\t a \u0085", "\u00a0\u3000b", "\ufeff", "\u200b"].map(rustTrim), ["a", "b", "\ufeff", "\u200b"]);

// A block from its consensus bytes, and its size without signatures.
{
  const ok = (n: string, c: boolean) => eq(n, c, true);
  const throws = (f: () => unknown) => { try { f(); return false; } catch { return true; } };
  const header = HEADER_VECTORS[0]!.header;
  const cb: Tx = { version: 1, inputs: [{ prevTxid: COINBASE_TXID, vout: COINBASE_VOUT, scriptSig: hx(new Uint8Array(45).fill(7)) }], outputs: [{ value: 50n, scriptPubkey: "0x" + "01".repeat(20) }], locktime: 9, app: { type: "None" } };
  const spend: Tx = { version: 1, inputs: [
    { prevTxid: "0x" + "aa".repeat(32), vout: 0, scriptSig: hx(new Uint8Array(SCRIPTSIG_NEW_BYTES).fill(1)) },
    { prevTxid: "0x" + "aa".repeat(32), vout: 1, scriptSig: "0x02" },
  ], outputs: [{ value: 10_000n, scriptPubkey: "0x" + "02".repeat(20) }], locktime: 0, app: { type: "None" } };
  const blockBytes = (txs: Tx[]) => concatBytes(serializeHeader(header), u64(txs.length), ...txs.map(serialize));
  const bytes = blockBytes([cb, spend, GOLDEN_TX.tx]);
  const block = deserializeBlock(bytes);
  ok("a block decodes to its header and its transactions, each re-encoding to its bytes",
    hx(serializeHeader(block.header)) === hx(serializeHeader(header)) && block.txs.length === 3 &&
    block.txs.every((t, i) => hx(serialize(t)) === hx(serialize([cb, spend, GOLDEN_TX.tx][i]!))));
  const sigs = SCRIPTSIG_NEW_BYTES + 1 + hb(GOLDEN_TX.tx.inputs[0]!.scriptSig).length;
  ok("its size without signatures: every area of every transaction after the coinbase taken away, the coinbase's kept",
    blockBytesWithoutSignatures(block, bytes.length) === bytes.length - sigs);
  ok("a block of its coinbase alone loses nothing", blockBytesWithoutSignatures(deserializeBlock(blockBytes([cb])), blockBytes([cb]).length) === blockBytes([cb]).length);
  ok("a size below the signature bytes is refused", throws(() => blockBytesWithoutSignatures(block, sigs - 1)) && throws(() => blockBytesWithoutSignatures(block, 1.5)));
  ok("a trailing byte or a missing one is refused", throws(() => deserializeBlock(concatBytes(bytes, new Uint8Array(1)))) && throws(() => deserializeBlock(bytes.subarray(0, bytes.length - 1))));
  const forged = concatBytes(serializeHeader(header), u64(2n ** 40n), serialize(cb));
  const t0 = Date.now();
  ok("a count of 2^40 over one transaction's bytes ends at the end of the bytes", throws(() => deserializeBlock(forged)) && Date.now() - t0 < 1_000);
  const big: Tx = { ...spend, inputs: [{ ...spend.inputs[0]!, scriptSig: hx(new Uint8Array(MAX_TX_BYTES)) }] };
  ok("a transaction over MAX_TX_BYTES decodes inside a block, as in the node, and alone it is refused",
    deserializeBlock(blockBytes([cb, big])).txs[1]!.inputs[0]!.scriptSig.length === 2 + 2 * MAX_TX_BYTES && throws(() => deserialize(serialize(big))));
  const wide: Tx = { ...spend, outputs: Array.from({ length: MAX_TX_OUTPUTS + 1 }, () => spend.outputs[0]!) };
  ok("so does one of MAX_TX_OUTPUTS + 1 outputs", deserializeBlock(blockBytes([cb, wide])).txs[1]!.outputs.length === MAX_TX_OUTPUTS + 1 && throws(() => deserialize(serialize(wide))));
  const many: Tx = { ...spend, inputs: Array.from({ length: MAX_TX_INPUTS + 1 }, (_, n) => ({ ...spend.inputs[0]!, vout: n })) };
  ok("and one of MAX_TX_INPUTS + 1 inputs, which deserialize refuses", deserializeBlock(blockBytes([cb, many])).txs[1]!.inputs.length === MAX_TX_INPUTS + 1 && throws(() => deserialize(serialize(many))));
}

console.log("isBytes and isBytesOf (a Uint8Array from any realm, nothing else, never a throw):");
{
  const ok = (n: string, c: boolean) => eq(n, c, true);
  const calm = (f: () => boolean): boolean | "threw" => { try { return f(); } catch { return "threw"; } };
  const foreignU8 = runInNewContext("new Uint8Array(32)") as Uint8Array;
  const foreignSub = runInNewContext("class Sub extends Uint8Array {}; new Sub(32)") as Uint8Array;
  const noCtor = runInNewContext("new Uint8Array(32)") as Uint8Array;
  Object.defineProperty(noCtor, "constructor", { value: null });
  const longer = new Uint8Array(48);
  Object.defineProperty(longer, "length", { value: 32 });
  ok("a Uint8Array, a Buffer, another realm's Uint8Array, its subclass, and one whose constructor is null: bytes of their length",
    [new Uint8Array(32), Buffer.alloc(32), foreignU8, foreignSub, noCtor].every((b) => calm(() => isBytesOf(b, 32)) === true));
  ok("paired: each at another length is refused", calm(() => !isBytesOf(new Uint8Array(31), 32) && !isBytesOf(Buffer.alloc(33), 32) &&
    !isBytesOf(foreignU8, 31) && !isBytesOf(foreignSub, 33) && !isBytesOf(noCtor, 31)) === true);
  const named = (b: object) => Object.defineProperty(Object.defineProperty(b, "constructor", { value: { name: "Uint8Array" } }), "BYTES_PER_ELEMENT", { value: 1 });
  const dvNoCtor = Object.defineProperty(new DataView(new ArrayBuffer(32)), "constructor", { value: undefined });
  const lookalikes: unknown[] = [
    new Uint16Array(32), new Int8Array(32), new Uint8ClampedArray(32), new DataView(new ArrayBuffer(32)), runInNewContext("new Uint16Array(32)"),
    named(new Uint16Array(32)), named(new Int8Array(32)), named(new Uint8ClampedArray(32)), dvNoCtor,
    Object.defineProperty(new Uint16Array(32), Symbol.toStringTag, { value: "Uint8Array" }),
    { constructor: { name: "Uint8Array" }, length: 32, BYTES_PER_ELEMENT: 1 }, new Proxy(new Uint8Array(32), {}), [0, 1], "00", 32, null, undefined,
  ];
  ok("other typed arrays and DataViews, whatever their constructor says, a plain object, a proxy, an array, a string, a number, null: refused without a throw",
    lookalikes.every((b) => calm(() => isBytes(b)) === false && calm(() => isBytesOf(b, 32)) === false));
  ok("a Uint8Array's own length property does not change its length", isBytesOf(longer, 48) && !isBytesOf(longer, 32));
  const area = new Uint8Array(SCRIPTSIG_NEW_BYTES); area[0] = SCRIPTSIG_NEW_TAG;
  const foreignArea = runInNewContext("const a = new Uint8Array(n); a[0] = t; a", { n: SCRIPTSIG_NEW_BYTES, t: SCRIPTSIG_NEW_TAG }) as Uint8Array;
  ok("isNewSigArea: the new form's shape from this realm and another", isNewSigArea(area) && isNewSigArea(foreignArea));
  ok("isNewSigArea: false, never a throw, for a DataView without a constructor and a Uint16Array of the same length",
    calm(() => isNewSigArea(dvNoCtor as unknown as Uint8Array)) === false &&
    calm(() => isNewSigArea(named(new Uint16Array(SCRIPTSIG_NEW_BYTES).fill(SCRIPTSIG_NEW_TAG)) as unknown as Uint8Array)) === false);
  const longArea = new Uint8Array(SCRIPTSIG_NEW_BYTES + 1); longArea[0] = SCRIPTSIG_NEW_TAG;
  Object.defineProperty(longArea, "length", { value: SCRIPTSIG_NEW_BYTES });
  ok("isNewSigArea: one byte too long is not the new form, whatever its own length property says", isNewSigArea(longArea) === false);
}

console.log(`\n${fail === 0 ? "ALL PASS" : "FAILURES"}: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
