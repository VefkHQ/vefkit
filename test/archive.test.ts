import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, test } from "node:test";
import { buildCommitMessage, runArchive } from "../src/archive/run.js";
import { parseArchiveConfig, type ArchiveConfig } from "../src/config.js";

// git needs an identity to commit; keep the tests independent of the machine's config
Object.assign(process.env, {
  GIT_AUTHOR_NAME: "vefkit test",
  GIT_AUTHOR_EMAIL: "test@vefkit.invalid",
  GIT_COMMITTER_NAME: "vefkit test",
  GIT_COMMITTER_EMAIL: "test@vefkit.invalid",
  GIT_CONFIG_GLOBAL: path.join(tmpdir(), "vefkit-no-global-gitconfig"),
  GIT_CONFIG_NOSYSTEM: "1",
});

const FAKE_TOKEN = "ghp" + "_" + "aB3dE5gH7jK9mN1pQ".repeat(3).slice(0, 36);

let root: string;
let repo: string;
let sessions: string;
let notes: string;
let config: ArchiveConfig;
let lines: string[];
const log = (line: string) => lines.push(line);

const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
const write = (file: string, content: string | Buffer) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
};

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "vefkit-archive-"));
  repo = path.join(root, "archive");
  sessions = path.join(root, "claude-exports");
  notes = path.join(root, "notes");
  mkdirSync(repo);
  git("init", "-q", "-b", "main");
  write(path.join(repo, "README.md"), "my archive\n");
  git("add", "README.md");
  git("commit", "-q", "-m", "init");

  write(path.join(sessions, "2026-12-01-logo.md"), "# Logo session\n");
  write(path.join(sessions, "nested/deep/plan.md"), "plan\n");
  write(path.join(sessions, "raw/transcript.jsonl"), "{}\n");
  write(path.join(sessions, ".env"), "NOT_COPIED=1\n");
  write(path.join(sessions, "node_modules/pkg/index.js"), "x\n");
  write(path.join(sessions, "render.mp4"), "video\n");
  write(path.join(sessions, "big.bin"), Buffer.alloc(2048, 1));
  write(path.join(notes, "ideas.md"), "ideas\n");

  config = parseArchiveConfig(
    {
      repo,
      sources: [
        { from: sessions, to: "claude-sessions", area: "claude" },
        { from: notes, to: "notes" },
        { from: path.join(root, "does-not-exist"), to: "ghost" },
      ],
      maxFileSize: "1kb",
    },
    root,
  );
  lines = [];
});

test("copies, respects excludes and commits with an <area>: <what> message", () => {
  const result = runArchive(config, {}, log);
  assert.equal(result.status, "committed");
  assert.equal(result.commit?.message, "archive: sync claude, notes (+3 ~0 -0)");

  assert.deepEqual(git("ls-files").split("\n"), [
    "README.md",
    "claude-sessions/2026-12-01-logo.md",
    "claude-sessions/nested/deep/plan.md",
    "notes/ideas.md",
  ]);
  assert.equal(git("status", "--porcelain"), "");
  assert.ok(lines.some((l) => l.includes("skipped (source folder missing)")));
  // sources are never modified
  assert.ok(existsSync(path.join(sessions, ".env")));
});

test("a second run has nothing to commit; edits and deletions are mirrored", () => {
  runArchive(config, {}, log);
  assert.equal(runArchive(config, {}, log).status, "no-changes");

  write(path.join(sessions, "2026-12-01-logo.md"), "# Logo session, revised\n");
  write(path.join(sessions, "new.md"), "new\n");
  rmSync(path.join(sessions, "nested"), { recursive: true });

  const result = runArchive(config, {}, log);
  assert.equal(result.commit?.message, "claude: sync 3 files (+1 ~1 -1)");
  assert.equal(existsSync(path.join(repo, "claude-sessions/nested")), false, "empty folders are pruned");
  assert.equal(readFileSync(path.join(repo, "claude-sessions/2026-12-01-logo.md"), "utf8"), "# Logo session, revised\n");
});

