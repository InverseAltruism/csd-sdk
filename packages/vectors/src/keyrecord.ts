// The key record of the node's post-quantum rule: the set frozen with the node's maintainer on 2026-12-04 (cairn
// docs/Plans/93-evidence/key-record-draft-vectors-2026-12-04.md, sections 1 to 5), value for value. He checked every
// value of sections 1 to 5 against his node and took the file into his branch as a test. Nothing here is on chain;
// the old key of the binding transaction is a public test key that must never hold a coin.
import type { VTx } from "./index.js";

/** Section 1: the fixed values. */
export const KEY_RECORD_FIXED = {
  /** SHA-256 of the 10 ASCII bytes `CSD/key/v1`, the tag of the commitment's tagged hash. */
  tagSha256: "0xaa9b68ede3904def8ded2aab5744423096faffe6e9880cd66c4b36c324cb626d",
  /** The topic `csd.key`, 7 bytes. */
  topicBytes: "0x6373642e6b6579",
  /** The text `slh-dsa-sha2-128s`, 17 bytes. */
  textBytes: "0x736c682d6473612d736861322d31323873",
  /** The expiry used below, 10,000,000, as 8 bytes little-endian. */
  expiry: 10_000_000,
  expiryBytes: "0x8096980000000000",
  /** The transaction context `csd/tx/v1`, 9 bytes. */
  txContextBytes: "0x6373642f74782f7631",
} as const;

/** Section 2: a key. `keygenInput` is the 48 bytes SK.seed || SK.prf || PK.seed; `record` is the 84-byte Propose
 *  payload (variant, topic, commitment, text, expiry 10,000,000). */
export interface KeyRecordKeyVector {
  name: "A" | "B";
  keygenInput: string;
  pub32: string;
  commitment: string;
  newAddress: string;
  record: string;
}

export const KEY_RECORD_KEY_A: KeyRecordKeyVector = {
  name: "A",
  keygenInput: "0x000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f202122232425262728292a2b2c2d2e2f",
  pub32: "0x202122232425262728292a2b2c2d2e2f990ce6298792b128846a8e4a3a68954c",
  commitment: "0x1dff318c4115043acd991f5f299e0883fcecc829c526ba24ce55ae8682dffeda",
  newAddress: "0x03fc4f4d486941c2f49ad355e968e44df4f3083e",
  record: "0x0100000007000000000000006373642e6b65791dff318c4115043acd991f5f299e0883fcecc829c526ba24ce55ae8682dffeda1100000000000000736c682d6473612d736861322d313238738096980000000000",
};

export const KEY_RECORD_KEY_B: KeyRecordKeyVector = {
  name: "B",
  keygenInput: "0x" + "ff".repeat(48),
  pub32: "0xffffffffffffffffffffffffffffffff508b3b1cfe5ac21509c0801f4d4534ff",
  commitment: "0x8cc84561f9078bb42a629f83b012650ae650a4d71783228c0be3dd24abf99a16",
  newAddress: "0xf697d1e335061babe39170795bec04016c98a75d",
  record: "0x0100000007000000000000006373642e6b65798cc84561f9078bb42a629f83b012650ae650a4d71783228c0be3dd24abf99a161100000000000000736c682d6473612d736861322d313238738096980000000000",
};

export const KEY_RECORD_KEYS: readonly KeyRecordKeyVector[] = [KEY_RECORD_KEY_A, KEY_RECORD_KEY_B];

/** Section 3 as frozen on 2026-12-04: the historical locktime-0 fixture, the binding transaction of a network where key
 *  records counted from block 0. Supported rules refuse K = 0 (csd-codec isKeyRecordsFrom), and where K is named (above
 *  0) a locktime of 0 is no key record, so it binds under no supported rules. An old address binds itself to key A before the
 *  height. One input signed in the 99-byte form (an invented coin of 1 CSD), one output of change, so the fee is
 *  0.25 CSD. KEY_RECORD_BINDING_TX_700 is the same record where K is 700. */
