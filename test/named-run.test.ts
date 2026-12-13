// scripts/named-run.mjs, the parts that decide its verdict, offline: the naming of H and K in params.ts, the one red it
// accepts, and the jobs it reads from this repo. The run itself is CI's `named` job.
// Run: pnpm exec tsx test/named-run.test.ts   (offline)
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EXPECTED_RED, TEST_H, TEST_K, exitCode, jobsOf, judge, nameHeights } from "../scripts/named-run.mjs";

let pass = 0, fail = 0;
const ok = (n: string, c: boolean, detail = "") => { c ? pass++ : fail++; console.log(`  ${c ? "✅" : "❌"} ${n}${c || !detail ? "" : `\n      ${detail}`}`); };
const threw = (f: () => unknown, re: RegExp) => { try { f(); return false; } catch (e) { return re.test(String(e)); } };

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const params = readFileSync(join(root, "packages/codec/src/params.ts"), "utf8");

console.log("nameHeights:");
{
  const named = nameHeights(params, TEST_H, TEST_K);
  const changed = named.split("\n").filter((l, i) => l !== params.split("\n")[i]);
  ok("this repo's params.ts: PQ_HEIGHT and KEY_RECORDS_FROM named, no other line changed",
    named.includes(`export const PQ_HEIGHT: number | null = ${TEST_H};`) && named.includes(`export const KEY_RECORDS_FROM: number | null = ${TEST_K};`) &&
    named.split("\n").length === params.split("\n").length && changed.every((l) => /^export const (PQ_HEIGHT|KEY_RECORDS_FROM): /.test(l)));
  ok("a build that already names them is named again at the test heights", nameHeights(nameHeights(params, 7, 5), TEST_H, TEST_K) === named);
  ok("a declaration in another form stops the run", threw(() => nameHeights(params.replace("export const PQ_HEIGHT: number | null", "export const PQ_HEIGHT: number|null"), 2, 1), /declares PQ_HEIGHT 0 times/));
  ok("a second declaration stops the run", threw(() => nameHeights(`${params}\nexport const KEY_RECORDS_FROM: number | null = null;\n`, 2, 1), /declares KEY_RECORDS_FROM 2 times/));
}

console.log("\njudge:");
{
  const pin = `  ✅ a check\n  ❌ ${EXPECTED_RED.test}\n\nFAILURES: 40 passed, 1 failed\n`;
  ok("exit 0 is ok", judge("node conformance/crosscheck.mjs", 0, "") === "ok");
  ok("the run passes only with no red job and the codec's pin red exactly once",
    exitCode(0, 1) === 0 && exitCode(0, 0) === 1 && exitCode(0, 2) === 1 && exitCode(1, 1) === 1);
  ok("the expected file whose one failure is the pin is expected", judge(EXPECTED_RED.job, 1, pin) === "expected");
  ok("a second failure in that file is red", judge(EXPECTED_RED.job, 1, pin.replace("  ✅ a check", "  ❌ a check").replace("1 failed", "2 failed")) === "red");
  ok("another failure in its place is red", judge(EXPECTED_RED.job, 1, pin.replace(EXPECTED_RED.test, "KEY_RECORDS_FROM is a height")) === "red");
  ok("a throw before its summary is red", judge(EXPECTED_RED.job, 1, `  ❌ ${EXPECTED_RED.test}\nTypeError: x is undefined\n`) === "red");
  ok("the same output from another file is red", judge("packages/tx: tsx test/tx.test.ts", 1, pin) === "red");
  ok("a signal or exit 2 is red", judge(EXPECTED_RED.job, null, pin) === "red" && judge(EXPECTED_RED.job, 2, pin) === "red");
}

console.log("\njobsOf:");
{
  const jobs = jobsOf(root), labels = jobs.map((j) => j.label);
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { scripts: Record<string, string> };
  const crosslang = pkg.scripts["test:crosslang"]!.split("&&").length;
  ok("the expected red's file is one of the jobs", labels.includes(EXPECTED_RED.job));
  const codecTest = readFileSync(join(root, "packages/codec/test/codec.test.ts"), "utf8");
  ok("the expected red is a test of that file by its exact name", codecTest.split(JSON.stringify(EXPECTED_RED.test)).length === 2);
  ok(`every step of test:crosslang is a job (${crosslang})`, jobs.filter((j) => j.cwd === "" && j.cmd.startsWith("node conformance/")).length === crosslang);
  ok("CI's root test files are jobs, the exit check among them, and not the named run itself",
    labels.includes("pnpm exec tsx test/security.test.ts") && labels.includes("pnpm exec tsx packages/replica/scripts/exit-check.ts") &&
    !labels.some((l) => l.includes("named-run.mjs")));
  ok("each part of a package's test script is its own job", labels.includes("packages/tx: tsx test/rules.test.ts") && labels.includes("packages/cairnx: node test/run.mjs"));
}

console.log(`\n${fail === 0 ? "ALL PASS" : "FAILURES"}: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
