#!/usr/bin/env python3
# Independent reference for the key record of the node's post-quantum rule, written from the specification (the frozen
# key-record vectors of 2026-12-04, sections 1 to 5, and the node's apply_key_record rule with the locktime of
# 2026-12-09), standard library only: the commitment, the new address, a transaction read from its bytes (its txid, its
# record and its locktime), and the reader's fold.
# RIPEMD-160 is implemented here so the result does not depend on whether the local OpenSSL offers it.
# Reads one JSON job on stdin, writes the answers on stdout. Used by keyrecord-crosslang.mjs.
import sys, json, hashlib, struct, re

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

# ---- inputs: hex as the node writes it, addresses, heights ----

_HEX = re.compile(r"0x(?:[0-9a-f]{2})*")
_ADDRESS = re.compile(r"0x[0-9a-f]{40}")
SAFE_MAX = 2**53 - 1

def unhex(s, size=None):
    """Bytes from 0x and lower-case hex digits, nothing else (no whitespace, no upper case, no bare digits)."""
    if not isinstance(s, str) or _HEX.fullmatch(s) is None:
        raise ValueError("not 0x-prefixed lower-case hex")
    b = bytes.fromhex(s[2:])
    if size is not None and len(b) != size:
        raise ValueError(f"expected {size} bytes")
    return b

def address(a):
    if not isinstance(a, str) or _ADDRESS.fullmatch(a) is None:
        raise ValueError("not an address as the node writes it")
    return a

def whole_number(v):
    """A height or a position: an integer the JSON side can carry exactly."""
    if type(v) is not int or not 0 <= v <= SAFE_MAX:
        raise ValueError("not an integer from 0 to 2^53 - 1")
    return v

def key_commitment(pub_hex): return "0x" + tagged_hash(COMMIT_TAG, NEW_TAG + unhex(pub_hex, 32)).hex()
def new_address(pub_hex): return "0x" + ripemd160(sha256(NEW_TAG + unhex(pub_hex, 32))).hex()

# ---- a transaction from its bytes (bincode, fixed-width little-endian, as the frozen file's section 1 describes) ----

class _Bytes:
    def __init__(self, b): self.b, self.at = b, 0
    def take(self, n):
        if self.at + n > len(self.b): raise ValueError("the bytes end early")
        v = self.b[self.at:self.at + n]; self.at += n; return v
    def u32(self): return struct.unpack("<I", self.take(4))[0]
    def u64(self): return struct.unpack("<Q", self.take(8))[0]
    def blob(self): return self.take(self.u64())

def read_payload(r):
    """The record a transaction carries, as (kind, fields)."""
    kind = r.u32()
    if kind == 0: return ("none", None)
    if kind == 1:
        topic = r.blob(); topic.decode("utf-8")              # strict: the node refuses a string that is not UTF-8
        payload_hash = r.take(32)
        text = r.blob(); text.decode("utf-8")
        return ("propose", (topic, payload_hash, text, r.u64()))
    if kind == 2:
        r.take(32); r.u32(); r.u32()
        return ("attest", None)
    raise ValueError("unknown payload variant")

def key_record_of(payload):
    """The commitment a payload names when it is a key record's payload and nothing else: the topic and the text byte
    for byte, an expiry that a 32-bit number holds. Whether its transaction is a key record also takes the locktime."""
    kind, fields = payload
    if kind != "propose": return None
    topic, payload_hash, text, expiry = fields
    if topic == KEY_TOPIC and text == KEY_TEXT and expiry <= EXPIRY_MAX:
        return "0x" + payload_hash.hex()
    return None

def record_commitment(app_hex):
    r = _Bytes(unhex(app_hex))
    payload = read_payload(r)
    if r.at != len(r.b): raise ValueError("bytes after the payload")
    return key_record_of(payload)

def parse_tx(tx_hex):
    """A transaction from its bytes: its txid (sha256d of its encoding with every non-coinbase signature area emptied),
    its inputs as (prev_txid, vout), its outputs' values, its payload (read_payload), its locktime and its outputs'
    addresses."""
    r = _Bytes(unhex(tx_hex))
    stripped = [r.take(4)]                                  # version
    n_in = r.u64(); stripped.append(struct.pack("<Q", n_in))
    inputs = []
    for _ in range(n_in):
        prev, vout = r.take(32), r.take(4)
        area = r.blob()
        coinbase = prev == bytes(32) and vout == b"\xff\xff\xff\xff"
        kept = area if coinbase else b""
        stripped += [prev, vout, struct.pack("<Q", len(kept)), kept]
        inputs.append(("0x" + prev.hex(), struct.unpack("<I", vout)[0]))
    n_out = r.u64(); stripped.append(struct.pack("<Q", n_out))
    values, owners = [], []
    for _ in range(n_out):
        out = r.take(8 + 20)
        stripped.append(out); values.append(struct.unpack("<Q", out[:8])[0]); owners.append("0x" + out[8:].hex())
    lock = r.take(4); stripped.append(lock)                 # locktime
    start = r.at
    payload = read_payload(r)
    stripped.append(r.b[start:r.at])
    if r.at != len(r.b): raise ValueError("bytes after the transaction")
    return "0x" + sha256(sha256(b"".join(stripped))).hex(), inputs, values, payload, struct.unpack("<I", lock)[0], owners

