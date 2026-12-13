#!/usr/bin/env node
// The suite with H and K named: a copy of this tree in which csd-codec's params.ts names PQ_HEIGHT and KEY_RECORDS_FROM
// at test heights, installed offline from the pnpm store, built, and then every part of each package's test script,
// every `pnpm exec tsx` file of CI's test job and every step of test:crosslang, one at a time. Each red is listed with
// the end of its output; the run exits 1 on any red but EXPECTED_RED, the codec's pin of the H and K the node's release
// names, which the test heights differ from. Needs git, pnpm, python3 and the store of a frozen install of this tree.
// Run: node scripts/named-run.mjs [--h <H>] [--k <K>] [--dir <parent of the copy>] [--keep]
import { spawnSync } from "node:child_process";
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

/** The test heights: K below H, both below the synthetic heights the fixtures use (from about 316,000), so that every
 *  test that inherits either constant instead of stating its own meets a named one. */
export const TEST_H = 161_000;
export const TEST_K = 160_000;

/** The one red the run expects: codec.test.ts pins both constants at the heights the node's release names. */
export const EXPECTED_RED = {
  job: "packages/codec: tsx test/codec.test.ts",
  test: "PQ_HEIGHT and KEY_RECORDS_FROM are the H and K the node's release names",
};

const PARAMS = "packages/codec/src/params.ts";

/**
 * params.ts with PQ_HEIGHT and KEY_RECORDS_FROM set to `h` and `k`. Throws unless each declaration occurs exactly once,
 * so a change to their form stops the run instead of running the suite unnamed.
 * @param {string} src
 * @param {number} h
 * @param {number} k
 * @returns {string}
 */
export function nameHeights(src, h, k) {
  let out = src;
  for (const [name, v] of /** @type {const} */ ([["PQ_HEIGHT", h], ["KEY_RECORDS_FROM", k]])) {
    const re = new RegExp(`^export const ${name}: number \\| null = [^;\\n]+;$`, "gm");
    const n = out.match(re)?.length ?? 0;
    if (n !== 1) throw new Error(`named-run: ${PARAMS} declares ${name} ${n} times in the form "export const ${name}: number | null = ...;", not once`);
    out = out.replace(re, `export const ${name}: number | null = ${v};`);
  }
  return out;
}

/**
 * Every job of the run, in order: [label, directory relative to the root, command].
 * @param {string} root
 * @returns {Array<{ label: string, cwd: string, cmd: string }>}
 */
export function jobsOf(root) {
  /** @type {Array<{ label: string, cwd: string, cmd: string }>} */
  const jobs = [];
  const parts = (/** @type {string} */ s) => s.split("&&").map((p) => p.trim()).filter(Boolean);
  const pkgsDir = join(root, "packages");
  for (const d of readdirSync(pkgsDir).sort()) {
    const pj = JSON.parse(readFileSync(join(pkgsDir, d, "package.json"), "utf8"));
    for (const cmd of parts(pj.scripts?.test ?? "")) jobs.push({ label: `packages/${d}: ${cmd}`, cwd: `packages/${d}`, cmd });
  }
  const ci = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8");
  const start = ci.indexOf("\n  test:\n");
  if (start < 0) throw new Error("named-run: ci.yml has no job named test");
  const next = ci.slice(start + 1).search(/\n {2}[\w-]+:\n/);
  const testJob = ci.slice(start, next < 0 ? undefined : start + 1 + next);
  for (const m of testJob.matchAll(/^\s+- run: (pnpm exec tsx \S+)/gm)) jobs.push({ label: m[1] ?? "", cwd: "", cmd: m[1] ?? "" });
  const root_ = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  for (const cmd of parts(root_.scripts["test:crosslang"])) jobs.push({ label: cmd, cwd: "", cmd });
  return jobs;
}

/**
 * A job's verdict: "ok" on exit 0; "expected" for EXPECTED_RED's file when its one failure is that test and the file
 * ran to its summary; else "red".
 * @param {string} label
 * @param {number | null} status
 * @param {string} out
 * @returns {"ok" | "expected" | "red"}
 */
export function judge(label, status, out) {
  if (status === 0) return "ok";
  if (label !== EXPECTED_RED.job || status !== 1) return "red";
  const failed = out.split("\n").filter((l) => l.includes("❌"));
  const one = failed.length === 1 && failed[0]?.trim() === `❌ ${EXPECTED_RED.test}`;
  return one && /^FAILURES: \d+ passed, 1 failed$/m.test(out) ? "expected" : "red";
}

/**
 * The run's exit code: 0 only with no red job and the codec's pin red exactly once, the one proof that the copy ran
 * with the test heights in place of the release's.
 * @param {number} red
 * @param {number} expected
 */
export const exitCode = (red, expected) => (red === 0 && expected === 1 ? 0 : 1);

