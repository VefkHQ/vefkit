import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { runArchive } from "../src/archive/run.js";
import { archiveReport } from "../src/output.js";
import { parseArchiveConfig } from "../src/config.js";

Object.assign(process.env, {
  GIT_AUTHOR_NAME: "vefkit test", GIT_AUTHOR_EMAIL: "test@vefkit.invalid",
  GIT_COMMITTER_NAME: "vefkit test", GIT_COMMITTER_EMAIL: "test@vefkit.invalid",
  GIT_CONFIG_GLOBAL: path.join(tmpdir(), "vefkit-no-global-gitconfig"), GIT_CONFIG_NOSYSTEM: "1",
});

function setup(t: TestContext, source: object = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "vefkit-empty-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [repo, src] = [path.join(root, "repo"), path.join(root, "src")];
  mkdirSync(repo);
  mkdirSync(path.join(src, "sub"), { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  const archive = (sources: object[] = [{ from: src, to: "notes", ...source }]) => {
    const lines: string[] = [];
    const { status } = runArchive(parseArchiveConfig({ sources }, repo, root, {}), { quiet: true }, (line) => lines.push(line));
    return { status, out: lines.join("\n") };
  };
  return { root, repo, src, archive };
}

test("a source without any file deletes nothing, one with a file left does", (t) => {
  const { repo, src, archive } = setup(t);
  for (const name of ["a.md", "b.md", "sub/c.md"]) writeFileSync(path.join(src, name), name);
  assert.equal(archive().status, "committed");
  for (const name of ["a.md", "b.md", "sub/c.md"]) rmSync(path.join(src, name));
  writeFileSync(path.join(src, ".DS_Store"), "x");
  const report = archiveReport(runArchive(parseArchiveConfig({ sources: [{ from: src, to: "notes" }] }, repo, src, {}), {}, () => {}));
  assert.equal(report.sources[0]!.keptForEmptySource, 3);
  const empty = archive(); // with an empty folder and a system file left
  assert.equal(empty.status, "no-changes");
  assert.match(empty.out, /^! .*src is empty, so nothing was deleted from notes\/ \(3 files\)\. Is a disk not connected/m);
  assert.deepEqual(readdirSync(path.join(repo, "notes")).sort(), ["a.md", "b.md", "sub"]);

  // a file that is left out on purpose still shows that the folder is there
  writeFileSync(path.join(src, ".env"), "A=1");
  const left = archive();
  assert.equal(left.status, "committed");
  assert.doesNotMatch(left.out, /is empty/);
  assert.equal(execFileSync("git", ["ls-files"], { cwd: repo, encoding: "utf8" }), "");
  // nothing to keep, nothing to say
  rmSync(path.join(src, ".env"));
  assert.doesNotMatch(archive().out, /is empty/);
});

test("a run says that session pages leave with their transcripts, and how to keep them", (t) => {
  const { src, archive } = setup(t, { sessions: "markdown" });
  const row = JSON.stringify({ type: "user", message: { role: "user", content: "Rename the file" } });
  for (const name of ["a.jsonl", "b.jsonl"]) writeFileSync(path.join(src, "sub", name), row);
  assert.doesNotMatch(archive().out, /transcript/);
  rmSync(path.join(src, "sub/a.jsonl"));
  assert.match(archive().out, /^! 1 session page in notes\/ has no transcript any more, so mirror mode deletes it\. .*"mirror": false/m);
  assert.doesNotMatch(archive().out, /transcript/);
});

test("session pages stay when the session folder is empty", (t) => {
  const { repo, src, archive } = setup(t, { sessions: "markdown" });
  const row = (type: string, text: string) => JSON.stringify({ type, timestamp: "2026-12-01T10:00:00Z", message: { role: type, content: text } });
  writeFileSync(path.join(src, "sub", "s.jsonl"), [row("user", "Rename the file"), row("assistant", "Done")].join("\n"));
  assert.equal(archive().status, "committed");
  rmSync(path.join(src, "sub", "s.jsonl"));
  const empty = archive();
  assert.equal(empty.status, "no-changes");
  assert.match(empty.out, /is empty, so nothing was deleted from notes\/ \(2 files\)/);
  assert.deepEqual(readdirSync(path.join(repo, "notes", "sub")).sort(), ["INDEX.md", "s.session.md"]);
});

test("a source that is a file or holds a variable is explained", (t) => {
  const { src, archive } = setup(t);
  const file = path.join(src, "a.md");
  writeFileSync(file, "x");
  assert.throws(() => archive([{ from: file, to: "a" }, { from: "$HOME/notes", to: "b" }]), /a\.md is a file: name the folder it is in\n.*notes \(a variable is not filled in here: write ~/);
  // the same words on the plan line when another source is fine
  const lines: string[] = [];
  const config = parseArchiveConfig({ sources: [{ from: src, to: "a" }, { from: file, to: "b" }] }, path.join(src, "..", "repo"), src, {});
  runArchive(config, { dryRun: true }, (line) => lines.push(line));
  assert.match(lines.join("\n"), /skipped \(source is a file: name the folder it is in\)/);
});

test("a source that is a symlink is not called missing", { skip: process.platform === "win32" }, (t) => {
  const { root, src, archive } = setup(t);
  writeFileSync(path.join(src, "a.md"), "x");
  const [link, broken] = [path.join(root, "link"), path.join(root, "broken")];
  symlinkSync(src, link);
  symlinkSync(path.join(root, "nowhere"), broken);
  assert.throws(() => archive([{ from: link, to: "a" }, { from: broken, to: "b" }]), /link is a symlink, which is never followed: name the folder it points to\n.*broken is a symlink to a folder that does not exist/);
});

test("mirror mode commits a file Git has no copy of before it deletes it", (t) => {
  const { repo, src, archive } = setup(t);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
  const put = (file: string, text: string) => {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  put(path.join(src, "a.md"), "a");
  put(path.join(src, "swap"), "a file now");
  const own = path.join(repo, "notes/own/plan.md");
  put(own, "mine");
  put(path.join(repo, "notes/.env"), "A=1");
  put(path.join(repo, "notes/node_modules/x/index.js"), "left out");
  put(path.join(repo, "notes/swap/old.md"), "in the way");
  put(path.join(repo, "notes/skip.log"), "ignored");
  put(path.join(repo, ".gitignore"), "*.log\n");

  const config = parseArchiveConfig({ sources: [{ from: src, to: "notes" }] }, repo, src, {});
  const planned = runArchive(config, { dryRun: true }, () => {});
  assert.deepEqual(planned.plans[0]!.keptUncommitted, ["notes/own/plan.md"]);
  const dry = archiveReport(planned);
  assert.equal(dry.sources[0]!.keptUncommitted, 1);

  const first = archive();
  assert.match(first.out, /1 file in notes\/ is not in the source and not in Git\. This run commits it, the next one deletes it\./);
  assert.match(first.out, /^ {4}! notes\/own\/plan\.md$/m);
  assert.ok(existsSync(own));
  // never committed, and no reason to keep: the same as before
  assert.equal(git("ls-files", "notes"), "notes/a.md\nnotes/own/plan.md\nnotes/swap\n");

  const second = archive();
  assert.equal(second.status, "committed");
  assert.doesNotMatch(second.out, /not in Git/);
  assert.ok(!existsSync(own));
  assert.equal(git("show", "HEAD~1:notes/own/plan.md"), "mine");
  assert.equal(archive().status, "no-changes");

  // brought back into the archive folder by hand, the way the guide advises against
  git("restore", "--source=HEAD~1", "--", "notes/own/plan.md");
  assert.match(archive().out, /To keep the file, move it into the source/);
  assert.ok(existsSync(own));
});
