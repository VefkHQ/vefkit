import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const script = path.join(process.cwd(), "scripts", "check-changelog.mjs");
const IDENTITY = {
  GIT_AUTHOR_NAME: "vefkit test",
  GIT_AUTHOR_EMAIL: "test@vefkit.invalid",
  GIT_COMMITTER_NAME: "vefkit test",
  GIT_COMMITTER_EMAIL: "test@vefkit.invalid",
  GIT_CONFIG_GLOBAL: path.join(tmpdir(), "vefkit-no-global-gitconfig"),
  GIT_CONFIG_NOSYSTEM: "1",
};

/** A repository with a base commit and a branch that changes `files`; runs the check as CI would. */
function check(files: string[], body?: string | null) {
  const repo = mkdtempSync(path.join(tmpdir(), "vefkit-changelog-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8", env: { ...process.env, ...IDENTITY } }).trim();
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    writeFileSync(path.join(repo, file), text);
  };
  git("init", "-q", "-b", "main");
  write("src/cli.ts", "export {};\n");
  write("CHANGELOG.md", "# Changelog\n");
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  const base = git("rev-parse", "HEAD");
  git("checkout", "-q", "-b", "feature");
  for (const file of files) write(file, `changed ${file}\n`);
  git("add", "-A");
  git("commit", "-q", "-m", "change");
  const head = git("rev-parse", "HEAD");
  // main moves on after the branch was cut: its changes are not the pull request's
  git("checkout", "-q", "main");
  write("src/later.ts", "export {};\n");
  git("add", "-A");
  git("commit", "-q", "-m", "later on main");

  const env: NodeJS.ProcessEnv = { ...process.env, ...IDENTITY };
  delete env.GITHUB_EVENT_PATH;
  if (body !== undefined) {
    env.GITHUB_EVENT_PATH = path.join(repo, "..", `${path.basename(repo)}-event.json`);
    writeFileSync(env.GITHUB_EVENT_PATH, JSON.stringify({ pull_request: { body } }));
  }
  const run = spawnSync(process.execPath, [script, git("rev-parse", "main"), head], { cwd: repo, encoding: "utf8", env });
  void base;
  return { code: run.status, out: run.stdout, err: run.stderr };
}

test("check-changelog: src/ changed without CHANGELOG.md fails and says what to add", () => {
  const { code, err } = check(["src/archive/run.ts", "test/archive.test.ts"], "Adds a flag.");
  assert.equal(code, 1);
  assert.match(err, /1 file\(s\) under src\/ changed \(src\/archive\/run\.ts\) and CHANGELOG\.md did not/);
  assert.match(err, /Ground rule in CONTRIBUTING\.md: every behaviour change that users can see comes with a line in CHANGELOG\.md/);
  assert.match(err, /By @you in #123\./);
  assert.match(err, /changelog: none/);
  // no pull request text at all (a local run) is the same failure
  assert.equal(check(["src/a.ts"]).code, 1);
  assert.equal(check(["src/a.ts"], null).code, 1);
});

test("check-changelog: src/ with CHANGELOG.md passes, and so do docs, tests and CI only", () => {
  const both = check(["src/archive/run.ts", "CHANGELOG.md"]);
  assert.equal(both.code, 0, both.err);
  assert.match(both.out, /src\/ and CHANGELOG\.md both changed/);
  for (const files of [["README.md"], ["test/a.test.ts"], ["docs/guide.md"], [".github/workflows/ci.yml"], ["scripts/x.mjs", "package.json"]]) {
    const result = check(files);
    assert.equal(result.code, 0, files.join(","));
    assert.match(result.out, /no file under src\/ changed/);
  }
});

test('check-changelog: "changelog: none" in the pull request text skips the check and says so', () => {
  for (const body of ["Refactor only.\n\nchangelog: none\n", "  Changelog:  None  \r\nmore text"]) {
    const { code, out } = check(["src/archive/run.ts"], body);
    assert.equal(code, 0, body);
    assert.match(out, /skipped on request/);
  }
  // the words inside a sentence are not the line
  assert.equal(check(["src/archive/run.ts"], "I think changelog: none is wrong here").code, 1);
});

test("check-changelog: usage errors exit 2, and CI runs it on pull requests only", () => {
  assert.equal(spawnSync(process.execPath, [script], { encoding: "utf8" }).status, 2);
  assert.equal(spawnSync(process.execPath, [script, "--output=x", "HEAD"], { encoding: "utf8" }).status, 2);
  const ci = readFileSync(".github/workflows/ci.yml", "utf8");
  const job = ci.slice(ci.indexOf("\n  changelog:"));
  assert.match(job, /if: github\.event_name == 'pull_request'/);
  assert.match(job, /node scripts\/check-changelog\.mjs "\$BASE_SHA" "\$HEAD_SHA"/);
  // the pull request text never reaches a shell command
  assert.doesNotMatch(ci, /\$\{\{\s*github\.event\.pull_request\.(body|title)/);
});
