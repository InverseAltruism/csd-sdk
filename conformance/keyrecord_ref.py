#!/usr/bin/env python3
# Independent reference for the key record of the node's post-quantum rule, written from the specification (the frozen
# key-record vectors of 2026-12-04, sections 1 to 5, and the node's apply_key_record rule), standard library only:
# the commitment, the new address, the exact parse of a record from its payload bytes, and the reader's fold.
# RIPEMD-160 is implemented here so the result does not depend on whether the local OpenSSL offers it.
# Reads one JSON job on stdin, writes the answers on stdout. Used by keyrecord-crosslang.mjs.
import sys, json, hashlib, struct

KEY_TOPIC = b"csd.key"
KEY_TEXT = b"slh-dsa-sha2-128s"
COMMIT_TAG = b"CSD/key/v1"
NEW_TAG = b"\x01"
EXPIRY_MAX = 2**32 - 1

def sha256(b): return hashlib.sha256(b).digest()

def tagged_hash(tag, msg):
    t = sha256(tag)
    return sha256(t + t + msg)

# RIPEMD-160 (Dobbertin, Bosselaers, Preneel 1996), from the published description.
_RL = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    [7, 4, 13, 1, 10, 6, 15, 3, 12, 0, 9, 5, 2, 14, 11, 8],
    [3, 10, 14, 4, 9, 15, 8, 1, 2, 7, 0, 6, 13, 11, 5, 12],
    [1, 9, 11, 10, 0, 8, 12, 4, 13, 3, 7, 15, 14, 5, 6, 2],
    [4, 0, 5, 9, 7, 12, 2, 10, 14, 1, 3, 8, 11, 6, 15, 13],
]
_RR = [
    [5, 14, 7, 0, 9, 2, 11, 4, 13, 6, 15, 8, 1, 10, 3, 12],
    [6, 11, 3, 7, 0, 13, 5, 10, 14, 15, 8, 12, 4, 9, 1, 2],
    [15, 5, 1, 3, 7, 14, 6, 9, 11, 8, 12, 2, 10, 0, 4, 13],
    [8, 6, 4, 1, 3, 11, 15, 0, 5, 12, 2, 13, 9, 7, 10, 14],
    [12, 15, 10, 4, 1, 5, 8, 7, 6, 2, 13, 14, 0, 3, 9, 11],
]
_SL = [
    [11, 14, 15, 12, 5, 8, 7, 9, 11, 13, 14, 15, 6, 7, 9, 8],
    [7, 6, 8, 13, 11, 9, 7, 15, 7, 12, 15, 9, 11, 7, 13, 12],
    [11, 13, 6, 7, 14, 9, 13, 15, 14, 8, 13, 6, 5, 12, 7, 5],
    [11, 12, 14, 15, 14, 15, 9, 8, 9, 14, 5, 6, 8, 6, 5, 12],
    [9, 15, 5, 11, 6, 8, 13, 12, 5, 12, 13, 14, 11, 8, 5, 6],
]
_SR = [
    [8, 9, 9, 11, 13, 15, 15, 5, 7, 7, 8, 11, 14, 14, 12, 6],
    [9, 13, 15, 7, 12, 8, 9, 11, 7, 7, 12, 7, 6, 15, 13, 11],
    [9, 7, 15, 11, 8, 6, 6, 14, 12, 13, 5, 14, 13, 13, 7, 5],
    [15, 5, 8, 11, 14, 14, 6, 14, 6, 9, 12, 9, 12, 5, 15, 8],
    [8, 5, 12, 9, 12, 5, 14, 6, 8, 13, 6, 5, 15, 13, 11, 11],
]
_KL = [0x00000000, 0x5A827999, 0x6ED9EBA1, 0x8F1BBCDC, 0xA953FD4E]
_KR = [0x50A28BE6, 0x5C4DD124, 0x6D703EF3, 0x7A6D76E9, 0x00000000]
_M = 0xFFFFFFFF

def _f(j, x, y, z):
    if j == 0: return x ^ y ^ z
    if j == 1: return (x & y) | (~x & z)
    if j == 2: return (x | ~y) ^ z
    if j == 3: return (x & z) | (y & ~z)
    return x ^ (y | ~z)

def _rol(x, n): return ((x << n) | (x >> (32 - n))) & _M

