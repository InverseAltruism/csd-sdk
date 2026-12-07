// Writes test/acvp.json, the NIST ACVP known answers for SLH-DSA-SHA2-128s, from the internalProjection.json files of
// usnistgov/ACVP-Server's gen-val/json-files/SLH-DSA-{keyGen,sigGen,sigVer}-FIPS205 (each file's sha256 is recorded).
// Taken: every keyGen case; every sigGen case of the pure external interface, deterministic and with its given
// randomness, by the sha256 of its signature; every sigVer case of the pure external interface, whole; and the first
// two deterministic sigGen cases of the internal interface and of the pre-hash variant, whole, as signatures the
// node's mode must refuse. Run: node scripts/acvp-extract.mjs <keyGen.json> <sigGen.json> <sigVer.json>
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const PARAM = "SLH-DSA-SHA2-128s";
const [kgPath, sgPath, svPath] = process.argv.slice(2);
if (!svPath) { console.error("usage: node scripts/acvp-extract.mjs <keyGen.json> <sigGen.json> <sigVer.json>"); process.exit(2); }
const load = (p) => { const b = readFileSync(p); return { json: JSON.parse(b.toString("utf8")), sha256: createHash("sha256").update(b).digest("hex") }; };
const kg = load(kgPath), sg = load(sgPath), sv = load(svPath);
const groups = (d) => d.json.testGroups.filter((g) => g.parameterSet === PARAM);
const low = (h) => h.toLowerCase();
const sha = (h) => createHash("sha256").update(Buffer.from(h, "hex")).digest("hex");

const keyGen = groups(kg).flatMap((g) => g.tests.map((t) => ({ tcId: t.tcId, skSeed: low(t.skSeed), skPrf: low(t.skPrf), pkSeed: low(t.pkSeed), pk: low(t.pk), sk: low(t.sk) })));
const pure = (g) => g.signatureInterface === "external" && g.preHash === "pure";
const sigGen = groups(sg).filter(pure).flatMap((g) => g.tests.map((t) => ({
  tcId: t.tcId, deterministic: g.deterministic, sk: low(t.sk), message: low(t.message), context: low(t.context ?? ""),
  ...(g.deterministic ? {} : { rnd: low(t.additionalRandomness) }), sigSha256: sha(t.signature),
})));
const sigVer = groups(sv).filter(pure).flatMap((g) => g.tests.map((t) => ({
  tcId: t.tcId, testPassed: t.testPassed, pk: low(t.pk), message: low(t.message), context: low(t.context ?? ""), signature: low(t.signature), reason: t.reason,
})));
const otherModes = groups(sg).filter((g) => g.deterministic && !pure(g)).flatMap((g) => g.tests.slice(0, 2).map((t) => ({
  tcId: t.tcId, mode: g.signatureInterface === "internal" ? "internal" : "preHash", hashAlg: t.hashAlg, pk: low(t.pk), message: low(t.message),
  context: low(t.context ?? ""), signature: low(t.signature),
})));
const out = {
  source: {
    repository: "https://github.com/usnistgov/ACVP-Server", parameterSet: PARAM,
    files: {
      "gen-val/json-files/SLH-DSA-keyGen-FIPS205/internalProjection.json": kg.sha256,
      "gen-val/json-files/SLH-DSA-sigGen-FIPS205/internalProjection.json": sg.sha256,
      "gen-val/json-files/SLH-DSA-sigVer-FIPS205/internalProjection.json": sv.sha256,
    },
  },
  keyGen, sigGen, sigVer, otherModes,
};
writeFileSync(new URL("../test/acvp.json", import.meta.url), JSON.stringify(out, null, 1) + "\n");
console.log(`acvp.json: ${keyGen.length} keyGen, ${sigGen.length} sigGen, ${sigVer.length} sigVer, ${otherModes.length} other-mode cases`);
