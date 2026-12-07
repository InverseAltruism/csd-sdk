// Writes packages/vectors/src/fips205.ts: the public key and the deterministic csd/tx/v1 signature of each of the 30
// seeds of csd-vectors' KEY_DERIVATION_PHRASES, made by fips205 0.5.0, the crate the node pins, through
// conformance/fips205-kat (a Rust program; needs cargo, run offline from its committed Cargo.lock). Values we computed,
// not upstream's files. Maintainer tool, never in CI. Run after pnpm -r build:
//   node conformance/gen-fips205-vectors.mjs           writes the file
//   node conformance/gen-fips205-vectors.mjs --check   exits 1 unless the file is what it would write
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SLH_TX_CONTEXT } from "../packages/codec/dist/index.js";
import { KEY_DERIVATION_PHRASES } from "../packages/vectors/dist/index.js";

// The node's Cargo.lock checksum of fips205 0.5.0 (compute-substrate at adb01e2); the kit's lock must name the same.
const FIPS205_CHECKSUM = "4a5a5dcc490a93ad15deabf0534af8b2b6e9d20e01e8066f6fcba4da7e316100";
const kat = new URL("./fips205-kat/", import.meta.url).pathname;
const out = new URL("../packages/vectors/src/fips205.ts", import.meta.url).pathname;

const lock = readFileSync(join(kat, "Cargo.lock"), "utf8");
const entry = lock.match(/name = "fips205"\nversion = "([^"]+)"\nsource = "[^"]+"\nchecksum = "([0-9a-f]{64})"/);
if (!entry || entry[1] !== "0.5.0" || entry[2] !== FIPS205_CHECKSUM) {
  console.error(`fips205-kat/Cargo.lock does not pin fips205 0.5.0 with checksum ${FIPS205_CHECKSUM}`);
  process.exit(1);
}
const digest = createHash("sha256").update("csd pq test digest").digest("hex");
const seeds = KEY_DERIVATION_PHRASES.flatMap((p, pi) => p.cases.map((c, ci) => ({ pi, ci, seed48: c.seed48.slice(2) })));
const run = spawnSync("cargo", ["run", "--offline", "--release", "--quiet", "--manifest-path", join(kat, "Cargo.toml")], {
  input: seeds.map((s) => `${s.seed48} ${digest} ${SLH_TX_CONTEXT}`).join("\n") + "\n",
  encoding: "utf8", env: { ...process.env, CARGO_TARGET_DIR: join(tmpdir(), "csd-fips205-kat-target") },
});
if (run.status !== 0) { console.error("fips205-kat failed:", run.stderr); process.exit(1); }
const rows = run.stdout.trim().split("\n").map((l) => l.split(" "));
if (rows.length !== seeds.length || rows.some((r) => r.length !== 3)) { console.error("fips205-kat: unexpected output"); process.exit(1); }

const text = `// Known answers made by fips205 0.5.0, the crate the Compute Substrate node pins (crate checksum
// ${FIPS205_CHECKSUM}, the node's Cargo.lock), written by conformance/gen-fips205-vectors.mjs: for each
// seed of KEY_DERIVATION_PHRASES, the public key from its 48 bytes and the deterministic FIPS 205 signature of \`digest\`
// under \`context\`, given by its sha256 and first 16 bytes. Values computed here with the node's library, not upstream's
// fixture files.

export const FIPS205_KAT = {
  crate: "fips205 0.5.0",
  crateChecksum: "${FIPS205_CHECKSUM}",
  /** sha256 of the ASCII "csd pq test digest", the digest of csd-slh's own known answers. */
  digest: "0x${digest}",
  context: "${SLH_TX_CONTEXT}",
  /** One row per case of KEY_DERIVATION_PHRASES[phrase].cases[index]. */
  rows: [
${seeds.map((s, i) => `    { phrase: ${s.pi}, index: ${s.ci}, pub32: "0x${rows[i][0]}", sigSha256: "0x${rows[i][1]}", sigFirst16: "0x${rows[i][2]}" },`).join("\n")}
  ],
} as const;
`;
if (process.argv.includes("--check")) {
  const ok = readFileSync(out, "utf8") === text;
  console.log(ok ? `fips205.ts is the generator's output (${rows.length} rows)` : "fips205.ts differs from the generator's output");
  process.exit(ok ? 0 : 1);
}
writeFileSync(out, text);
console.log(`wrote ${out}: ${rows.length} rows`);
