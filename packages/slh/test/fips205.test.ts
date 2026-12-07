// csd-slh against known answers made by the node's own library, fips205 0.5.0 (csd-vectors FIPS205_KAT, written by
// conformance/gen-fips205-vectors.mjs): for each of the 30 derived seeds, the public key and the deterministic csd/tx/v1
// signature, compared by sha256 and first 16 bytes. Values computed with that crate, not upstream's fixture files.
import { sha256 } from "@noble/hashes/sha2.js";
import { SLH_TX_CONTEXT, bytesToHex, hb, hx, utf8ToBytes } from "@inversealtruism/csd-codec";
import { FIPS205_KAT, KEY_DERIVATION_PHRASES } from "@inversealtruism/csd-vectors";
import { signTxDigestDeterministic, slhKeygen } from "../src/sign.js";

let pass = 0, fail = 0;
const ok = (n: string, c: boolean) => { c ? pass++ : fail++; console.log(`  ${c ? "✅" : "❌"} ${n}`); };

ok("the rows are fips205 0.5.0's, crate checksum as the node's Cargo.lock, over the csd pq test digest under csd/tx/v1",
  FIPS205_KAT.crate === "fips205 0.5.0" && FIPS205_KAT.crateChecksum === "4a5a5dcc490a93ad15deabf0534af8b2b6e9d20e01e8066f6fcba4da7e316100" &&
  FIPS205_KAT.digest === hx(sha256(utf8ToBytes("csd pq test digest"))) && FIPS205_KAT.context === SLH_TX_CONTEXT &&
  FIPS205_KAT.rows.length === 30 && FIPS205_KAT.rows.length === KEY_DERIVATION_PHRASES.reduce((n, p) => n + p.cases.length, 0));
const digest = hb(FIPS205_KAT.digest);
for (const r of FIPS205_KAT.rows) {
  const { publicKey, secretKey } = slhKeygen(hb(KEY_DERIVATION_PHRASES[r.phrase]!.cases[r.index]!.seed48));
  const sig = signTxDigestDeterministic(digest, secretKey);
  ok(`phrase ${r.phrase} case ${r.index}: fips205's public key and deterministic signature`,
    hx(publicKey) === r.pub32 && "0x" + bytesToHex(sha256(sig)) === r.sigSha256 && hx(sig.slice(0, 16)) === r.sigFirst16);
}

console.log(`\n${fail === 0 ? "ALL PASS" : "FAILURES"}: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
