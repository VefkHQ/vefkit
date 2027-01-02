import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  assert.match(hook, /^ *entry: vefkit scan$/m);
  assert.match(hook, /^ *args: \["--"\]$/m);
  assert.match(hook, /^ *language: node$/m);
  assert.match(hook, /^ *pass_filenames: true$/m);
});

test("options given to the framework hook work, and a file called --help does not switch the scan off", { skip: existsSync("dist/cli.js") ? false : "dist/ is not built" }, () => {
  const entry = /^ *entry: vefkit (.+)$/m.exec(manifest)![1]!.split(" ");
  const defaults = JSON.parse(/^ *args: (.+)$/m.exec(manifest)![1]!) as string[];
  const dir = mkdtempSync(join(tmpdir(), "vefkit-hook-"));
  // the framework runs: entry, args, file names
  const run = (args: string[], ...files: string[]) =>
    spawnSync(process.execPath, [resolve("dist/cli.js"), ...entry, ...args, ...files], { cwd: dir, encoding: "utf8" });
  try {
    writeFileSync(join(dir, "--help"), `token ${FAKE_TOKEN}\n`);
    assert.equal(run(defaults, "--help").status, 1);
    assert.equal(spawnSync(process.execPath, [resolve("dist/cli.js"), "scan", "--write-baseline", "--baseline", "ci.json"], { cwd: dir }).status, 0);
    const known = run(["--baseline=ci.json", "--"], "--help");
    assert.equal(known.status, 0, known.stderr || known.stdout);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The plain git hook from the README, run as the shell would run it.
const PLAIN_HOOK = "vefkit scan --staged";
const FAKE_TOKEN = "ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";

test("the plain git hook passes clean files with unusual names and blocks a secret", { skip: existsSync("dist/cli.js") ? false : "dist/ is not built" }, () => {
  const cli = resolve("dist/cli.js");
  const hook = PLAIN_HOOK.replace("vefkit", `node ${JSON.stringify(cli)}`);
  const run = (files: Record<string, string>, stage: string[]) => {
    const dir = mkdtempSync(join(tmpdir(), "vefkit-hook-"));
    try {
      execFileSync("git", ["init", "-q"], { cwd: dir });
      for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
      if (stage.length) execFileSync("git", ["add", "--", ...stage], { cwd: dir });
      // Through git, which brings its own sh on Windows, where PATH usually has none.
      return spawnSync("git", ["-c", `alias.vefkit-hook=!${hook}`, "vefkit-hook"], { cwd: dir, encoding: "utf8" });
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
  assert.equal(leak.status, 1, leak.stderr || leak.stdout);
});

test("the README shows the plain git hook that is tested here", () => {
  assert.ok(readFileSync("README.md", "utf8").includes(`#!/bin/sh\n${PLAIN_HOOK}\n`));
});

test("as a real hook, scan --staged sees the temporary index of git commit -a and of git commit <file>", { skip: existsSync("dist/cli.js") ? false : "dist/ is not built" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "vefkit-hook-"));
  const git = (...args: string[]) =>
    spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=.git/hooks", ...args], { cwd: dir, encoding: "utf8" });
  try {
    git("init", "-q");
    mkdirSync(join(dir, "sub"));
    writeFileSync(join(dir, "sub", "a.md"), "ok\n");
    git("add", "-A");
    writeFileSync(join(dir, ".git", "hooks", "pre-commit"), `#!/bin/sh\n${PLAIN_HOOK.replace("vefkit", `node ${JSON.stringify(resolve("dist/cli.js").replaceAll("\\", "/"))}`)}\n`, { mode: 0o755 });
    assert.equal(git("commit", "-q", "-m", "first").status, 0);
    // not staged by hand: only the index git builds for this commit has the token
    writeFileSync(join(dir, "sub", "a.md"), `token ${FAKE_TOKEN}\n`);
    for (const args of [["-a"], ["--", "sub/a.md"]]) {
      const commit = git("commit", "-q", "-m", "second", ...args);
      assert.equal(commit.status, 1, commit.stderr);
      assert.match(commit.stdout + commit.stderr, /github-token/);
    }
    assert.equal(git("rev-list", "--count", "HEAD").stdout.trim(), "1");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
