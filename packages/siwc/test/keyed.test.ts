// verifySiwcWithKeyRecord: a sign-in checked against the account's key record. The SLH-DSA check is the caller's
// (csd-slh verifySignInDigest; its own test runs real signatures through this function); here a recording stand-in
// shows what is asked of it and when. The curve form is verifySiwc's, refused from H for an address with a record.
import { verifySiwc, verifySiwcWithKeyRecord, signSiwc, buildSiwcMessage, siwcDigest, rfc3339, CSD_CHAIN_MAINNET, type SiwcFields, type SlhSignInVerifier, type VerifyKeyedExpected } from "../src/index.js";
import { keygen, keyCommitment, newAddress } from "@inversealtruism/csd-crypto";
import { bytesToHex } from "@noble/hashes/utils";

declare const process: { exit(code: number): void };
let pass = 0, fail = 0;
const check = (n: string, c: boolean) => { c ? (pass++, console.log("  ✅ " + n)) : (fail++, console.log("  ❌ " + n)); };

const T0 = Date.parse("2026-12-07T12:00:00Z");
const fieldsFor = (account: string): SiwcFields => ({
  domain: "cairn.example", account, uri: "https://cairn.example/auth", version: "1", chainId: CSD_CHAIN_MAINNET,
  nonce: "n0nce12345678", issuedAt: rfc3339(T0), expirationTime: rfc3339(T0 + 600_000),
});
const H = 200_000;
const pub32 = "0x" + "20".repeat(32), otherPub32 = "0x" + "21".repeat(32);
const sig = "0x" + "ab".repeat(7_856), otherSig = "0x" + "cd".repeat(7_856);
// The stand-in accepts exactly (digest, sig, pub32) of the honest sign-in and records every call.
const stand = (digest: string) => {
  const calls: string[] = [];
  const v: SlhSignInVerifier = (d, s, p) => { calls.push(`0x${bytesToHex(d)}`); return `0x${bytesToHex(d)}` === digest && `0x${bytesToHex(s)}` === sig && `0x${bytesToHex(p)}` === pub32; };
  return { v, calls };
};

const curve = keygen();                              // an old address, bound to pub32 by a key record
const bound = curve.addr.toLowerCase(), commitment = keyCommitment(pub32);
const fresh = newAddress(pub32);                      // a new address with no record: its own key is pub32
const exp = (account: string, c: string | null, nextHeight: number, verifySlh: SlhSignInVerifier, pqHeight: number | null = H): VerifyKeyedExpected => ({
  domain: "cairn.example", nonce: "n0nce12345678", chainId: CSD_CHAIN_MAINNET, now: T0 + 60_000,
  key: { address: account, commitment: c }, chain: { nextHeight, pqHeight }, verifySlh,
});
const reason = (r: { ok: boolean; reason?: string }) => (r.ok ? "ok" : r.reason);

console.log("the new form, a bound address:");
{
  const message = buildSiwcMessage(fieldsFor(bound)), d = siwcDigest(message), s = stand(d);
  const r = verifySiwcWithKeyRecord({ message, pub32, sig }, exp(bound, commitment, H - 10, s.v));
  check("the record's key over the digest: ok, the account in lower case, keyForm new", r.ok && r.account === bound && r.keyForm === "new");
  check("the verifier was asked once, with the message's digest", s.calls.length === 1 && s.calls[0] === d);
  check("ok from H as well", verifySiwcWithKeyRecord({ message, pub32, sig }, exp(bound, commitment, H + 10, s.v)).ok);
  const unasked = stand(d);
  check("another key than the record's: key-mismatch, and the verifier is not asked",
    reason(verifySiwcWithKeyRecord({ message, pub32: otherPub32, sig }, exp(bound, commitment, H - 10, unasked.v))) === "key-mismatch" && unasked.calls.length === 0);
  check("the record's key but a signature the verifier refuses: bad-signature", reason(verifySiwcWithKeyRecord({ message, pub32, sig: otherSig }, exp(bound, commitment, H - 10, s.v))) === "bad-signature");
  const truthy: SlhSignInVerifier[] = [(() => Promise.resolve(true)) as unknown as SlhSignInVerifier, (() => 1) as unknown as SlhSignInVerifier, (() => "true") as unknown as SlhSignInVerifier];
  check("a verifier that answers a promise of true, 1 or \"true\" is no verdict: bad-signature",
    truthy.every((v) => reason(verifySiwcWithKeyRecord({ message, pub32, sig }, exp(bound, commitment, H - 10, v))) === "bad-signature"));
  check("a commitment given in upper case is the same record", verifySiwcWithKeyRecord({ message, pub32, sig }, exp(bound, commitment.toUpperCase().replace("0X", "0x"), H - 10, s.v)).ok);
  check("a key or signature not 0x and lower-case hex of its length: bad-key, bad-signature",
    reason(verifySiwcWithKeyRecord({ message, pub32: pub32.toUpperCase(), sig }, exp(bound, commitment, H, s.v))) === "bad-key" &&
    reason(verifySiwcWithKeyRecord({ message, pub32, sig: sig.slice(0, -2) }, exp(bound, commitment, H, s.v))) === "bad-signature" &&
    reason(verifySiwcWithKeyRecord({ message, pub32 }, exp(bound, commitment, H, s.v))) === "bad-signature");
}