def read_tx(tx_hex):
    """A transaction's txid, its record and its locktime."""
    tid, _, _, payload, locktime, _ = parse_tx(tx_hex)
    return tid, key_record_of(payload), locktime

def first_coin_owner(tx_hex, sources):
    """The owner of the coin a transaction's first input spends, read from its source among `sources`."""
    prev, vout = parse_tx(tx_hex)[1][0]
    for s in sources:
        tid, _, _, _, _, owners = parse_tx(s)
        if tid == prev:
            if vout >= len(owners): raise ValueError("the first input spends an output its source does not hold")
            return owners[vout]
    raise ValueError("no source for the first input")

# ---- the rule (the node's keys.rs, in this file's words) ----
#
# K is the height from which key records count; H is the height from which the new signature rule holds. Unnamed, K
# means records never count and H means the new rule never comes. A named K is never 0: the node's rules report an
# unnamed K as null, and a build that names H names K above 0 and not above H. A record that counts goes to its author, the owner of the coin its first input spends. While the new
# rule has not come, the old curve key signed the record, and that key stops being the address's key once it has a
# record: so a record only binds an address that has none. Once the new rule holds, only the bound key can sign, so
# the record replaces. The next transaction, in the same block or later, already sees it.
#
# A record in the key topic is a key record only when its transaction's locktime holds K, exactly: any other number
# there, at any height, and it binds nobody. So K, once named, fits the 32 bits of a locktime.
#
# A record counts at its transaction's first appearance in the chain and at no later one, whatever the height of
# either: the node remembers every record it has met, below K too, and a transaction it has met before binds nobody.
# So the reader keeps the ids of the records it has met with its bindings, and a reader that cannot show it has met
# every record since the first block (no such list, an id that is not one, a binding whose record is not on the list)
# is not given an answer.

def rules_of(rules):
    k, h = rules["keyRecordsFrom"], rules["pqHeight"]
    for v in (k, h):
        if v is not None: whole_number(v)
    if k == 0: raise ValueError("a named K is above 0")
    if k is not None and k > 2**32 - 1: raise ValueError("a named K fits a locktime's 32 bits")
    if h is not None:
        if k is None: raise ValueError("a build that names H names K above 0")
        if k > h: raise ValueError("K comes after H")
    return k, h

def counts(height, k): return k is not None and height >= k
def new_rule_holds(height, h): return h is not None and height >= h

def txid_of(t):
    unhex(t, 32)
    return t

def fold(rules, start, entries):
    k, h = rules_of(rules)
    if not isinstance(start.get("seen"), list): raise ValueError("the start does not say which records it has met")
    met = {txid_of(t) for t in start["seen"]}
    bound = {}
    for b in start["keys"]:
        if b["txid"] not in met: raise ValueError("a binding whose record the start has not met")
        bound[address(b["address"])] = {"commitment": b["commitment"], "txid": b["txid"], "height": b["height"], "pos": b["pos"]}
    at = None if start["last"] is None else (whole_number(start["last"]["height"]), whole_number(start["last"]["pos"]))
    for e in entries:
        here = (whole_number(e["height"]), whole_number(e["pos"]))
        if at is not None and here <= at: raise ValueError("an entry does not come after the one before it")
        at = here
        # The author is the owner of the coin the first input spends: from the sources where an entry gives them.
        who = address(first_coin_owner(e["txBytes"], e["sources"]) if "sources" in e else e["author"])
        tid, commitment, locktime = read_tx(e["txBytes"])
        if commitment is None: continue
        first = tid not in met
        met.add(tid)
        if not first or not counts(here[0], k): continue
        if locktime != k: continue
        if who in bound and not new_rule_holds(here[0], h): continue
        bound[who] = {"commitment": commitment, "txid": tid, "height": here[0], "pos": here[1]}
    return {"keys": [{"address": a, **bound[a]} for a in sorted(bound)], "seen": sorted(met),
            "last": None if at is None else {"height": at[0], "pos": at[1]}}

def verdict(f):
    try: f(); return "accepted"
    except ValueError: return "refused"

def main():
    job = json.load(sys.stdin)
    def tx_answer(t):
        try:
            tid, c, lt = read_tx(t); return {"txid": tid, "commitment": c, "locktime": lt}
        except ValueError: return "refused"
    out = {
        "keys": [{"commitment": key_commitment(p), "newAddress": new_address(p)} for p in job["pubs"]],
        "badPubs": [[verdict(lambda: key_commitment(p)), verdict(lambda: new_address(p))] for p in job["badPubs"]],
        "records": [record_commitment(r) for r in job["records"]],
        "txs": [tx_answer(t) for t in job["txs"]],
        "folds": [fold(c["rules"], c["start"], c["entries"]) for c in job["folds"]],
        "refused": [verdict(lambda c=c: fold(c["rules"], c["start"], c["entries"])) for c in job["refusedFolds"]],
    }
    json.dump(out, sys.stdout)

if __name__ == "__main__":
    main()