test("mirror: false keeps files that left the source", () => {
  config.mirror = false;
  runArchive(config, {}, log);
  rmSync(path.join(notes, "ideas.md"));
  assert.equal(runArchive(config, {}, log).status, "no-changes");
  assert.ok(existsSync(path.join(repo, "notes/ideas.md")));
});

test("--dry-run writes nothing", () => {
  const result = runArchive(config, { dryRun: true }, log);
  assert.equal(result.status, "dry-run");
  assert.equal(existsSync(path.join(repo, "claude-sessions")), false);
  assert.equal(git("log", "--oneline").split("\n").length, 1);
  assert.ok(lines.some((l) => l.includes("3 changes would be committed")));
});

test("a secret blocks the run before anything is copied, and says where it is", () => {
  write(path.join(notes, "deploy.md"), `line one\ntoken: ${FAKE_TOKEN}\n`);
  const result = runArchive(config, {}, log);
  assert.equal(result.status, "blocked");
  assert.equal(result.secrets[0]?.rel, "notes/deploy.md");
  assert.equal(result.secrets[0]?.findings[0]?.line, 2);
  assert.equal(existsSync(path.join(repo, "notes")), false);
  assert.equal(git("log", "--oneline").split("\n").length, 1);

  const output = lines.join("\n");
  assert.match(output, /Secret scan blocked the commit: 1 finding in 1 file/);
  assert.match(output, /line 2: GitHub token \[github-token\]/);
  assert.ok(!output.includes(FAKE_TOKEN), "the secret is never printed");
});

test("a secret that reached a target folder by hand is caught and unstaged", () => {
  runArchive(config, {}, log);
  // same size and content in source, so the plan sees nothing; only git does
  config.mirror = false;
  write(path.join(repo, "notes/pasted.md"), `key ${FAKE_TOKEN}\n`);
  const result = runArchive(config, {}, log);
  assert.equal(result.status, "blocked");
  assert.equal(git("diff", "--cached", "--name-only"), "");
});

test("only the configured targets are committed", () => {
  write(path.join(repo, "unrelated.txt"), "work in progress\n");
  runArchive(config, {}, log);
  assert.equal(git("status", "--porcelain"), "?? unrelated.txt");
});

test("custom message, symlinks skipped, non-ASCII names survive", () => {
  write(path.join(notes, "görüşme notları.md"), "toplantı\n");
  symlinkSync(path.join(root, "claude-exports"), path.join(notes, "link"));
  const result = runArchive(config, { message: "notes: weekly review" }, log);
  assert.equal(result.commit?.message, "notes: weekly review");
  assert.equal(git("log", "-1", "--format=%s"), "notes: weekly review");
  assert.ok(existsSync(path.join(repo, "notes/görüşme notları.md")));
  assert.equal(existsSync(path.join(repo, "notes/link")), false);
});

test("refuses a repo that is not a git repository, or one nested in a source", () => {
  const plain = { ...config, repo: path.join(root, "plain") };
  mkdirSync(plain.repo);
  assert.throws(() => runArchive(plain, {}, log), /not a git repository/);

  const nested = parseArchiveConfig({ repo, sources: [{ from: root, to: "everything" }] }, root);
  assert.throws(() => runArchive(nested, {}, log), /contain each other/);
});

test("buildCommitMessage", () => {
  assert.equal(
    buildCommitMessage(config, [{ status: "A", path: "notes/a.md" }]),
    "notes: sync 1 file (+1 ~0 -0)",
  );
  assert.equal(
    buildCommitMessage(config, [
      { status: "M", path: "notes/a.md" },
      { status: "D", path: "claude-sessions/b.md" },
    ]),
    "archive: sync notes, claude (+0 ~1 -1)",
  );
});
