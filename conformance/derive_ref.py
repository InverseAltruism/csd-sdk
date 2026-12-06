#!/usr/bin/env python3
# Independent reference for the derivation of SLH-DSA-SHA2-128s keys from a BIP-39 seed (csd-slh deriveSecret,
# signingSeed), written from the derivation's specification of 2026-12-06, frozen on 2026-12-07; standard library only.
# Also an SLH-DSA-SHA2-128s public key generation from 48 bytes (FIPS 205 algorithm 18, n=16, d=7, h'=9, w=16, len=35),
# written out from the standard and independent of every library, which reproduces the published public keys of the
# key-record vectors, ERC-8499 and Doorway. Reads one JSON job on stdin, writes the answers on stdout. Used by
# derive-crosslang.mjs.
import sys, json, hashlib, hmac

SALT1 = "csd.secret/v1".encode("ascii")                   # 13 bytes, no terminator, no length prefix
SALT2 = "csd.sign".encode("ascii")                        # upstream Doorway's stage 2 salt, 8 bytes
INFO2 = "csd.sign/v1 slh-dsa-sha2-128s".encode("ascii")   # upstream Doorway's stage 2 info, 29 bytes
KIND_NEW_ADDRESS = 1   # makes the new-form address of an index of this seed: generation 0 only
KIND_ADDRESS = 2       # every key an existing address gets, and every later change of key of any address

def _hkdf(h, salt, ikm, info, L):
    prk = hmac.new(salt, ikm, h).digest(); out = b""; t = b""; i = 1
    while len(out) < L:
        t = hmac.new(prk, t + info + bytes([i]), h).digest(); out += t; i += 1
    return out[:L]

def _u32(name, x):
    if type(x) is not int or not 0 <= x <= 0xFFFFFFFF:
        raise ValueError(f"{name} must be an int in [0, 2^32 - 1]")

def stage1(seed64, kind, index_or_zero, generation, addr20=None):
    """secret32 for (seed, kind, index, generation, address). L is 32 and no other length is derived under SALT1."""
    if type(seed64) is not bytes or len(seed64) != 64: raise ValueError("seed64 must be 64 bytes")
    if type(kind) is not int or kind not in (KIND_NEW_ADDRESS, KIND_ADDRESS): raise ValueError("unknown kind")
    _u32("index", index_or_zero); _u32("generation", generation)
    if kind == KIND_NEW_ADDRESS:
        if addr20 is not None: raise ValueError("kind 1 takes no address")
        if generation != 0: raise ValueError("kind 1 takes generation 0 only")
        tail = b""
    else:
        if index_or_zero != 0: raise ValueError("kind 2 takes index 0")
        if type(addr20) is not bytes or len(addr20) != 20: raise ValueError("kind 2 takes a 20-byte address")
        tail = addr20
    info = bytes([kind]) + index_or_zero.to_bytes(4, "big") + generation.to_bytes(4, "big") + tail
    return _hkdf(hashlib.sha512, SALT1, seed64, info, 32)

def stage2(secret32):
    """upstream Doorway's frozen signingSeed: 48 bytes SK.seed || SK.prf || PK.seed."""
    if type(secret32) is not bytes or len(secret32) != 32: raise ValueError("secret32 must be 32 bytes")
    return _hkdf(hashlib.sha256, SALT2, secret32, INFO2, 48)

def slh128s_pub(seed48):
    sk_seed, pk_seed = seed48[0:16], seed48[32:48]
    base = hashlib.sha256(pk_seed + bytes(48))
    def th(ac, m):
        h = base.copy(); h.update(ac + m); return h.digest()[:16]
    def adrs_c(layer, tree, typ, w1, w2, w3):
        return bytes([layer]) + tree.to_bytes(8, "big") + bytes([typ]) + w1.to_bytes(4, "big") + w2.to_bytes(4, "big") + w3.to_bytes(4, "big")
    L, T = 6, 0
    def wots_pk(kp):
        tmp = b""
        for i in range(35):
            x = th(adrs_c(L, T, 5, kp, i, 0), sk_seed)
            for j in range(15):
                x = th(adrs_c(L, T, 0, kp, i, j), x)
            tmp += x
        return th(adrs_c(L, T, 1, kp, 0, 0), tmp)
    nodes = [wots_pk(i) for i in range(512)]
    for z in range(1, 10):
        nodes = [th(adrs_c(L, T, 2, 0, z, i), nodes[2 * i] + nodes[2 * i + 1]) for i in range(len(nodes) // 2)]
    return pk_seed + nodes[0]

def _hex(s): return None if s is None else bytes.fromhex(s[2:] if s.startswith("0x") else s)

def run(job):
    out = {"secrets": [], "seeds": [], "pubs": []}
    for c in job["slots"]:
        try:
            sec = stage1(_hex(c["seed64"]), c["kind"], c["index"], c["generation"], _hex(c.get("address")))
            out["secrets"].append("0x" + sec.hex())
        except ValueError:
            out["secrets"].append("refused")
    for s in job["secrets"]:
        try: out["seeds"].append("0x" + stage2(_hex(s)).hex())
        except ValueError: out["seeds"].append("refused")
    for s in job["keygen"]:
        out["pubs"].append("0x" + slh128s_pub(_hex(s)).hex())
    return out

if __name__ == "__main__":
    json.dump(run(json.load(sys.stdin)), sys.stdout)
