#!/usr/bin/env python3
# Independent reference for the block rule of the node's post-quantum height that a reader checks, written from the
# node's rule (validate_coinbase_scriptsig_pq and crypto::sig_tree_root) and RFC 9162, standard library only: the
# signature tree over raw entries, a block's root over the whole-transaction hash of each transaction after the
# coinbase, and the coinbase rule read from the coinbase's bytes. Reads one JSON job on stdin, writes the answers on
# stdout. Used by pqblock-crosslang.mjs.
import sys, json, hashlib, struct

COINBASE_VERSION = 1
FIXED = 8 + 1 + 32
MAX_AREA = 256

def sha256(b): return hashlib.sha256(b).digest()
def sha256d(b): return sha256(sha256(b))

def mth(leaves):
    """RFC 9162 section 2.1.1 over leaf hashes: split at the largest power of two below the count."""
    n = len(leaves)
    if n == 0: return sha256(b"")
    if n == 1: return leaves[0]
    k = 1
    while k * 2 < n: k *= 2
    return sha256(b"\x01" + mth(leaves[:k]) + mth(leaves[k:]))

def tree_of_entries(entries): return mth([sha256(b"\x00" + e) for e in entries])

def block_root(tx_bytes): return tree_of_entries([sha256d(t) for t in tx_bytes[1:]])

def coinbase_parts(tx):
    """(version, inputs, first input's prev txid, vout, signature area) of a transaction in consensus bytes."""
    version, n_in = struct.unpack_from("<IQ", tx, 0)
    if n_in < 1: return version, n_in, None, None, None
    off = 12
    prev = tx[off:off + 32]; vout, ln = struct.unpack_from("<IQ", tx, off + 32)
    area = tx[off + 44:off + 44 + ln]
    if len(area) != ln: raise ValueError("truncated")
    return version, n_in, prev, vout, area

def coinbase_verdict(tx_bytes, height):
    version, n_in, prev, vout, area = coinbase_parts(tx_bytes[0])
    if n_in != 1 or prev != bytes(32) or vout != 0xFFFFFFFF: return "not-coinbase"
    if version != 1: return "coinbase-version"
    if not FIXED <= len(area) <= MAX_AREA: return "area-length"
    if area[:8] != struct.pack("<Q", height): return "height"
    if area[8] != COINBASE_VERSION: return "version-byte"
    if area[9:FIXED] != block_root(tx_bytes): return "root"
    return "ok"

def h(s): return bytes.fromhex(s[2:] if s.startswith("0x") else s)

if __name__ == "__main__":
    job = json.load(sys.stdin)
    out = {
        "trees": ["0x" + tree_of_entries([h(e) for e in es]).hex() for es in job["trees"]],
        "roots": ["0x" + block_root([h(t) for t in b]).hex() for b in job["blocks"]],
        "verdicts": [coinbase_verdict([h(t) for t in c["txs"]], c["height"]) for c in job["coinbases"]],
    }
    json.dump(out, sys.stdout)
