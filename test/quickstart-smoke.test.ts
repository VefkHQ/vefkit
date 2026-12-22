import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

// The whole script (pack, install, archive) runs as a CI step. These tests cover
// its README checks, which need no install.
const skip = process.platform === "win32" ? "POSIX shell script" : false;
const script = path.join(process.cwd(), "scripts", "quickstart-smoke.sh");
const readme = readFileSync("README.md", "utf8");

function check(text: string) {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "vefkit-quickstart-")), "README.md");
  writeFileSync(file, text);
  const run = spawnSync("sh", [script, "--readme-only"], { encoding: "utf8", env: { ...process.env, QUICKSTART_README: file } });
  return { code: run.status, out: run.stdout, err: run.stderr };
}

test("quickstart-smoke: the README install line names the package and every command exists", { skip }, () => {
  const { code, out, err } = check(readme);
  assert.equal(code, 0, err);
  assert.match(out, /install line names @vefkhq\/vefkit; commands: archive init/);
});

test("quickstart-smoke: a wrong package name or an unknown command fails", { skip }, () => {
  const wrongName = check(readme.replaceAll("npm install -g @vefkhq/vefkit", "npm install -g vefkit"));
  assert.equal(wrongName.code, 1);
  assert.match(wrongName.err, /the install line is "npm install -g vefkit" but package\.json names the package "@vefkhq\/vefkit"/);

  const longerName = check(readme.replaceAll("npm install -g @vefkhq/vefkit", "npm install -g @vefkhq/vefkit-cli"));
  assert.equal(longerName.code, 1);

  const renamed = check(readme.replace(/^vefkit archive --dry-run +# see/m, "vefkit backup --dry-run # see"));
  assert.equal(renamed.code, 1);
  assert.match(renamed.err, /"vefkit backup", which is not a command/);

  const noBlock = check("# vefkit\n\nNo quickstart here.\n");
  assert.equal(noBlock.code, 1);
  assert.match(noBlock.err, /no code block under/);
});

test("quickstart-smoke: CI runs the whole script once, after the build", () => {
  const ci = readFileSync(".github/workflows/ci.yml", "utf8");
  assert.match(ci, /if: matrix\.os == 'ubuntu-latest' && matrix\.node == 22\n\s+run: sh scripts\/quickstart-smoke\.sh\n/);
});