export const KEY_RECORD_BINDING_TX = {
  oldPriv: "0x" + "00".repeat(31) + "01",
  oldPub33: "0x0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
  /** hash160(oldPub33): the record's author. */
  author: "0x751e76e8199196d454941c45d1b3a323f1433bd6",
  /** The coin input 0 spends. */
  coin: { txid: "0x" + "11".repeat(32), vout: 0, value: 100_000_000 },
  fee: 25_000_000,
  tx: {
    version: 1,
    inputs: [{
      prevTxid: "0x" + "11".repeat(32), vout: 0,
      scriptSig: "0x40278d0bb62a4361edb7ca8b02e5de07dfc7c43489bba6cab8a8a2c1cbf244ecf51ed17a9a895f803b564c1cd3b0e54d91a59e19a72b62fa2cbd9680ffbdeb3dcc210279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
    }],
    outputs: [{ value: 75_000_000, scriptPubkey: "0x751e76e8199196d454941c45d1b3a323f1433bd6" }],
    locktime: 0,
    app: {
      type: "Propose",
      domain: "csd.key",
      payloadHash: "0x1dff318c4115043acd991f5f299e0883fcecc829c526ba24ce55ae8682dffeda",
      uri: "slh-dsa-sha2-128s",
      expiresEpoch: 10_000_000,
    },
  } satisfies VTx,
  /** The transaction without its signature area, 180 bytes: the preimage of the txid. */
  strippedBytes: "0x01000000010000000000000011111111111111111111111111111111111111111111111111111111111111110000000000000000000000000100000000000000c068780400000000751e76e8199196d454941c45d1b3a323f1433bd6000000000100000007000000000000006373642e6b65791dff318c4115043acd991f5f299e0883fcecc829c526ba24ce55ae8682dffeda1100000000000000736c682d6473612d736861322d313238738096980000000000",
  /** The txid in the byte order the node prints. */
  txid: "0xecc7849813477114d2510cbd90163947bb6c1c5990571874fd0e2e8064bf430c",
  /** CSD_SIG_V1 over the 180 bytes and the chain identifier. */
  sighash: "0x1d92e53ba8c1a75dec09be8d1a8c29126fc812d78a99d5588a90e495d4cc2573",
  /** The 99-byte signature area (ECDSA, RFC 6979 nonce, low S). */
  scriptSig: "0x40278d0bb62a4361edb7ca8b02e5de07dfc7c43489bba6cab8a8a2c1cbf244ecf51ed17a9a895f803b564c1cd3b0e54d91a59e19a72b62fa2cbd9680ffbdeb3dcc210279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
  /** The whole transaction, 279 bytes. */
  bytes: "0x010000000100000000000000111111111111111111111111111111111111111111111111111111111111111100000000630000000000000040278d0bb62a4361edb7ca8b02e5de07dfc7c43489bba6cab8a8a2c1cbf244ecf51ed17a9a895f803b564c1cd3b0e54d91a59e19a72b62fa2cbd9680ffbdeb3dcc210279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f817980100000000000000c068780400000000751e76e8199196d454941c45d1b3a323f1433bd6000000000100000007000000000000006373642e6b65791dff318c4115043acd991f5f299e0883fcecc829c526ba24ce55ae8682dffeda1100000000000000736c682d6473612d736861322d313238738096980000000000",
} as const;

/** Section 3 where key records count from block 700 (the node's maintainer's vector of 2026-12-09, his
 *  WHOLE_TX_700): the same body with 700 in its locktime, which a key record carries where K is 700. Its stripped
 *  bytes differ from section 3's in bytes 92 and 93 alone (700 is bc 02 00 00). */
