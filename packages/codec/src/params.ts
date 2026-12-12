// Compute Substrate consensus constants, frozen, lifted from the node's src/params/mod.rs
// (compute-substrate). These are NOT tunable;
// they define the chain. Verified against the node's golden vectors.
import { hexToBytes } from "@noble/hashes/utils";
import { isBytesOf } from "./bytes.js";

/** CHAIN_ID = "compute-substrate-mainnet". */
export const CHAIN_ID = "compute-substrate-mainnet";

/** sha256(CHAIN_ID): domain-separation tail in the sighash preimage. */
export const CHAIN_ID_HASH: Uint8Array = hexToBytes("1b17c7b04d05394674ca2c8e24f7433e251a1973cac2000c7b60966546e0b875");

/** Genesis block header hash (the chain's anchor; pin this in the light client). */
export const GENESIS_HASH = "0x00000052c2821f71b19c3d79dfabfb12d4076ba15d83b47d008e582aad6c0d52";
export const GENESIS_TIME = 1_777_474_800;

/** PoW / difficulty. */
export const TARGET_BLOCK_SECS = 120;
export const INITIAL_BITS = 0x1e00ffff;
export const POW_LIMIT_BITS = 0x1e00ffff;
export const LWMA_WINDOW = 45;
export const LWMA_SOLVETIME_MAX_FACTOR = 12; // max solvetime = 12 × TARGET_BLOCK_SECS = 1440s
export const MAX_FUTURE_DRIFT_SECS = 2 * 60 * 60;
export const MTP_WINDOW = 11;
export const MIN_BLOCK_SPACING_SECS = 60;

/** App layer. */
export const EPOCH_LEN = 30; // blocks per epoch (~1h)
export const epochOf = (height: number): number => Math.floor(height / EPOCH_LEN);

/** Supply / fees (base units; 1 CSD = COIN). */
export const COIN = 100_000_000;
export const INITIAL_REWARD = 50 * COIN;
export const HALVING_INTERVAL = 1_051_200;
export const MAX_HALVINGS = 64;
/** Before H the least fee of a Propose by the rules (node params: MIN_FEE_PROPOSE), 0.25 CSD; from H MIN_FEE_TX and
 *  MIN_FEE_PER_BYTE are the one floor of every transaction. The CairnX convention keeps 0.25 CSD at every height
 *  (cairnx-core CONVENTION_MIN_FEE_PROPOSE). */
export const MIN_FEE_PROPOSE = 25_000_000;
/** Before H the least fee of an Attest by the rules (node params: MIN_FEE_ATTEST), 0.05 CSD; from H as MIN_FEE_PROPOSE.
 *  The CairnX convention keeps 0.05 CSD at every height (cairnx-core CONVENTION_MIN_FEE_ATTEST). */
export const MIN_FEE_ATTEST = 5_000_000;

/** Consensus tx limits. */
export const MAX_TX_BYTES = 100_000; // 100 KB (node params: MAX_TX_BYTES)
export const MAX_TX_INPUTS = 512;
export const MAX_TX_OUTPUTS = 512;
/** The largest block the node takes before the post-quantum height H, consensus bytes (node params: MAX_BLOCK_BYTES). */
export const MAX_BLOCK_BYTES = 2 * 1024 * 1024;
/** The largest block the node takes from the post-quantum height H, consensus bytes (node params: MAX_BLOCK_BYTES_PQ);
 *  MAX_BLOCK_BYTES before H. */
export const MAX_BLOCK_BYTES_PQ = 8 * 1024 * 1024;
/** From H the most a block holds outside the signature areas of its transactions after the coinbase
 *  (blockBytesWithoutSignatures): MAX_BLOCK_BYTES, so the room above it is for signatures alone (node params:
 *  MAX_BLOCK_BYTES_WITHOUT_SIGNATURES_PQ). */
export const MAX_BLOCK_BYTES_WITHOUT_SIGNATURES_PQ = MAX_BLOCK_BYTES;
// App-payload byte caps the node enforces (node params/mod.rs: MAX_DOMAIN_BYTES / MAX_URI_BYTES; UTF-8
// byte lengths, not code points). B8-sdklow: exported so builders can refuse at build time what the node
// would reject at submit time (reject-more; a build-success/broadcast-failure is a silent trap).
export const MAX_DOMAIN_BYTES = 128;
export const MAX_URI_BYTES = 512;

/** Largest u128: the node clamps per-block work to u128 and saturating_adds cumulative chainwork. */
export const MAX_U128 = (1n << 128n) - 1n;

// The post-quantum rule change, dormant: the node's section of the same name. Every reader takes H and K as arguments,
// null while unnamed; PQ_HEIGHT and KEY_RECORDS_FROM below are their one home once a node release names them.

