// The parts of scripts/seal-differential.mjs that run offline. Step 0: a copy of the script on a throwaway tree with a
// stand-in dist stops with the reason when the dist's CAIRNX_CORE_VERSION is not the manifest's version, and goes on
// to step 1 when it is (where it stops for want of check-lockstep.mjs, before any network read). The whole-result
// compares: they go through the typed text of conformance/sweep-streams.mjs, which keeps NaN, both infinities and null
// apart where JSON.stringify writes all four as null, and leave a log field out of both sides or of neither.
// Run: pnpm exec tsx test/seal-differential.test.ts   (offline)
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { parseNumbers, resultText, stringifyNumbers } from "../conformance/sweep-streams.mjs";

let pass = 0, fail = 0;
const ok = (n: string, c: boolean, detail = "") => { c ? pass++ : fail++; console.log(`  ${c ? "✅" : "❌"} ${n}${c ? "" : `: ${detail}`}`); };
const REPO = fileURLToPath(new URL("..", import.meta.url));

// The seal and the scripts it imports at load, on a tree whose cairnx dist says `distVersion` and manifest `manifest`.
const runSeal = (distVersion: string, manifest: string) => {
  const t = mkdtempSync(join(tmpdir(), "seal-version-"));
  try {
    mkdirSync(join(t, "scripts"));
    mkdirSync(join(t, "packages", "cairnx", "dist"), { recursive: true });
    for (const f of ["seal-differential.mjs", "published-dist.mjs", "workspace.mjs", "git-head.mjs"]) cpSync(join(REPO, "scripts", f), join(t, "scripts", f));
    writeFileSync(join(t, "packages", "cairnx", "package.json"), JSON.stringify({ name: "@inversealtruism/cairnx-core", version: manifest, type: "module" }));
    writeFileSync(join(t, "packages", "cairnx", "dist", "index.js"), `export const CAIRNX_CORE_VERSION = ${JSON.stringify(distVersion)};\n`);
    return spawnSync(process.execPath, [join(t, "scripts", "seal-differential.mjs")], { cwd: t, encoding: "utf8", timeout: 60_000 });
  } finally {
    rmSync(t, { recursive: true, force: true });
  }
};

// ── step 0: the build under test carries the manifest's version ──
{
  const r = runSeal("0.2.8", "0.2.9");
  ok("a dist of another version stops the seal with a non-zero exit", r.status === 1, `status ${r.status}`);
  ok("the reason names both versions", /SEAL FAIL: the build in packages\/cairnx\/dist is cairnx-core 0\.2\.8, the manifest says 0\.2\.9/.test(r.stderr), r.stderr);
  ok("it stops before step 1", !r.stdout.includes("settled-tree check"), r.stdout);
}
{
  const r = runSeal("0.2.9", "0.2.9");
  ok("a dist of the manifest's version passes step 0", r.stdout.includes("cairnx-core 0.2.9") && !r.stderr.includes("the manifest says"), r.stderr);
  ok("and the seal goes on to step 1", r.stdout.includes("== SEAL: settled-tree check"), r.stdout);
}

// ── the whole-result compares: the typed text ──
{
  const values = [Number.NaN, Infinity, -Infinity, null];
  const typed = values.map((v) => stringifyNumbers({ height: v }));
  ok("JSON.stringify writes NaN, Infinity, -Infinity and null alike (what the compares no longer use)", new Set(values.map((v) => JSON.stringify({ height: v }))).size === 1);
  ok("the typed text keeps all four apart", new Set(typed).size === 4, typed.join(" "));
  const back = typed.map((x) => (parseNumbers(x) as { height: unknown }).height);
  ok("and reads each back", back.every((v, i) => Object.is(v, values[i])), String(back));
  const seal = readFileSync(join(REPO, "scripts", "seal-differential.mjs"), "utf8");
  ok("the seal's whole-result compares (case, code baseline, dense walk) go through it",
    !/JSON\.stringify\((os|bs|CODE\.resolve)\b/.test(seal) && (seal.match(/SW\.resultText\(/g) ?? []).length >= 6);
}

// ── the whole-result compares leave a log field out of both sides or of neither ──
// A baseline from cairnx-core 0.2.6 on writes `code`; with it kept on the baseline's side only, every input with a log
// entry differs and the seal cannot pass against such a baseline.
{
  const entry = { id: "0x01", kind: "propose", ok: true, note: "deploy", moves: [{ from: "a", to: "b", amount: "1" }] };
  const tree = { tokens: { AAA: {} }, events: [{ ...entry, code: "DEPLOY_APPLIED" }], height: Infinity };
  const otherCode = { ...tree, events: [{ ...entry, code: "MINT_APPLIED" }] };
  const noMoves = { ...tree, events: [{ id: "0x01", kind: "propose", ok: true, note: "deploy", code: "DEPLOY_APPLIED" }] };
  const otherNote = { ...tree, events: [{ ...entry, note: "mint", code: "DEPLOY_APPLIED" }] };
  ok("left out of both, a code that differs does not count", resultText(tree, ["code"]) === resultText(otherCode, ["code"]));
  ok("kept, it does", resultText(tree, []) !== resultText(otherCode, []));
  ok("moves left out of both match a baseline that writes none", resultText(noMoves, ["code", "moves"]) === resultText(tree, ["code", "moves"]));
  ok("a field not left out still differs", resultText(tree, ["code", "moves"]) !== resultText(otherNote, ["code", "moves"]));
  ok("the typed text is kept", resultText(tree, ["code"]).includes(`{"$num":"Infinity"}`));
  const seal = readFileSync(join(REPO, "scripts", "seal-differential.mjs"), "utf8");
  const calls = [...seal.matchAll(/SW\.resultText\((.*?), ([A-Z_]+)\)/g)].map((m) => [m[1]!, m[2]!]);
  const sides = (list: string) => calls.filter(([, l]) => l === list).map(([x]) => x);
  ok("the seal compares the baseline and the tree with one list, OLD_LEAVES", sides("OLD_LEAVES").join() === "os,ns", JSON.stringify(calls));
  ok("and the code baseline and the tree with one list, CODE_LEAVES", sides("CODE_LEAVES").join(";") === "CODE.resolve(events, tip);ns;bs;ns", JSON.stringify(calls));
  ok("every resultText call passes one of the two lists", (seal.match(/SW\.resultText\(/g) ?? []).length === calls.length, JSON.stringify(calls));
  ok("OLD_LEAVES leaves `code` out always", /const OLD_LEAVES = OLD_MOVES \? \["code"\] : \["code", "moves"\]/.test(seal));
}

console.log(`\nseal-differential (offline): ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
