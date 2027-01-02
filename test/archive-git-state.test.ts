import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { runArchive } from "../src/archive/run.js";
import { parseArchiveConfig } from "../src/config.js";

Object.assign(process.env, {
  GIT_AUTHOR_NAME: "vefkit test", GIT_AUTHOR_EMAIL: "test@vefkit.invalid",
  GIT_COMMITTER_NAME: "vefkit test", GIT_COMMITTER_EMAIL: "test@vefkit.invalid",
  GIT_CONFIG_GLOBAL: path.join(tmpdir(), "vefkit-no-global-gitconfig"), GIT_CONFIG_NOSYSTEM: "1",
  GIT_EDITOR: "true",
});

/** An archive repo with a branch `other` that conflicts with `main` in `file`. */
function setup(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), "vefkit-state-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [repo, src] = [path.join(root, "repo"), path.join(root, "src")];
  mkdirSync(repo);
  mkdirSync(src);
  writeFileSync(path.join(src, "a.md"), "note\n");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const save = (text: string) => {
    writeFileSync(path.join(repo, "file"), text);
    git("add", "file");
    git("commit", "-q", "-m", text);
  };
  git("init", "-q", "-b", "main");
  save("first");
  git("switch", "-q", "-c", "other");
  save("other");
  git("switch", "-q", "main");
  save("main");
  const config = parseArchiveConfig({ sources: [{ from: src, to: "notes" }] }, repo, root, {});
  const archive = (options = {}) => {
    const lines: string[] = [];
    const result = runArchive(config, { quiet: true, ...options }, (line) => lines.push(line));
    return { status: result.status, lines };
  };
  return { repo, git, archive };
}

for (const operation of ["merge", "cherry-pick", "rebase"]) {
  test(`archive stops before it copies while a ${operation} is in progress`, (t) => {
    const { repo, git, archive } = setup(t);
    assert.notEqual(spawnSync("git", [operation, "other"], { cwd: repo }).status, 0);
    const before = git("status", "--porcelain");
    for (const options of [{}, { pull: true }]) {
      assert.throws(() => archive(options), new RegExp(`a git ${operation} is in progress in .*nothing was copied[^]*git ${operation} --abort`));
    }
    // still there, for the user to finish
    assert.equal(git("status", "--porcelain"), before);
    assert.ok(!existsSync(path.join(repo, "notes")));
    assert.equal(archive({ dryRun: true }).status, "dry-run");
    git(operation, "--abort");
    assert.equal(archive().status, "committed");
  });
}

test("a commit on a detached HEAD is called out, also with --quiet", (t) => {
  const { git, archive } = setup(t);
  git("checkout", "-q", "--detach");
  const { lines } = archive();
  assert.ok(lines.some((line) => /^! HEAD is detached, .*git switch -c <name>$/.test(line)), lines.join("\n"));
  // nothing was committed this time
  assert.ok(!archive().lines.some((line) => line.includes("detached")));
});