/** H, the fork height (the node's PQ_ACTIVATION_HEIGHT), null until the release that names it. A caller takes this
 *  value over any server's when it is set. */
export const PQ_HEIGHT: number | null = null;
/** K, the height key records count from (the node's KEY_RECORDS_FROM_HEIGHT), null until the release that names it.
 *  Named, it is above 0, at most H and at most 2^32 - 1: a key record's transaction carries it in its locktime. */
export const KEY_RECORDS_FROM: number | null = null;

/** SLH-DSA-SHA2-128s (FIPS 205), the one new signature: public key and signature lengths. */
export const SLH_PUB_BYTES = 32;
export const SLH_SIG_BYTES = 7_856;
/** The FIPS 205 context (ASCII) of every transaction signature in the new form. */
export const SLH_TX_CONTEXT = "csd/tx/v1";
/** The FIPS 205 context (ASCII) of a sign-in signature by an SLH-DSA key (csd-slh signSignInDigest, csd-siwc
 *  verifySiwcWithKeyRecord). Not consensus, the node never reads it; it differs from SLH_TX_CONTEXT so that neither
 *  kind of signature passes as the other. */
export const SLH_SIGNIN_CONTEXT = "csd/siwc/v1";
/** Signature-area forms from H. Old: the 99 bytes of today, first byte 64. New: [1][pub32][sig] on the first input of
 *  an address in a transaction. Same: the single byte [2] on that address's later inputs in the same transaction. */
export const SCRIPTSIG_OLD_BYTES = 99;
/** The old form's first byte: the length of its compact secp256k1 signature. */
export const SCRIPTSIG_OLD_TAG = 64;
/** The old form's byte 65 (after the tag and the 64 signature bytes): the length of its compressed public key. */
export const SCRIPTSIG_OLD_PUB_TAG = 33;
export const SCRIPTSIG_NEW_TAG = 1;
export const SCRIPTSIG_NEW_BYTES = 1 + SLH_PUB_BYTES + SLH_SIG_BYTES; // 7,889
export const SCRIPTSIG_SAME_TAG = 2;
/** The same form's length: the single byte SCRIPTSIG_SAME_TAG. */
export const SCRIPTSIG_SAME_BYTES = 1;
/** Whether a signature area has the new form's shape: SCRIPTSIG_NEW_BYTES long, the first byte SCRIPTSIG_NEW_TAG. The
 *  shape only; whether the key and signature are valid is the node's (and csd-slh's) check. A Uint8Array made in
 *  another realm is bytes too (isBytesOf); anything else is false. Never throws. */
export const isNewSigArea = (area: Uint8Array): boolean =>
  isBytesOf(area, SCRIPTSIG_NEW_BYTES) && area[0] === SCRIPTSIG_NEW_TAG;
/** A key record: a Propose in this domain whose uri is exactly KEY_RECORD_URI, whose expiry fits 32 bits and whose
 *  payload_hash is the key's commitment, taggedHash(KEY_COMMIT_TAG, 0x01 || pub32), in a transaction whose locktime
 *  is K (keyRecordCommitment). */
export const KEY_RECORD_DOMAIN = "csd.key";
export const KEY_RECORD_URI = "slh-dsa-sha2-128s";
export const KEY_RECORD_EXPIRY_MAX = 0xffff_ffff;
export const KEY_COMMIT_TAG = "CSD/key/v1";
/** From H a block header's version is exactly this. Before H it is not checked, and software ready for the height
 *  writes it already, so a version of 2 does not say that a block is under the new rules: its height does. */
export const HEADER_VERSION_PQ = 2;
/** From H the bound on a fresh header's time: the clock plus this, or exactly its parent's time plus
 *  MIN_BLOCK_SPACING_SECS, whichever is later. MAX_FUTURE_DRIFT_SECS stays the bound before H and on stored headers. */
export const MAX_FUTURE_DRIFT_SECS_PQ = 10 * 60;
/** From H a transaction's version is exactly this (node params: TX_VERSION); before H the node does not read it. */
export const TX_VERSION = 1;
/** From H every new output holds at least this (node params: MIN_OUTPUT_VALUE); smaller coins that exist stay spendable. */
export const MIN_OUTPUT_VALUE = 10_000;
/** From H every transaction pays at least the larger of MIN_FEE_TX and MIN_FEE_PER_BYTE for each byte of its whole
 *  consensus encoding, signature areas included, whatever it carries (node params: MIN_FEE_TX). MIN_FEE_PROPOSE and
 *  MIN_FEE_ATTEST are the floors before H. */
