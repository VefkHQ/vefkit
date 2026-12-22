import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

// The pre-commit framework reads this manifest from the repository root.
const manifest = readFileSync(".pre-commit-hooks.yaml", "utf8");

test("the pre-commit manifest declares one vefkit-scan hook that gets the staged file names", () => {
  const hooks = manifest.split(/^- /m).filter(Boolean);
  assert.equal(hooks.length, 1, "exactly one hook");
  const hook = hooks[0]!;
  assert.match(hook, /^ *id: vefkit-scan$/m);
  assert.match(hook, /^ *entry: vefkit scan --$/m);
  assert.match(hook, /^ *language: node$/m);
  assert.match(hook, /^ *pass_filenames: true$/m);
});

// The plain git hook from the README, run as the shell would run it.
const PLAIN_HOOK = "git diff --cached --name-only -z --diff-filter=ACMR | xargs -0 -r node dist/cli.js scan --";
const FAKE_TOKEN = "ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";

test("the plain git hook passes clean files with unusual names and blocks a secret", { skip: existsSync("dist/cli.js") ? false : "dist/ is not built" }, () => {
  const cli = resolve("dist/cli.js");
  const hook = PLAIN_HOOK.replace("node dist/cli.js", `node ${JSON.stringify(cli)}`);
  const run = (files: Record<string, string>, stage: string[]) => {
    const dir = mkdtempSync(join(tmpdir(), "vefkit-hook-"));
    try {
      execFileSync("git", ["init", "-q"], { cwd: dir });
      for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
      if (stage.length) execFileSync("git", ["add", "--", ...stage], { cwd: dir });
      return spawnSync("sh", ["-c", hook], { cwd: dir, encoding: "utf8" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  // Nothing staged: the hook must not fail the commit.
  assert.equal(run({ "a.md": "hello\n" }, []).status, 0);
  // Unusual names (non-ASCII, leading dash) that are clean: pass.
  assert.equal(run({ "çay.md": "tea\n", "-dash.txt": "ok\n" }, ["çay.md", "-dash.txt"]).status, 0);
  // A secret in a file with a leading dash: block.
  const leak = run({ "-leak.txt": `token ${FAKE_TOKEN}\n` }, ["-leak.txt"]);
  // xargs reports 123 when the scan fails; any non-zero status stops the commit.
  assert.notEqual(leak.status, 0, leak.stderr || leak.stdout);
});
