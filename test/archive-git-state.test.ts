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

for (const operation of ["merge", "cherry-pick", "rebase", "revert", "am"]) {
  test(`archive stops before it copies while a ${operation} is in progress`, (t) => {
    const { repo, git, archive } = setup(t);
    // the commit before the last one on this branch cannot be taken back without a conflict
    const input = operation === "am" ? git("format-patch", "-1", "--stdout", "other") + "\n" : undefined;
    const args = { revert: ["--no-edit", "HEAD~1"], am: [] as string[] }[operation] ?? ["other"];
    assert.notEqual(spawnSync("git", [operation, ...args], { cwd: repo, input }).status, 0);
    const before = git("status", "--porcelain");
    for (const options of [{}, { pull: true }]) {
      assert.throws(() => archive(options), new RegExp(`a git ${operation} is in progress in .*nothing was copied[^]*git ${operation} --abort`));
    }
    // still there, for the user to finish
    assert.equal(git("status", "--porcelain"), before);
    assert.ok(!existsSync(path.join(repo, "notes")));
    const dry = archive({ dryRun: true });
    assert.equal(dry.status, "dry-run");
    assert.match(dry.lines.join("\n"), new RegExp(`^! A git ${operation} is in progress .*stops until you finish it`, "m"));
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

/** Two machines that cloned the same repository while it was empty, each with a folder of its own. */
function emptyHub(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), "vefkit-hub-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  git("init", "-q", "--bare", "-b", "main", "hub.git");
  return ["a", "b"].map((name) => {
    const src = path.join(root, `source-${name}`);
    mkdirSync(src);
    writeFileSync(path.join(src, `${name}.md`), name);
    git("clone", "-q", "hub.git", name);
    const config = parseArchiveConfig({ sources: [{ from: src, to: name }] }, path.join(root, name), root, {});
    return {
      src,
      archive: (options: object) => {
        const lines: string[] = [];
        runArchive(config, options, (line) => lines.push(line));
        return lines.join("\n");
      },
      files: () => git("-C", name, "ls-files"),
      subjects: () => git("-C", "hub.git", "log", "--format=%s", "main").split("\n"),
    };
  }) as [Machine, Machine];
}
interface Machine { src: string; archive: (options: object) => string; files: () => string; subjects: () => string[] }

test("the second machine that cloned an empty repository can pull and push", (t) => {
  const [a, b] = emptyHub(t);
  // the remote is still empty: nothing to pull, and the push makes the branch
  assert.match(a.archive({ pull: true, push: true }), /no upstream; skipping[^]*✓ pushed/);
  // nothing was ever pulled on b, where the branch already follows origin/main
  const first = b.archive({ pull: true, push: true });
  assert.match(first, /✓ pulled[^]*✓ pushed/);
  assert.doesNotMatch(first, /"mirror"/, "each machine has its own folder, so nothing is removed");
  assert.equal(b.files(), "a/a.md\nb/b.md");
  assert.equal(b.subjects().length, 2);
});

test("a push that another machine came before says to pull", (t) => {
  const [a, b] = emptyHub(t);
  a.archive({ push: true });
  assert.throws(() => b.archive({ push: true }), /the remote has commits that are not here yet\. Bring them in and push again: vefkit archive --pull --push\. Any commit from this run is saved locally/);
  // and that is what works, with the commit that stayed here
  assert.match(b.archive({ pull: true, push: true }), /✓ pulled[^]*No changes to commit[^]*✓ pushed/);
  assert.deepEqual(b.subjects(), ["b: sync 1 file (+1 ~0 -0)", "a: sync 1 file (+1 ~0 -0)"]);
});