export const MIN_FEE_TX = 10_000;
/** From H the fee floor for each byte of a transaction's whole encoding (node params: MIN_FEE_PER_BYTE). */
export const MIN_FEE_PER_BYTE = 1;
/** From H the least fee the rules take for a transaction whose whole consensus encoding is `bytes` long. */
export const rulesFeeFloor = (bytes: number): number => Math.max(MIN_FEE_TX, bytes * MIN_FEE_PER_BYTE);
/** A node's default price from H, not a rule of the chain: a node passes on and mines a transaction from H only if its
 *  fee is at least the larger of these (node net/mempool.rs: DEFAULT_MIN_FEE_TX, DEFAULT_MIN_FEE_PER_BYTE). An operator
 *  sets its own, which the node raises to the rules' floor where it is lower (with_min_fee); a block carrying a
 *  cheaper transaction is valid. */
export const DEFAULT_MIN_FEE_TX = 100_000;
export const DEFAULT_MIN_FEE_PER_BYTE = 10;
/** From H the least fee a node at the default price takes for a transaction of `bytes` consensus bytes. */
export const nodeFeeFloor = (bytes: number): number => Math.max(DEFAULT_MIN_FEE_TX, bytes * DEFAULT_MIN_FEE_PER_BYTE);
/** From H a block reward is spendable this many blocks after its block, at height + COINBASE_MATURITY and above (node
 *  params: COINBASE_MATURITY); before H the node has no such wait. */
export const COINBASE_MATURITY = 100;
/** From H the coinbase's signature area: the block's height (8 bytes, little-endian), COINBASE_VERSION_PQ, the 32-byte
 *  signature root (sigTreeRoot), then the miner's own bytes, MAX_COINBASE_SCRIPTSIG_BYTES_PQ at most in all. */
export const COINBASE_VERSION_PQ = 1;
export const COINBASE_FIXED_BYTES_PQ = 8 + 1 + 32;
export const MAX_COINBASE_SCRIPTSIG_BYTES_PQ = 256;

/** A block height, or a transaction's position in its block: a non-negative safe integer. */
export const isHeight = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
/** H as a node build can have it: null while unnamed, else a height above 0 (K is above 0 and at most H, so a 0 is an
 *  unnamed H read as a number). */
export const isPqHeight = (h: unknown): h is number | null => h === null || (isHeight(h) && h > 0);
/** K as a node build can have it: null while unnamed, else a height from 1 to 2^32 - 1, since a key record's
 *  transaction carries K in its 32-bit locktime (a 0 is an unnamed K read as a number). */
export const isKeyRecordsFrom = (k: unknown): k is number | null => k === null || (isHeight(k) && k > 0 && k <= 0xffff_ffff);

/** block_reward(height): INITIAL_REWARD halved every HALVING_INTERVAL, 0 after MAX_HALVINGS. */
export function blockReward(height: number): number {
  const halvings = Math.floor(height / HALVING_INTERVAL);
  if (halvings >= MAX_HALVINGS) return 0;
  return Math.floor(INITIAL_REWARD / 2 ** halvings);
}

// ── exact-bigint emission (Plan 57 B4). The number `blockReward` above stays for compat; these
// exist because the indexer's analytics discipline is exact BigInt end to end and it (plus
// cairn's netstats) had re-typed this schedule locally. Semantics pinned by test against the
// live chain: emission counts blocks 0..height INCLUSIVE (genesis pays), verified equal to the
// indexer's DB-derived emitted supply (SUM(coinbase) - SUM(fees)) at a live height. ──

/** blockReward, exact base-unit bigint. Non-finite heights yield 0n (the number twin yields NaN;
 *  a bigint cannot, and 0n is the same "no reward" answer emittedSupplyBase gives). */
export function blockRewardBase(height: number): bigint {
  if (!Number.isFinite(height)) return 0n;
  const era = Math.floor(height / HALVING_INTERVAL);
  if (era >= MAX_HALVINGS) return 0n;
  return BigInt(INITIAL_REWARD) >> BigInt(era);
}

/** Total subsidy emitted for blocks 0..height inclusive (exact base units). */
export function emittedSupplyBase(height: number): bigint {
  if (!Number.isFinite(height) || height < 0) return 0n;
  const blocks = BigInt(Math.floor(height)) + 1n; // 0..height inclusive
  const interval = BigInt(HALVING_INTERVAL);
  let s = 0n;
  for (let era = 0n; era < BigInt(MAX_HALVINGS); era++) {
    const eraStart = era * interval;
    if (blocks <= eraStart) break;
    const inEra = blocks - eraStart < interval ? blocks - eraStart : interval;
    s += (BigInt(INITIAL_REWARD) >> era) * inEra;
  }
  return s;
}

/** The asymptotic max supply (all MAX_HALVINGS eras fully emitted), exact base units. */
export function maxSupplyBase(): bigint {
  let s = 0n;
  for (let era = 0n; era < BigInt(MAX_HALVINGS); era++) s += (BigInt(INITIAL_REWARD) >> era) * BigInt(HALVING_INTERVAL);
  return s;
}