console.log("the new form, a new address with no record:");
{
  const message = buildSiwcMessage(fieldsFor(fresh)), d = siwcDigest(message), s = stand(d);
  const r = verifySiwcWithKeyRecord({ message, pub32, sig }, exp(fresh, null, H - 10, s.v));
  check("the address's own key: ok, keyForm new", r.ok && r.account === fresh && r.keyForm === "new");
  check("a key the address is not made from: account-mismatch", reason(verifySiwcWithKeyRecord({ message, pub32: otherPub32, sig }, exp(fresh, null, H - 10, s.v))) === "account-mismatch");
  const oldMsg = buildSiwcMessage(fieldsFor(bound));
  check("an old address with no record cannot sign in with any new key: account-mismatch",
    reason(verifySiwcWithKeyRecord({ message: oldMsg, pub32, sig }, exp(bound, null, H - 10, stand(siwcDigest(oldMsg)).v))) === "account-mismatch");
}

console.log("the old form:");
{
  const signed = signSiwc(fieldsFor(curve.addr), curve.priv);
  const input = { message: signed.message, sig64: signed.sig64, pub33: signed.pub33 };
  const never = stand("none");
  const at = (c: string | null, next: number, pq: number | null = H) => verifySiwcWithKeyRecord(input, exp(curve.addr, c, next, never.v, pq));
  const below = at(commitment, H - 1);
  check("a bound address below H: the curve key still signs in (the chain still takes it), keyForm old", below.ok && below.keyForm === "old" && below.account === bound);
  check("a bound address from H: old-key-after-fork", reason(at(commitment, H)) === "old-key-after-fork" && reason(at(commitment, H + 1000)) === "old-key-after-fork");
  check("paired: an unbound address from H still signs in with its curve key", at(null, H + 1000).ok);
  check("paired: with H unnamed a bound address signs in with its curve key", at(commitment, 10_000_000, null).ok);
  check("the verifier of the new form is never asked for an old-form sign-in", never.calls.length === 0);
  check("it agrees with verifySiwc where no record is in play", JSON.stringify(verifySiwc(input, exp(curve.addr, null, 0, never.v))) === JSON.stringify((({ keyForm: _k, ...rest }) => rest)(at(null, 0) as { keyForm: string })));
  const other = keygen();
  const forged = signSiwc(fieldsFor(curve.addr), other.priv);
  check("another curve key for the account: account-mismatch, as verifySiwc", reason(verifySiwcWithKeyRecord({ message: forged.message, sig64: forged.sig64, pub33: forged.pub33 }, exp(curve.addr, null, 0, never.v))) === "account-mismatch");
  check("both forms given: the new form alone decides", reason(verifySiwcWithKeyRecord({ ...input, pub32, sig: otherSig }, exp(curve.addr, commitment, H - 1, never.v))) === "bad-signature");
  check("neither form: missing-signature", reason(verifySiwcWithKeyRecord({ message: signed.message }, exp(curve.addr, commitment, H - 1, never.v))) === "missing-signature");
}

console.log("the caller's configuration, and the message checks first:");
{
  const message = buildSiwcMessage(fieldsFor(bound)), s = stand(siwcDigest(message));
  const base = exp(bound, commitment, H, s.v);
  const r = (over: Partial<VerifyKeyedExpected>, msg = message) => reason(verifySiwcWithKeyRecord({ message: msg, pub32, sig }, { ...base, ...over }));
  check("a record for another address: key-for-another-account", r({ key: { address: fresh, commitment } }) === "key-for-another-account");
  check("the record's address in upper case is the same address", r({ key: { address: bound.toUpperCase().replace("0X", "0x"), commitment } }) === "ok");
  check("a record whose commitment is missing or not 32 bytes of hex: bad-key-record",
    r({ key: { address: bound } as never }) === "bad-key-record" && r({ key: { address: bound, commitment: "0x1234" } }) === "bad-key-record" && r({ key: undefined as never }) === "bad-key-record");
  check("a next height or H that is not one, or H at 0: bad-chain",
    r({ chain: { nextHeight: -1, pqHeight: H } }) === "bad-chain" && r({ chain: { nextHeight: H, pqHeight: 0 } }) === "bad-chain" && r({ chain: undefined as never }) === "bad-chain");
  check("no verifier: bad-verifier", r({ verifySlh: undefined as never }) === "bad-verifier");
  check("the message checks come first: another domain is domain-mismatch, an expired one expired",
    r({ domain: "evil.example" }) === "domain-mismatch" && r({ now: T0 + 3_600_000 }) === "expired" && s.calls.length === 1);
}

console.log(`\n${fail === 0 ? "ALL PASS" : "FAILURES"}: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
