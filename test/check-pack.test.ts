import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const script = join(process.cwd(), "scripts", "check-pack.mjs");
const GOOD = ["package.json", "README.md", "LICENSE", "CHANGELOG.md", "dist/cli.js", "dist/archive/run.js", "schema/vefkit.config.schema.json"];

/** Runs the script on a saved `npm pack --json` report with these files. */
function check(files: string[]) {
  const report = join(mkdtempSync(join(tmpdir(), "vefkit-pack-")), "report.json");
  writeFileSync(report, JSON.stringify([{ name: "@vefkhq/vefkit", version: "0.0.0", files: files.map((path) => ({ path })) }]));
  const run = spawnSync(process.execPath, [script, report], { encoding: "utf8" });
  return { code: run.status, out: run.stdout, err: run.stderr };
}

test("check-pack: the built package passes and its files are listed", () => {
  const { code, out, err } = check(GOOD);
  assert.equal(code, 0, err);
  assert.match(out, /^@vefkhq\/vefkit@0\.0\.0: 7 files\n/);
  for (const file of GOOD) assert.ok(out.includes(`  ${file}\n`), file);
});

test("check-pack: sources, tests, scripts and config files fail the check", () => {
  for (const extra of ["src/cli.ts", "test/cli.test.ts", "scripts/check-pack.mjs", "tsconfig.json", ".github/workflows/ci.yml", ".env", "launch/plan.md"]) {
    const { code, err } = check([...GOOD, extra]);
    assert.equal(code, 1, extra);
    assert.ok(err.includes(`check-pack: ${extra} must not be published`), err);
  }
  for (const extra of ["dist/test/cli.test.js", "dist/.env", "dist/cli.test.js"]) {
    const { code, err } = check([...GOOD, extra]);
    assert.equal(code, 1, extra);
    assert.ok(err.includes(`${extra} looks like a test or a config file`), err);
  }
});

test("check-pack: a package without the built CLI fails", () => {
  const { code, err } = check(GOOD.filter((file) => file !== "dist/cli.js"));
  assert.equal(code, 1);
  assert.match(err, /dist\/cli\.js is missing from the package/);
});