def ripemd160(msg):
    h = [0x67452301, 0xEFCDAB89, 0x98BADCFE, 0x10325476, 0xC3D2E1F0]
    m = msg + b"\x80" + b"\x00" * ((55 - len(msg)) % 64) + struct.pack("<Q", 8 * len(msg))
    for o in range(0, len(m), 64):
        x = struct.unpack("<16I", m[o:o + 64])
        al, bl, cl, dl, el = h
        ar, br, cr, dr, er = h
        for j in range(5):
            for i in range(16):
                t = (_rol((al + (_f(j, bl, cl, dl) & _M) + x[_RL[j][i]] + _KL[j]) & _M, _SL[j][i]) + el) & _M
                al, el, dl, cl, bl = el, dl, _rol(cl, 10), bl, t
                t = (_rol((ar + (_f(4 - j, br, cr, dr) & _M) + x[_RR[j][i]] + _KR[j]) & _M, _SR[j][i]) + er) & _M
                ar, er, dr, cr, br = er, dr, _rol(cr, 10), br, t
        t = (h[1] + cl + dr) & _M
        h[1] = (h[2] + dl + er) & _M
        h[2] = (h[3] + el + ar) & _M
        h[3] = (h[4] + al + br) & _M
        h[4] = (h[0] + bl + cr) & _M
        h[0] = t
    return struct.pack("<5I", *h)

def _pub32(hexs):
    b = bytes.fromhex(hexs[2:] if hexs.startswith("0x") else hexs)
    if len(b) != 32: raise ValueError("a public key is 32 bytes")
    return b

def key_commitment(pub_hex): return "0x" + tagged_hash(COMMIT_TAG, NEW_TAG + _pub32(pub_hex)).hex()
def new_address(pub_hex): return "0x" + ripemd160(sha256(NEW_TAG + _pub32(pub_hex))).hex()

def record_commitment(app_hex):
    # The app payload: u32 LE variant; for a Propose (1), u64 LE length + topic, 32-byte payload_hash, u64 LE length +
    # text, u64 LE expiry. A key record is exactly the topic, exactly the text and an expiry that fits 32 bits.
    b = bytes.fromhex(app_hex[2:])
    if len(b) < 4 or struct.unpack("<I", b[:4])[0] != 1: return None
    o = 4
    def take(n):
        nonlocal o
        if o + n > len(b): raise ValueError("truncated payload")
        v = b[o:o + n]; o += n; return v
    topic = take(struct.unpack("<Q", take(8))[0])
    commitment = take(32)
    text = take(struct.unpack("<Q", take(8))[0])
    expiry = struct.unpack("<Q", take(8))[0]
    if o != len(b): raise ValueError("trailing payload bytes")
    if topic != KEY_TOPIC or text != KEY_TEXT or expiry > EXPIRY_MAX: return None
    return "0x" + commitment.hex()

def _is_height(v): return type(v) is int and v >= 0 and v <= 2**53 - 1

def check_rules(k, h):
    if not (k is None or _is_height(k)) or not (h is None or _is_height(h)): raise ValueError("K and H are heights or null")
    if h is not None and (k is None or k == 0): raise ValueError("a named H needs K above 0")
    if h is not None and k > h: raise ValueError("K above H")

def fold(rules, entries):
    k, h = rules["keyRecordsFrom"], rules["pqHeight"]
    check_rules(k, h)
    keys = {}
    for e in entries:
        c = record_commitment(e["appBytes"])
        if c is None or k is None or h is None or e["height"] < k: continue
        if e["height"] < h and e["author"] in keys: continue
        keys[e["author"]] = {"commitment": c, "txid": e["txid"], "height": e["height"]}
    return [{"address": a, **keys[a]} for a in sorted(keys)]

def main():
    job = json.load(sys.stdin)
    out = {
        "keys": [{"commitment": key_commitment(p), "newAddress": new_address(p)} for p in job["pubs"]],
        "badPubs": [],
        "records": [record_commitment(r) for r in job["records"]],
        "folds": [fold(c["rules"], c["entries"]) for c in job["folds"]],
        "refused": [],
    }
    for p in job["badPubs"]:
        try: key_commitment(p); out["badPubs"].append("accepted")
        except ValueError: out["badPubs"].append("refused")
    for r in job["refusedRules"]:
        try: fold(r, []); out["refused"].append("accepted")
        except ValueError: out["refused"].append("refused")
    json.dump(out, sys.stdout)

if __name__ == "__main__":
    main()