/** @param {string} cmd @param {string[]} args @param {string} cwd @param {NodeJS.ProcessEnv} [env] */
const run = (cmd, args, cwd, env = process.env) => {
  const r = spawnSync(cmd, args, { cwd, env, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  const stdout = r.stdout ?? "", stderr = `${r.stderr ?? ""}${r.error ? String(r.error) : ""}`;
  return { status: r.status, out: `${stdout}${stderr}`, stdout, stderr };
};

/** The last `n` lines of `text` that are not blank, indented. @param {string} text @param {number} n */
const tail = (text, n) => text.split("\n").filter((l) => l.trim()).slice(-n).map((l) => `    ${l}`).join("\n");

/** @param {string} what @param {{ status: number | null, out: string }} r */
const must = (what, r) => {
  if (r.status !== 0) throw new Error(`named-run: ${what} failed (exit ${r.status}):\n${r.out.slice(-4000)}`);
};

/** @param {string[]} argv */
function argsOf(argv) {
  const a = { h: TEST_H, k: TEST_K, dir: tmpdir(), keep: false };
  for (let i = 0; i < argv.length; i++) {
    const f = argv[i];
    if (f === "--keep") { a.keep = true; continue; }
    const v = argv[++i];
    if (v === undefined) throw new Error(`named-run: ${f} needs a value`);
    if (f === "--h") a.h = Number(v);
    else if (f === "--k") a.k = Number(v);
    else if (f === "--dir") a.dir = v;
    else throw new Error(`named-run: unknown argument ${f}`);
  }
  if (!Number.isSafeInteger(a.k) || !Number.isSafeInteger(a.h) || a.k < 1 || a.k > a.h || a.k > 0xffff_ffff)
    throw new Error(`named-run: K ${a.k} and H ${a.h} must be heights with 1 <= K <= H and K below 2^32`);
  return a;
}

/** Copies the files git tracks or would track (working-tree content, untracked files not ignored) from `src` to `dst`. */
function copyTree(/** @type {string} */ src, /** @type {string} */ dst) {
  const r = run("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], src);
  must("git ls-files", r);
  let n = 0;
  for (const f of r.out.split("\0").filter(Boolean)) {
    const from = join(src, f), to = join(dst, f);
    let st;
    try { st = lstatSync(from); } catch { continue; } // deleted in the working tree: not part of it
    mkdirSync(dirname(to), { recursive: true });
    if (st.isSymbolicLink()) symlinkSync(readlinkSync(from), to);
    else copyFileSync(from, to);
    n++;
  }
  return n;
}

async function main() {
  const a = argsOf(process.argv.slice(2));
  const top = run("git", ["rev-parse", "--show-toplevel"], process.cwd());
  must("git rev-parse", top);
  const src = top.out.trim();
  const copy = mkdtempSync(join(a.dir, "csd-named-run-"));
  let red = 0, expected = 0;
  try {
    const files = copyTree(src, copy);
    writeFileSync(join(copy, PARAMS), nameHeights(readFileSync(join(copy, PARAMS), "utf8"), a.h, a.k));
    const g = ["-c", "user.name=named-run", "-c", "user.email=named-run@example.invalid", "-c", "commit.gpgsign=false"];
    must("git init", run("git", ["init", "-q"], copy));
    must("git add", run("git", [...g, "add", "-A"], copy));
    must("git commit", run("git", [...g, "commit", "-qm", "named run"], copy));
    console.log(`named run: ${files} files of ${src} in ${copy}, H ${a.h}, K ${a.k}`);
    must("pnpm install", run("pnpm", ["install", "--frozen-lockfile", "--offline"], copy));
    must("the build", run("pnpm", ["-r", "--filter", "./packages/*", "build"], copy));
    const jobs = jobsOf(copy);
    for (const j of jobs) {
      const cwd = join(copy, j.cwd);
      const env = { ...process.env, PATH: `${join(cwd, "node_modules/.bin")}:${join(copy, "node_modules/.bin")}:${process.env.PATH ?? ""}` };
      const t0 = Date.now();
      const r = run("bash", ["-c", j.cmd], cwd, env);
      const v = judge(j.label, r.status, r.out);
      const secs = ((Date.now() - t0) / 1000).toFixed(1);
      console.log(`${v === "ok" ? "ok      " : v === "expected" ? "expected" : "RED     "} ${j.label} (${secs} s)`);
      if (v === "expected") expected++;
      if (v === "red") {
        red++;
        console.log(`  stdout:\n${tail(r.stdout, 15)}\n  stderr:\n${tail(r.stderr, 15)}`);
      }
    }
    console.log(`named run (H ${a.h}, K ${a.k}): ${jobs.length} jobs, ${red} red, ${expected} expected`);
    if (expected !== 1) console.log(`named run: ${EXPECTED_RED.test} was expected red once, saw ${expected}: the test heights did not reach the build, or they are the release's own`);
  } finally {
    if (a.keep) console.log(`named run: the copy is kept in ${copy}`);
    else rmSync(copy, { recursive: true, force: true });
  }
  return exitCode(red, expected);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main().then((code) => process.exit(code), (e) => { console.error(e instanceof Error ? e.message : e); process.exit(2); });
}
