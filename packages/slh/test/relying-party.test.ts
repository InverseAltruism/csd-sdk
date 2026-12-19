// csd-siwc's relying-party example (packages/siwc/examples/relying-party.mjs) over a real HTTP indexer on 127.0.0.1,
// with real keys: csd-crypto's curve key for the old form, csd-slh's SLH-DSA keys and sign-in signatures for the new.
// It lives here because csd-slh is the package that can import both csd-slh and csd-siwc. H is csd-codec PQ_HEIGHT,
// as the example takes it when the caller names none.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { PQ_HEIGHT, hb, hx } from "@inversealtruism/csd-codec";
import { keygen, keyCommitment, newAddress } from "@inversealtruism/csd-crypto";
import { buildSiwcMessage, CSD_CHAIN_MAINNET, rfc3339, signSiwc, siwcDigest, type SiwcFields } from "@inversealtruism/csd-siwc";
import { verifySignIn } from "../../siwc/examples/relying-party.mjs";
import { signSignInDigest, slhKeygen, verifySignInDigest } from "../src/index.js";

let pass = 0, fail = 0;
const ok = (n: string, c: boolean) => { c ? pass++ : fail++; console.log(`  ${c ? "✅" : "❌"} ${n}`); };

if (PQ_HEIGHT === null) throw new Error("this suite needs csd-codec to name H");
const H = PQ_HEIGHT;

// The indexer: GET /key/<address> in csd-indexer's shape, from this table; `down` answers 503 as an index not ready.
const records = new Map<string, string | null>();
const indexer = { tip: H - 10, down: false, seen: [] as string[] };
const server = createServer((req, res) => {
  indexer.seen.push(req.url ?? "");
  const m = /^\/key\/(0x[0-9a-f]{40})$/.exec(req.url ?? "");
  if (indexer.down || !m) { res.writeHead(indexer.down ? 503 : 404, { "content-type": "application/json" }); res.end(JSON.stringify({ error: "index not ready" })); return; }
  const commitment = records.get(m[1]!) ?? null;
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ ok: true, address: m[1], tip: `0x${"00".repeat(32)}`, tip_height: indexer.tip, pq_height: H,
    key: commitment === null ? null : { commitment, txid: `0x${"11".repeat(32)}`, height: H - 1000 }, records: [] }));
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const indexerUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

const domain = "app.example", nonce = "n0nce12345678";
const fieldsFor = (account: string): SiwcFields => ({ domain, account, uri: `https://${domain}/login`, version: "1",
  chainId: CSD_CHAIN_MAINNET, nonce, issuedAt: rfc3339(Date.now()), expirationTime: rfc3339(Date.now() + 600_000) });
const signNew = (account: string, key: { publicKey: Uint8Array; secretKey: Uint8Array }) => {
  const message = buildSiwcMessage(fieldsFor(account));
  return { message, pub32: hx(key.publicKey), sig: hx(signSignInDigest(hb(siwcDigest(message)), key.secretKey)) };
};
const check = (signed: Parameters<typeof verifySignIn>[0]) => verifySignIn(signed, { domain, nonce, indexerUrl, verifySlh: verifySignInDigest });
const said = (r: Awaited<ReturnType<typeof verifySignIn>>) => (r.ok ? `ok ${r.keyForm}` : r.reason);

const curve = keygen();                                        // an old address
const unbound = keygen();                                      // an old address that stays without a record
const slh = slhKeygen(new Uint8Array(48).fill(7));             // its new key, bound by a record
const other = slhKeygen(new Uint8Array(48).fill(9));           // a key the record does not name
const bound = curve.addr.toLowerCase();
records.set(bound, keyCommitment(hx(slh.publicKey)));
const fresh = newAddress(hx(other.publicKey));                 // a new address with no record: made from its key

for (const [side, tip] of [["below H", H - 10], ["from H", H - 1]] as const) {
  indexer.tip = tip;
  console.log(`${side} (next block ${tip + 1}, H ${H}):`);
  const oldUnbound = await check(signSiwc(fieldsFor(unbound.addr.toLowerCase()), unbound.priv));
  ok("HAPPY PATH: the old form, an address without a record: ok, old key", said(oldUnbound) === "ok old" && oldUnbound.ok && oldUnbound.account === unbound.addr.toLowerCase());
  const newFresh = await check(signNew(fresh, other));
  ok("the new form, a new address without a record (the address made from the key): ok, new key", said(newFresh) === "ok new" && newFresh.ok && newFresh.account === fresh);
  const newBound = await check(signNew(bound, slh));
  ok("the new form with the record's key: ok, new key", said(newBound) === "ok new");
  const wrong = await check(signNew(bound, other));
  ok("the new form with a key the record does not name: refused, key-mismatch", said(wrong) === "key-mismatch");
  const oldBound = await check(signSiwc(fieldsFor(bound), curve.priv));
  if (side === "below H") ok("HAPPY PATH: the old form of an address with a record, below H: ok, old key", said(oldBound) === "ok old");
  else ok("the old form of an address with a record, from H: refused, old-key-after-fork", said(oldBound) === "old-key-after-fork");
}

console.log("an account written in upper-case hex, and an indexer that answers the commitment in upper case:");
{
  indexer.tip = H - 1; indexer.seen.length = 0;
  const upper = `0x${bound.slice(2).toUpperCase()}`;
  const r = await check(signNew(upper, slh));
  ok("the indexer is asked for /key/<address> in lower case, and the sign-in is the account's", said(r) === "ok new" && r.ok && r.account === bound && JSON.stringify(indexer.seen) === JSON.stringify([`/key/${bound}`]));
  records.set(bound, keyCommitment(hx(slh.publicKey)).toUpperCase().replace(/^0X/, "0x"));
  ok("a commitment in upper case reads: the record's key signs in, the old key from H is refused",
    said(await check(signNew(bound, slh))) === "ok new" && said(await check(signSiwc(fieldsFor(bound), curve.priv))) === "old-key-after-fork");
  records.set(bound, keyCommitment(hx(slh.publicKey)));
}

console.log("the key record does not read (the indexer answers 503), from H:");
indexer.tip = H; indexer.down = true;
const downNew = await check(signNew(bound, slh));
ok("the new form: refused with retry, never taken unverified", !downNew.ok && downNew.reason === "key-state-unavailable" && downNew.retry === true);
const downOld = await check(signSiwc(fieldsFor(unbound.addr.toLowerCase()), unbound.priv));
ok("HAPPY PATH: the old form is checked as before H (verifySiwc): ok, old key", said(downOld) === "ok old");
const downForged = await check({ ...signSiwc(fieldsFor(unbound.addr.toLowerCase()), unbound.priv), sig64: signSiwc(fieldsFor(unbound.addr.toLowerCase()), curve.priv).sig64 });
ok("the old form with another key's signature is still refused", !downForged.ok);
// The agreed fail-soft policy, pinned as a choice: the example's comment and the README say so.
ok("the old key of an address with a record, while the record does not read: taken as before H", said(await check(signSiwc(fieldsFor(bound), curve.priv))) === "ok old");
indexer.down = false;

server.close();
console.log(`\n${fail === 0 ? "ALL PASS" : "FAILURES"}: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