export const KEY_RECORD_BINDING_TX_700 = {
  keyRecordsFrom: 700,
  oldPriv: KEY_RECORD_BINDING_TX.oldPriv,
  author: KEY_RECORD_BINDING_TX.author,
  coin: KEY_RECORD_BINDING_TX.coin,
  fee: KEY_RECORD_BINDING_TX.fee,
  tx: {
    ...KEY_RECORD_BINDING_TX.tx,
    inputs: [{
      prevTxid: "0x" + "11".repeat(32), vout: 0,
      scriptSig: "0x4042c86fbc75f233f1ddc6c20ac16aa22df257f32a4b7a7ec1714b72579e972f73232f86e5002c99db8c2c8813818760c1c30d264eac1430a562d78b42e11381b6210279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
    }],
    locktime: 700,
  } satisfies VTx,
  strippedBytes: "0x01000000010000000000000011111111111111111111111111111111111111111111111111111111111111110000000000000000000000000100000000000000c068780400000000751e76e8199196d454941c45d1b3a323f1433bd6bc0200000100000007000000000000006373642e6b65791dff318c4115043acd991f5f299e0883fcecc829c526ba24ce55ae8682dffeda1100000000000000736c682d6473612d736861322d313238738096980000000000",
  txid: "0x9a69f45948192e780f331d0fb7d3c7264a0b3063c8befdd2ee70a279b688a80f",
  sighash: "0xafcdf3fa7dadf0bcde1ce900e23e3d607da7346c3d42e59205e8cb4ae727110e",
  scriptSig: "0x4042c86fbc75f233f1ddc6c20ac16aa22df257f32a4b7a7ec1714b72579e972f73232f86e5002c99db8c2c8813818760c1c30d264eac1430a562d78b42e11381b6210279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
  /** The whole transaction, 279 bytes. */
  bytes: "0x01000000010000000000000011111111111111111111111111111111111111111111111111111111111111110000000063000000000000004042c86fbc75f233f1ddc6c20ac16aa22df257f32a4b7a7ec1714b72579e972f73232f86e5002c99db8c2c8813818760c1c30d264eac1430a562d78b42e11381b6210279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f817980100000000000000c068780400000000751e76e8199196d454941c45d1b3a323f1433bd6bc0200000100000007000000000000006373642e6b65791dff318c4115043acd991f5f299e0883fcecc829c526ba24ce55ae8682dffeda1100000000000000736c682d6473612d736861322d313238738096980000000000",
} as const;

/** Section 4: key A signs the digest of section 3 under `csd/tx/v1` with the deterministic variant of FIPS 205. The
 *  7,856-byte signature is given by its hash; the signature area is the byte 01, the public key and the signature.
 *  Not a valid spend (the address of section 3 has no key record yet): a known answer for a signer and a verifier. */
export const KEY_RECORD_NEW_FORM_SIG = {
  digest: "0x1d92e53ba8c1a75dec09be8d1a8c29126fc812d78a99d5588a90e495d4cc2573",
  context: "csd/tx/v1",
  sigFirst16: "0x5d74b77cc6db21fe9c3f7bdef223309a",
  sigSha256: "0x2c11e82a7325f7bf074ed2f44a43d17e74591676a1c4e29f4e70eb948f33ef6a",
  areaSha256: "0x7dee04c9aefa8a5e7e0452ee5c67ab43ab36a86016240061edcc98519ecb1114",
} as const;

/** Section 5: the contexts at the check under which the signature of section 4 verifies (`csd/tx/v1` alone) or is
 *  refused. `flipBit` is the same context with one bit of the signature changed. `null` is no context given. */
export const KEY_RECORD_SIG_CONTEXTS: readonly { context: string | null; flipBit?: true; verifies: boolean }[] = [
  { context: "csd/tx/v1", verifies: true },
  { context: "", verifies: false },
  { context: null, verifies: false },
  { context: "csd/tx/v2", verifies: false },
  { context: "csd/login/v1", verifies: false },
  { context: "csd/tx/v1", flipBit: true, verifies: false },
];

/** Section 5: texts that are not exactly the 17 bytes. A record with one of them binds nothing before the height and
 *  does not use up the first place. */
export const KEY_RECORD_BAD_TEXTS: readonly { name: string; bytes: string }[] = [
  { name: "upper case", bytes: "0x534c482d4453412d534841322d31323873" },
  { name: "a trailing space", bytes: "0x736c682d6473612d736861322d3132387320" },
  { name: "a trailing line feed", bytes: "0x736c682d6473612d736861322d313238730a" },
  { name: "a trailing zero byte", bytes: "0x736c682d6473612d736861322d3132387300" },
  { name: "one character short", bytes: "0x736c682d6473612d736861322d313238" },
  { name: "another parameter set, slh-dsa-sha2-128f", bytes: "0x736c682d6473612d736861322d31323866" },
];

/** Section 5: spends from the address of section 3 once it is bound to key A and the height has passed. */
export const KEY_RECORD_BOUND_SPENDS: readonly { spend: string; accepted: boolean }[] = [
  { spend: "signed in the old 99-byte form with the test key of section 3, which hashes to the address", accepted: false },
  { spend: "signed in the new form with the key of vector B", accepted: false },
  { spend: "signed in the new form with the key of vector A", accepted: true },
];
