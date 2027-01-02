import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  utimesSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { deflateRawSync, gzipSync } from "node:zlib";
import { tmpdir, hostname } from "node:os";
import path from "node:path";
import { beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createExcludeMatcher } from "../src/archive/exclude.js";
import { GitError } from "../src/archive/git.js";
import { buildCommitMessage, formatSkippedSummary, runArchive } from "../src/archive/run.js";
import { planArchive, SymlinkError, walkSource, type SkippedEntry } from "../src/archive/sync.js";
import { main } from "../src/cli.js";
import { archiveCommand } from "../src/commands/archive.js";
import { isStarterSources, STARTER_CONFIG } from "../src/commands/init.js";
import { ConfigError, parseArchiveConfig, type ArchiveConfig } from "../src/config.js";
import { acquireLock, LockError } from "../src/archive/lock.js";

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
// Creating symlinks on Windows needs elevated rights or developer mode (#7).
const symlinkSkip = process.platform === "win32" ? "symlinks need elevated rights on Windows (#7)" : false;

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

test("a .git file inside a source folder is never archived", () => {
  const gitfile = path.join(sessions, ".git");
  write(gitfile, "gitdir: /tmp/vefkit-worktree/gitdir\n");

  const result = runArchive(config, {}, log);
  assert.equal(result.status, "committed");
  assert.equal(existsSync(path.join(repo, "claude-sessions/.git")), false);
  assert.ok(!git("ls-files").split("\n").includes("claude-sessions/.git"), ".git file is not tracked");
  assert.ok(existsSync(gitfile), "the source is read-only");

  lines = [];
  runArchive(config, { verbose: true }, log);
  assert.ok(lines.some((l) => l.includes("claude-sessions/.git") && l.includes("protected (.git)")));
});

test("the skipped list marks hard-excluded files as protected", () => {
  write(path.join(notes, "certs/deploy.pem"), "not a real key\n");
  assert.equal(runArchive(config, {}, log).status, "committed");
  assert.equal(existsSync(path.join(repo, "notes/certs/deploy.pem")), false);

  lines = [];
  runArchive(config, { verbose: true }, log);
  assert.ok(lines.some((l) => l.includes("notes/certs/deploy.pem") && l.includes("protected (*.pem)")));
});

test("archive never plans a protected file, even if a ! re-include reaches the matcher", () => {
  // parseArchiveConfig rejects `!` re-includes of protected names, but the
  // walk itself must also refuse to copy them if a pattern slips through.
  write(path.join(notes, "certs/deploy.pem"), "not a real key\n");
  write(path.join(notes, "keys/id_rsa"), "not a real key\n");
  const forced = { ...config, exclude: ["!*.pem", "!id_rsa*", "!.env"] };
  const files = planArchive(forced).flatMap((p) => [...p.add, ...p.modify]);
  const rels = files.map((f) => f.rel);

  assert.ok(!rels.some((r) => r.endsWith(".pem")), "no .pem is planned");
  assert.ok(!rels.some((r) => r.endsWith("id_rsa")), "no id_rsa is planned");
  assert.ok(!rels.some((r) => r.endsWith("/.env")), "no .env is planned");
  assert.ok(rels.includes("notes/ideas.md"), "ordinary files are still planned");
});

test(".npmrc, .netrc and keystores are protected even with a ! re-include", () => {
  write(path.join(notes, ".npmrc"), "//registry: token\n");
  write(path.join(notes, "app/.netrc"), "machine example\n");
  write(path.join(notes, "certs/app.keystore"), "store\n");
  const forced = { ...config, exclude: ["!.npmrc", "!.netrc", "!*.keystore"] };
  const rels = planArchive(forced)
    .flatMap((p) => [...p.add, ...p.modify])
    .map((f) => f.rel);

  assert.ok(!rels.some((r) => r.endsWith(".npmrc")), "no .npmrc is planned");
  assert.ok(!rels.some((r) => r.endsWith(".netrc")), "no .netrc is planned");
  assert.ok(!rels.some((r) => r.endsWith(".keystore")), "no keystore is planned");
  assert.ok(rels.includes("notes/ideas.md"), "ordinary files are still planned");
});

test("agent login files are never planned, also when the source is .codex itself", () => {
  write(path.join(notes, ".claude/.credentials.json"), "{}\n");
  write(path.join(notes, ".codex/auth.json"), "{}\n");
  write(path.join(notes, "web/auth.json"), "{}\n");
  const rels = planArchive(config).flatMap((p) => p.add).map((f) => f.rel);
  assert.ok(!rels.some((r) => r.includes(".credentials.json") || r.includes(".codex/auth.json")));
  assert.ok(rels.includes("notes/web/auth.json"), "an auth.json outside .codex is archived");

  const home = path.join(root, "home", ".codex");
  write(path.join(home, "auth.json"), "{}\n");
  write(path.join(home, "memory.md"), "notes\n");
  const [plan] = planArchive({ ...config, sources: [{ from: home, to: "codex", area: "codex" }] });
  assert.deepEqual(plan!.add.map((f) => f.rel), ["codex/memory.md"]);
  assert.deepEqual(plan!.skipped, [{ rel: "auth.json", reason: "protected (**/.codex/auth.json)" }]);
});

test(".ssh below a source root is protected, even with a ! re-include", () => {
  write(path.join(notes, ".ssh/config"), "Host example\n");
  write(path.join(notes, "nested/.ssh/id_rsa"), "not a real key\n");
  const forced = { ...config, exclude: ["!.ssh", "!nested/.ssh"] };
  const rels = planArchive(forced)
    .flatMap((p) => [...p.add, ...p.modify])
    .map((f) => f.rel);

  assert.ok(!rels.some((r) => r.includes(".ssh")), "no .ssh entry is planned");
  assert.ok(rels.includes("notes/ideas.md"), "ordinary files are still planned");

  lines = [];
  runArchive(config, { verbose: true }, log);
  assert.ok(lines.some((l) => l.includes("notes/.ssh/") && l.includes("protected (.ssh)")));
});

test("archive refuses a source whose path contains a .git or .ssh folder", () => {
  const froms = [
    path.join(root, "checkout", ".git"),
    path.join(root, "checkout", ".ssh"),
    path.join(root, "checkout", ".git."),
    path.join(root, "checkout", ".git", "hooks"),
    path.join(root, "home", ".ssh", "keys"),
  ];
  for (const from of froms) {
    write(path.join(from, "config"), "sensitive\n");
    const bad = { ...config, sources: [{ from, to: "metadata", area: "meta" }] };
    assert.throws(
      () => planArchive(bad),
      (err: Error) => err instanceof ConfigError && /must not contain a \.git or \.ssh folder/.test(err.message),
      from,
    );
  }
});

test("walkSource protects files by default, without the flag", () => {
  const folder = path.join(root, "walk-default");
  write(path.join(folder, "notes.md"), "notes\n");
  write(path.join(folder, ".env"), "SECRET=1\n");
  write(path.join(folder, "certs/deploy.pem"), "not a real key\n");
  write(path.join(folder, "keys/id_rsa"), "not a real key\n");

  // No defaults and no user patterns: the only thing that can keep a protected
  // name out is walkSource's own protection, with no flag passed by the caller.
  const matcher = createExcludeMatcher([], []);
  const kept: string[] = [];
  const skipped: SkippedEntry[] = [];
  walkSource(folder, matcher, 1024 * 1024, (rel) => kept.push(rel), skipped);

  assert.deepEqual(kept, ["notes.md"]);
  assert.deepEqual(
    skipped.map((entry) => entry.rel).sort(),
    [".env", "certs/deploy.pem", "keys/id_rsa"],
  );
  assert.ok(skipped.every((entry) => entry.reason.startsWith("protected (")), "skipped as protected");
});

test(
  "normalises archived file modes and never commits executable bits",
  { skip: process.platform === "win32" ? "file modes do not apply on Windows" : false },
  () => {
    const executable = path.join(sessions, "2026-12-01-logo.md");
    const worldWritable = path.join(sessions, "nested/deep/plan.md");
    const privateNote = path.join(notes, "ideas.md");
    chmodSync(executable, 0o755);
    chmodSync(worldWritable, 0o777);
    chmodSync(privateNote, 0o600);

    assert.equal(runArchive(config, {}, log).status, "committed");

    const mode = (file: string) => statSync(file).mode & 0o777;
    assert.equal(mode(path.join(repo, "claude-sessions/2026-12-01-logo.md")), 0o644);
    assert.equal(mode(path.join(repo, "claude-sessions/nested/deep/plan.md")), 0o644);
    assert.equal(mode(path.join(repo, "notes/ideas.md")), 0o600);

    const staged = git("ls-files", "--stage").split("\n");
    assert.ok(staged.every((entry) => entry.startsWith("100644 ")), staged.join("\n"));
    assert.equal(mode(executable), 0o755, "sources are read-only");
    assert.equal(mode(worldWritable), 0o777, "sources are read-only");
    assert.equal(mode(privateNote), 0o600, "sources are read-only");
  },
);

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

test("--quiet prints only the commit and push lines, nothing without changes, and the whole report when blocked", () => {
  const committed = runArchive(config, { quiet: true }, log);
  assert.equal(committed.status, "committed");
  assert.deepEqual(lines, [`✓ commit ${committed.commit!.hash}  ${committed.commit!.message}`]);

  lines = [];
  assert.equal(runArchive(config, { quiet: true }, log).status, "no-changes");
  assert.deepEqual(lines, []);
  assert.equal(runArchive(config, { quiet: true, dryRun: true }, log).status, "dry-run");
  assert.deepEqual(lines, []);

  write(path.join(notes, "deploy.md"), `line one\ntoken: ${FAKE_TOKEN}\n`);
  const blocked = runArchive(config, { quiet: true }, log);
  assert.equal(blocked.status, "blocked");
  const loud: string[] = [];
  runArchive(config, {}, (line) => loud.push(line));
  // the secret report is the same text a normal run prints, from the blank line before it to the end
  assert.deepEqual(lines, loud.slice(loud.findIndex((line) => line.startsWith("✗ Secret scan blocked")) - 1));
  assert.match(lines.join("\n"), /line 2: GitHub token \[github-token\][\s\S]*Nothing was copied or committed/);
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

test("the lines a blocked run prints work in allowSecrets and in exclude", () => {
  for (const name of ["key.md", "sub dir/[a] key.md"]) write(path.join(notes, name), `token ${FAKE_TOKEN}\n`);
  write(path.join(notes, "other", "key.md"), "no secret\n");
  lines = [];
  assert.equal(runArchive(config, {}, log).status, "blocked");
  const at = lines.indexOf("  In either list, write the files like this:");
  assert.ok(at > 0, lines.join("\n"));
  const patterns = JSON.parse(`[${lines.slice(at + 1, at + 3).join("")}]`) as string[];
  assert.deepEqual(patterns, ["/key.md", "/sub dir/[a] key.md"]);
  assert.deepEqual(runArchive({ ...config, allowSecrets: patterns }, { dryRun: true }, log).allowed, ["notes/key.md", "notes/sub dir/[a] key.md"]);
  const { status, plans } = runArchive({ ...config, exclude: patterns }, { dryRun: true }, log);
  assert.equal(status, "dry-run");
  // only that file, not every file of that name
  assert.ok(plans.some((plan) => plan.add.some((file) => file.rel === "notes/other/key.md")));
});

test("allowSecrets archives a matching file without scanning it, and says so", () => {
  write(path.join(notes, "vendor-docs/api.md"), `example: ${FAKE_TOKEN}\n`);
  write(path.join(notes, "deploy.md"), `token: ${FAKE_TOKEN}\n`);
  config.allowSecrets = ["vendor-docs/**"];

  // the allowlist covers only what it names
  assert.equal(runArchive(config, {}, log).status, "blocked");
  rmSync(path.join(notes, "deploy.md"));

  lines = [];
  const result = runArchive(config, {}, log);
  assert.equal(result.status, "committed");
  assert.deepEqual(result.allowed, ["notes/vendor-docs/api.md"]);
  assert.ok(existsSync(path.join(repo, "notes/vendor-docs/api.md")));
  assert.ok(lines.some((l) => l.includes("Secret scan skipped for 1 file (archive.allowSecrets)")));
  // patterns are relative to each source root, so the same name elsewhere is still scanned
  assert.deepEqual(result.secrets, []);
});

test("a gzip file is scanned inside, so a token in a compressed note blocks the run", () => {
  write(path.join(notes, "notes.md.gz"), gzipSync(`token: ${FAKE_TOKEN}\n`));
  const result = runArchive(config, {}, log);
  assert.equal(result.status, "blocked");
  assert.equal(result.secrets[0]?.rel, "notes/notes.md.gz");
  assert.equal(existsSync(path.join(repo, "notes")), false);
  assert.ok(!lines.join("\n").includes(FAKE_TOKEN), "the secret is never printed");
});

test("a token inside a .docx blocks the run, and the report names the entry", () => {
  // one deflated entry, "word/document.xml", laid out by hand: local header, data, index, end record
  const data = deflateRawSync(`<w:t>${"text ".repeat(40)}${FAKE_TOKEN}</w:t>`);
  const name = Buffer.from("word/document.xml");
  const shared = Buffer.alloc(26);
  shared.writeUInt16LE(8, 4);
  shared.writeUInt32LE(data.length, 14);
  shared.writeUInt16LE(name.length, 22);
  const local = Buffer.concat([Buffer.from("PK\x03\x04", "latin1"), shared, name, data]);
  const index = Buffer.concat([Buffer.from("PK\x01\x02\x14\x00", "latin1"), shared, Buffer.alloc(14), name]);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", "latin1");
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(index.length, 12);
  end.writeUInt32LE(local.length, 16);
  write(path.join(notes, "report.docx"), Buffer.concat([local, index, end]));
  const result = runArchive(config, {}, log);
  assert.equal(result.status, "blocked");
  assert.equal(existsSync(path.join(repo, "notes")), false);
  assert.ok(lines.some((l) => l.includes("word/document.xml line 1: GitHub token")), lines.join("\n"));
});

test("a gzip file too large once unpacked is archived but reported as not scanned", () => {
  config.maxFileSize = 4096;
  write(path.join(notes, "big.md.gz"), gzipSync(Buffer.alloc(64 * 1024, "a")));
  const result = runArchive(config, {}, log);
  assert.equal(result.status, "committed");
  assert.deepEqual(result.unscanned.map((u) => u.rel), ["notes/big.md.gz"]);
  assert.ok(lines.some((l) => l.includes("1 file archived without a full secret scan")));
});

test("a file that reaches the base64 decode limit is archived but listed as not fully scanned", () => {
  config.maxFileSize = 64 << 20;
  config.decodeDepth = 2; // two levels of 4 MiB spend more than the 8 MiB decode limit
  const level1 = Buffer.from("x".repeat(4 * 1024 * 1024)).toString("base64");
  write(path.join(notes, "wide.md"), Buffer.from(level1).toString("base64"));
  const result = runArchive(config, {}, log);
  assert.equal(result.status, "committed");
  assert.deepEqual(result.unscanned.map((u) => [u.rel, u.reason]), [["notes/wide.md", "base64 values over the decode limit"]]);
  assert.ok(lines.some((l) => l.includes("notes/wide.md  (base64 values over the decode limit)")));
  assert.ok(lines.some((l) => l.includes("1 file archived without a full secret scan")));
});

test("binary files are archived with a notice that they were not scanned; text-only runs show nothing", () => {
  write(path.join(notes, "photo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 1]));
  const result = runArchive(config, {}, log);
  assert.equal(result.status, "committed");
  assert.deepEqual(result.unscanned.map((u) => [u.rel, u.reason]), [["notes/photo.png", "binary"]]);
  assert.ok(lines.some((l) => l.includes("1 file archived without a full secret scan")));
  assert.ok(existsSync(path.join(repo, "notes/photo.png")));

  lines = [];
  rmSync(path.join(notes, "photo.png"));
  const plain = runArchive(config, {}, log);
  assert.equal(plain.status, "committed");
  assert.deepEqual(plain.unscanned, []);
  assert.ok(!lines.some((l) => l.includes("archived without a full secret scan")));
});

test("a NUL byte in a note does not switch the scan off: the token still blocks the run", () => {
  write(path.join(notes, "export.md"), Buffer.concat([Buffer.from([0]), Buffer.from(`key ${FAKE_TOKEN}\n`)]));
  const result = runArchive(config, {}, log);
  assert.equal(result.status, "blocked");
  assert.deepEqual(result.secrets.map((s) => s.rel), ["notes/export.md"]);
  assert.ok(!existsSync(path.join(repo, "notes/export.md")));
});

test("a secret in a file or folder name blocks the run and is never printed", () => {
  write(path.join(notes, `export-${FAKE_TOKEN}.md`), "nothing secret inside\n");
  write(path.join(notes, `dir-${FAKE_TOKEN} vefkit-allow`, "plain.md"), "nothing secret inside\n");
  for (const dryRun of [true, false]) {
    lines = [];
    const result = runArchive(config, { dryRun, verbose: true }, log);
    assert.equal(result.status, "blocked");
    assert.deepEqual(result.secrets.map((s) => s.findings[0]?.rule), ["github-token", "github-token"]);
    assert.ok(lines.some((l) => l.includes("2 files with a secret in the file or folder name")));
    assert.ok(lines.some((l) => l.includes("notes/export-********.md")));
    assert.ok(!lines.join("\n").includes(FAKE_TOKEN));
    assert.ok(!existsSync(path.join(repo, "notes")));
    assert.equal(git("status", "--porcelain"), "");
  }
  // allowSecrets stays the explicit way to accept a path
  lines = [];
  const allowed = runArchive({ ...config, allowSecrets: ["export-*.md", "dir-*/"] }, {}, log);
  assert.equal(allowed.status, "blocked"); // the folder pattern does not cover the file in it
  const both = runArchive({ ...config, allowSecrets: ["export-*.md", "dir-*/**"] }, {}, log);
  assert.equal(both.status, "committed");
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

test("a source file changed after the scan is caught from the bytes staged, and nothing is committed", () => {
  const source = path.join(notes, "deploy.md");
  write(source, "clean note\n");
  // the change lands between the pre-copy scan and the copy, which is what the scan missed
  const result = runArchive(config, { beforeCopy: () => write(source, `token: ${FAKE_TOKEN}\n`) }, log);
  assert.equal(result.status, "blocked");
  assert.equal(result.secrets[0]?.rel, "notes/deploy.md");
  assert.equal(git("log", "--oneline").split("\n").length, 1);
  assert.equal(git("diff", "--cached", "--name-only"), "");
  // the copy already written stays in the working tree, unstaged, and the message says so
  assert.equal(existsSync(path.join(repo, "notes/deploy.md")), true);
  const output = lines.join("\n");
  assert.match(output, /Nothing was committed\. These files changed between the scan and the copy/);
  assert.ok(!output.includes(FAKE_TOKEN), "the secret is never printed");
});

test("planned files are scanned from the index too: a clean run still commits them", () => {
  const result = runArchive(config, {}, log);
  assert.equal(result.status, "committed");
  assert.equal(result.secrets.length, 0);
});

test("only the configured targets are committed", () => {
  write(path.join(repo, "unrelated.txt"), "work in progress\n");
  runArchive(config, {}, log);
  assert.equal(git("status", "--porcelain"), "?? unrelated.txt");
});

test("--only runs the named sources and leaves the others untouched", async () => {
  runArchive(config, {}, log);
  // pending work in both sources: one new file each, and one deletion that mirror mode would apply
  write(path.join(sessions, "new-session.md"), "new\n");
  write(path.join(notes, "new-note.md"), "new\n");
  rmSync(path.join(notes, "ideas.md"));

  const first = config.sources[0]!;
  lines = [];
  const dry = runArchive(config, { only: [first.area], dryRun: true }, log);
  assert.deepEqual(dry.plans.map((p) => p.source.to), [first.to]);
  assert.ok(!lines.some((line) => line.includes("notes/")), "the other source is not planned");

  const result = runArchive(config, { only: [first.area] }, log);
  assert.equal(result.status, "committed");
  assert.equal(result.commit!.message, `${first.area}: sync 1 file (+1 ~0 -0)`);
  assert.deepEqual(git("show", "--name-only", "--format=", "HEAD").split("\n"), [`${first.to}/new-session.md`]);
  // the second source's changes are neither copied, staged nor pruned
  assert.equal(git("status", "--porcelain"), "");
  assert.ok(existsSync(path.join(repo, "notes/ideas.md")));
  assert.ok(!existsSync(path.join(repo, "notes/new-note.md")));

  // a name can also be a "to", several names add up, and --message still wins
  const both = runArchive(config, { only: ["notes", first.to], message: "notes: tidy" }, log);
  assert.equal(both.commit!.message, "notes: tidy");
  assert.ok(!existsSync(path.join(repo, "notes/ideas.md")));
  assert.ok(existsSync(path.join(repo, "notes/new-note.md")));

  assert.throws(
    () => runArchive(config, { only: ["nope", first.area] }, log),
    (err: Error) => err instanceof ConfigError && err.message === `--only "nope" matches no source\n  valid names: ${[...new Set(config.sources.flatMap((s) => [s.area, s.to]))].join(", ")}`,
  );

  // the flag is repeatable on the command line and listed in the help and docs/commands.md
  const file = path.join(repo, "vefkit.config.json");
  write(file, JSON.stringify({ archive: { sources: config.sources.map((s) => ({ from: s.from, to: s.to, area: s.area })) } }));
  write(path.join(notes, "third.md"), "x\n");
  const out: string[] = [];
  const run = (argv: string[]) => archiveCommand.run({ argv, cwd: repo, log: (line) => out.push(line) });
  assert.equal(await run(["--only", first.area, "--only", "notes", "--dry-run"]), 0);
  assert.ok(out.some((line) => line.includes("→ notes/")) && out.some((line) => line.includes(`→ ${first.to}/`)));
  await assert.rejects(run(["--only", "nope"]), ConfigError);
  await run(["--help"]);
  assert.match(out.join("\n"), /--only <name>\s+run only the source with this "area" or "to"; repeatable/);
  assert.match(readFileSync("docs/commands.md", "utf8"), /--only <name>\s+run only the source/);
});

test(
  "a target name with pathspec characters is a plain folder name: nothing outside it is staged",
  { skip: process.platform === "win32" ? "these names are not valid on Windows" : false },
  () => {
    write(path.join(repo, "private-drafts", "draft.md"), "not part of the archive\n");
    write(path.join(repo, "root-note.md"), "not part of the archive\n");
    for (const to of ["p*", ":(top)", ":!notes", "[a-z]*"]) {
      const cfg = parseArchiveConfig({ repo, sources: [{ from: notes, to }] }, root);
      write(path.join(notes, "plan.md"), `plan for ${to}\n`);
      const result = runArchive(cfg, { index: true }, log);
      assert.equal(result.status, "committed", to);
      const committed = git("-c", "core.quotepath=false", "show", "--name-only", "--format=", "HEAD").split("\n");
      assert.ok(committed.includes(`${to}/plan.md`), to);
      assert.deepEqual(committed.filter((f) => !f.startsWith(`${to}/`) && f !== "INDEX.md"), [], to);
    }
    assert.match(git("status", "--porcelain"), /\?\? private-drafts\/\n\?\? root-note\.md/);
  },
);

test("custom message, symlinks skipped, non-ASCII names survive", () => {
  write(path.join(notes, "görüşme notları.md"), "toplantı\n");
  symlinkSync(path.join(root, "claude-exports"), path.join(notes, "link"));
  const result = runArchive(config, { message: "notes: weekly review" }, log);
  assert.equal(result.commit?.message, "notes: weekly review");
  assert.equal(git("log", "-1", "--format=%s"), "notes: weekly review");
  assert.ok(existsSync(path.join(repo, "notes/görüşme notları.md")));
  assert.equal(existsSync(path.join(repo, "notes/link")), false);
});

test(
  "a symlink to a file outside the source is skipped and never pulls the file in",
  { skip: symlinkSkip },
  () => {
    const secret = path.join(root, "vault/token.txt");
    write(secret, `token: ${FAKE_TOKEN}\n`);
    symlinkSync(secret, path.join(notes, "vault-link"));

    const result = runArchive(config, {}, log);
    assert.equal(result.status, "committed");

    const tracked = git("ls-files").split("\n");
    assert.ok(!tracked.some((f) => f.includes("vault-link")), "the link is not archived");
    for (const file of tracked) {
      assert.ok(
        !readFileSync(path.join(repo, file), "utf8").includes(FAKE_TOKEN),
        `${file} does not contain the secret behind the link`,
      );
    }
    assert.equal(existsSync(path.join(repo, "notes/vault-link")), false);
    assert.ok(lines.some((l) => l.includes("excluded, 1 symlink skipped")));
  },
);

test(
  "a symlink to a folder holding secrets is never walked",
  { skip: symlinkSkip },
  () => {
    const outside = path.join(root, "outside-secrets");
    write(path.join(outside, "id_rsa"), `token: ${FAKE_TOKEN}\n`);
    symlinkSync(outside, path.join(notes, "mount"));

    const result = runArchive(config, {}, log);
    assert.equal(result.status, "committed");
    assert.equal(existsSync(path.join(repo, "notes/mount")), false);
    assert.ok(!git("ls-files").split("\n").some((f) => f.startsWith("notes/mount")));
    assert.ok(lines.some((l) => l.includes("1 symlink skipped")));
  },
);

test(
  "a source root that is itself a symlink is not followed",
  { skip: symlinkSkip },
  () => {
    const real = path.join(root, "real-notes");
    write(path.join(real, "secret.md"), `token: ${FAKE_TOKEN}\n`);
    const link = path.join(root, "linked-notes");
    symlinkSync(real, link);

    const linked = parseArchiveConfig(
      {
        repo,
        sources: [
          { from: notes, to: "notes" },
          { from: link, to: "linked" },
        ],
        maxFileSize: "1kb",
      },
      root,
    );
    assert.equal(planArchive(linked)[1]!.missing, true, "a symlinked root is treated as absent");

    const result = runArchive(linked, {}, log);
    assert.equal(result.status, "committed");
    assert.equal(existsSync(path.join(repo, "linked")), false);
    assert.ok(!git("ls-files").split("\n").some((f) => f.startsWith("linked/")));
    assert.ok(existsSync(path.join(repo, "notes/ideas.md")), "the real source is still archived");
  },
);

test(
  "a chain of symlinks in the source is skipped at the first link",
  { skip: symlinkSkip },
  () => {
    const outside = path.join(root, "chain-target");
    write(path.join(outside, "secret.md"), `token: ${FAKE_TOKEN}\n`);
    const second = path.join(root, "chain-second");
    symlinkSync(outside, second);
    symlinkSync(second, path.join(notes, "chain-first"));

    // A symlinked root made of a chain is not followed either.
    const realRoot = path.join(root, "chain-real-root");
    write(path.join(realRoot, "leak.md"), `token: ${FAKE_TOKEN}\n`);
    const mid = path.join(root, "chain-mid");
    symlinkSync(realRoot, mid);
    const rootLink = path.join(root, "chain-root-link");
    symlinkSync(mid, rootLink);
    const chained = parseArchiveConfig(
      { repo, sources: [{ from: rootLink, to: "chainroot" }], maxFileSize: "1kb" },
      root,
    );
    assert.equal(planArchive(chained)[0]!.missing, true);

    const result = runArchive(config, {}, log);
    assert.equal(result.status, "committed");
    assert.equal(existsSync(path.join(repo, "notes/chain-first")), false);
    assert.ok(!git("ls-files").split("\n").some((f) => f.includes("chain")));
  },
);

test(
  "an archive target that is a symlink stops the run before writing or deleting outside the repo",
  { skip: symlinkSkip },
  () => {
    assert.equal(runArchive(config, {}, log).status, "committed");

    const outside = path.join(root, "outside-archive");
    write(path.join(outside, "keep.txt"), "do not touch\n");
    const target = path.join(repo, "notes");
    rmSync(target, { recursive: true });
    symlinkSync(outside, target);

    assert.throws(
      () => runArchive(config, {}, log),
      (err: Error) => err instanceof SymlinkError && err.message.includes(target),
    );

    // Mirror mode would have planned "notes/keep.txt" for deletion; nothing
    // inside the symlink target was added or removed.
    assert.deepEqual(readdirSync(outside).sort(), ["keep.txt"]);
    assert.equal(readFileSync(path.join(outside, "keep.txt"), "utf8"), "do not touch\n");
    assert.equal(git("log", "--oneline").split("\n").length, 2);
  },
);

test(
  "a symlink below an archive target is caught before any copy",
  { skip: symlinkSkip },
  () => {
    assert.equal(runArchive(config, {}, log).status, "committed");

    const outside = path.join(root, "outside-sub");
    mkdirSync(outside);
    const link = path.join(repo, "claude-sessions/nested");
    rmSync(link, { recursive: true });
    symlinkSync(outside, link);

    assert.throws(
      () => runArchive(config, {}, log),
      (err: Error) => err instanceof SymlinkError && err.message.includes(link),
    );
    assert.deepEqual(readdirSync(outside), [], "nothing was written through the link");
  },
);

test(
  "the CLI maps a destination symlink to exit code 3",
  { skip: symlinkSkip },
  async () => {
    assert.equal(runArchive(config, {}, log).status, "committed");

    const outside = path.join(root, "outside-cli");
    write(path.join(outside, "keep.txt"), "keep\n");
    const target = path.join(repo, "notes");
    rmSync(target, { recursive: true });
    symlinkSync(outside, target);

    const file = path.join(repo, "vefkit.config.json");
    write(
      file,
      JSON.stringify({
        archive: {
          repo,
          sources: [
            { from: sessions, to: "claude-sessions", area: "claude" },
            { from: notes, to: "notes" },
          ],
          maxFileSize: "1kb",
        },
      }),
    );

    const originalError = console.error;
    const originalLog = console.log;
    const errors: string[] = [];
    console.error = (...args: unknown[]) => errors.push(args.map(String).join(" "));
    console.log = () => {};
    let code: number;
    try {
      code = await main(["archive", "--config", file]);
    } finally {
      console.error = originalError;
      console.log = originalLog;
    }

    assert.equal(code, 3);
    assert.ok(errors.some((e) => e.includes(target) && e.includes("symlink")), errors.join("\n"));
    assert.deepEqual(readdirSync(outside).sort(), ["keep.txt"]);
  },
);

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

test("formatSkippedSummary groups reasons, most common first, and collapses the rest", () => {
  const entry = (reason: string) => ({ rel: "file", reason });
  assert.equal(
    formatSkippedSummary([
      entry("excluded by *.mp4"),
      entry("excluded by *.jsonl"),
      entry("excluded by *.jsonl"),
      entry("larger than 10.0 MB (12.0 MB)"),
      entry("larger than 10.0 MB (20.0 MB)"),
      entry("symlink"),
    ]),
    "    excluded: 2 by *.jsonl, 2 larger than 10.0 MB, 1 by *.mp4, 1 symlink",
  );
  assert.equal(
    formatSkippedSummary([
      entry("excluded by b"),
      entry("excluded by b"),
      entry("excluded by a"),
      entry("excluded by a"),
      entry("excluded by c"),
      entry("symlink"),
      entry("larger than 1 KB (2.0 KB)"),
    ]),
    "    excluded: 2 by a, 2 by b, 1 by c, 1 larger than 1 KB, … 1 more reason",
  );
});

test("formatSkippedSummary shows protected as its own reason", () => {
  assert.equal(
    formatSkippedSummary([
      { rel: "a.pem", reason: "protected (*.pem)" },
      { rel: "b.pem", reason: "protected (*.pem)" },
      { rel: ".env", reason: "protected (.env)" },
    ]),
    "    excluded: 2 protected (*.pem), 1 protected (.env)",
  );
});

test("the skipped summary is printed by default; --verbose keeps the detailed list", () => {
  runArchive(config, {}, log);
  const summaries = lines.filter((l) => l.startsWith("    excluded: "));
  assert.equal(summaries.length, 1);
  assert.match(summaries[0]!, /1 by \*\.jsonl/);
  assert.match(summaries[0]!, /… 1 more reason$/);

  lines = [];
  runArchive(config, { verbose: true }, log);
  assert.equal(lines.filter((l) => l.startsWith("    excluded: ")).length, 0);
  assert.ok(lines.some((l) => l.includes("(excluded by *.jsonl)")));
});

test("when no source folder exists the run stops with a config error that says what to edit", () => {
  const gone = [path.join(root, "gone-one"), path.join(root, "gone-two")];
  const empty = parseArchiveConfig(
    { repo, sources: [{ from: gone[0], to: "one" }, { from: gone[1], to: "two" }] },
    root,
  );
  const configFile = path.join(root, "vefkit.config.json");
  const head = git("rev-parse", "HEAD");

  assert.throws(
    () => runArchive(empty, { configFile }, log),
    (err: Error) => {
      assert.ok(err instanceof ConfigError);
      assert.ok(err.message.includes(configFile));
      for (const folder of gone) assert.equal(err.message.split(folder).length, 2);
      assert.match(err.message, /edit "archive\.sources"/);
      assert.doesNotMatch(err.message, /starter config/);
      return true;
    },
  );
  // the folders are listed once, in the error, not a second time as skipped plan lines
  assert.deepEqual(lines, []);
  assert.equal(git("rev-parse", "HEAD"), head);
  assert.equal(git("status", "--porcelain"), "");
});

test("the all-missing check runs before any git command", () => {
  const notARepo = mkdtempSync(path.join(tmpdir(), "vefkit-norepo-"));
  const empty = parseArchiveConfig({ repo: notARepo, sources: [{ from: path.join(root, "gone"), to: "one" }] }, root);
  assert.throws(() => runArchive(empty, {}, log), ConfigError);
});

test("an unedited starter config is called out, and the command exits through ConfigError", async () => {
  const home = path.join(root, "home");
  const starter = parseArchiveConfig(STARTER_CONFIG.archive, repo, home);
  assert.equal(isStarterSources(starter.sources, home), true);
  assert.equal(isStarterSources(config.sources, home), false);
  assert.throws(
    () => runArchive(starter, { starterConfig: true }, log),
    /this looks like the unedited starter config from "vefkit init"/,
  );

  // through the command, with a config whose folders do not exist: cli.ts maps ConfigError to exit code 2
  const file = path.join(repo, "vefkit.config.json");
  write(file, JSON.stringify({ archive: { repo: ".", sources: [{ from: path.join(root, "gone"), to: "one" }] } }));
  await assert.rejects(
    archiveCommand.run({ argv: ["--dry-run"], cwd: repo, log }),
    (err: Error) => err instanceof ConfigError && err.message.includes(file),
  );
});

const gitIn = (dir: string, ...args: string[]) =>
  execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();

/** Two local clones of a bare repo: a second machine, with no network involved. */
function twoClones() {
  const bare = path.join(root, "shared.git");
  execFileSync("git", ["init", "--bare", "-q", "-b", "main", bare], { cwd: root });
  const seed = path.join(root, "seed");
  execFileSync("git", ["clone", "-q", bare, seed], { cwd: root, stdio: ["ignore", "pipe", "ignore"] });
  write(path.join(seed, "README.md"), "archive\n");
  gitIn(seed, "add", "README.md");
  gitIn(seed, "commit", "-q", "-m", "init");
  gitIn(seed, "push", "-q", "-u", "origin", "HEAD");
  const a = path.join(root, "machine-a");
  const b = path.join(root, "machine-b");
  execFileSync("git", ["clone", "-q", bare, a], { cwd: root });
  execFileSync("git", ["clone", "-q", bare, b], { cwd: root });
  return { bare, a, b };
}

function machine(repo: string, name: string, mirror = false) {
  const from = path.join(root, `source-${name}`);
  mkdirSync(from, { recursive: true });
  const config = parseArchiveConfig({ repo, sources: [{ from, to: "notes" }], mirror }, root);
  return { from, config };
}

/** A file both machines changed, so the second machine's rebase stops on a conflict. */
function conflictSetup() {
  const { a, b } = twoClones();
  const ma = machine(a, "a");
  const mb = machine(b, "b");
  write(path.join(ma.from, "shared.md"), "base\nfrom A\n");
  runArchive(ma.config, { push: true }, log);
  write(path.join(mb.from, "shared.md"), "base\nfrom B\n");
  runArchive(mb.config, {}, log);
  const head = gitIn(b, "rev-parse", "HEAD");
  write(path.join(ma.from, "shared.md"), "base\nfrom A again\n");
  runArchive(ma.config, { push: true }, log);
  return { b, mb, head };
}

test("archive --help lists --pull", async () => {
  const help: string[] = [];
  const code = await archiveCommand.run({ argv: ["--help"], cwd: repo, log: (line) => help.push(line) });
  assert.equal(code, 0);
  assert.match(help.join("\n"), /--pull\s+run "git pull --rebase" before planning/);
});

test("archive --quiet is listed in the help and docs/commands.md, and refuses --verbose", async () => {
  const help: string[] = [];
  await archiveCommand.run({ argv: ["--help"], cwd: repo, log: (line) => help.push(line) });
  assert.match(help.join("\n"), /-q, --quiet\s+print only the commit and push lines/);
  assert.match(readFileSync("docs/commands.md", "utf8"), /-q, --quiet\s+print only the commit and push lines/);
  await assert.rejects(
    archiveCommand.run({ argv: ["--quiet", "--verbose"], cwd: repo, log }),
    (err: Error) => err instanceof ConfigError && /--quiet cannot be used with --verbose/.test(err.message),
  );
});

test("no pull happens without the flag", () => {
  const { a, b } = twoClones();
  const m = machine(a, "a");
  write(path.join(m.from, "from-a.md"), "from A\n");
  lines = [];
  assert.equal(runArchive(m.config, { push: true }, log).status, "committed");
  assert.equal(existsSync(path.join(b, "notes", "from-a.md")), false, "B was not pulled");
  assert.doesNotMatch(lines.join("\n"), /git pull/);
});

test("--dry-run --pull says it would pull and does not", () => {
  const { a, b } = twoClones();
  const ma = machine(a, "a");
  const mb = machine(b, "b");
  write(path.join(ma.from, "from-a.md"), "from A\n");
  runArchive(ma.config, { push: true }, log);
  write(path.join(mb.from, "local.md"), "local\n");

  lines = [];
  const result = runArchive(mb.config, { pull: true, dryRun: true }, log);
  assert.equal(result.status, "dry-run");
  assert.match(lines.join("\n"), /would run git pull --rebase/);
  assert.doesNotMatch(lines.join("\n"), /✓ pulled/);
  assert.equal(existsSync(path.join(b, "notes", "from-a.md")), false);
  assert.equal(gitIn(b, "rev-parse", "HEAD"), gitIn(b, "rev-parse", "origin/main"));
});

test("--pull says when the repo has no upstream and still commits", () => {
  const { b } = twoClones();
  gitIn(b, "branch", "--unset-upstream");
  const m = machine(b, "b");
  write(path.join(m.from, "local.md"), "local\n");
  lines = [];
  const result = runArchive(m.config, { pull: true }, log);
  assert.equal(result.status, "committed");
  assert.match(lines.join("\n"), /no upstream; skipping git pull --rebase/);
  assert.ok(existsSync(path.join(b, "notes", "local.md")));
});

test("two clones: --pull brings the other machine's commit in and --push is not rejected", () => {
  const { bare, a, b } = twoClones();
  const ma = machine(a, "a");
  const mb = machine(b, "b");
  write(path.join(ma.from, "from-a.md"), "from A\n");
  write(path.join(mb.from, "from-b.md"), "from B\n");

  assert.equal(runArchive(ma.config, { push: true }, log).status, "committed");
  const commitA = gitIn(a, "rev-parse", "HEAD");
  assert.equal(existsSync(path.join(b, "notes", "from-a.md")), false, "not present before the pull");

  lines = [];
  const result = runArchive(mb.config, { pull: true, push: true }, log);
  assert.equal(result.status, "committed");
  assert.equal(result.pushed, true);
  assert.match(lines.join("\n"), /✓ pulled in/);
  assert.ok(existsSync(path.join(b, "notes", "from-a.md")), "A's file arrived via the pull and survived");
  assert.ok(existsSync(path.join(b, "notes", "from-b.md")));
  assert.equal(gitIn(b, "status", "--porcelain"), "");
  gitIn(b, "merge-base", "--is-ancestor", commitA, "HEAD"); // throws when A's commit was not rebased on
  assert.equal(gitIn(b, "rev-parse", "HEAD"), gitIn(bare, "rev-parse", "HEAD"), "B pushed to the bare repo");
  assert.equal(gitIn(bare, "rev-list", "--count", "HEAD"), "3"); // init + A + B
});

test("--pull refuses uncommitted changes in the target folders and changes nothing", () => {
  const { b } = twoClones();
  const m = machine(b, "b");
  write(path.join(b, "notes", "tracked.md"), "tracked\n");
  gitIn(b, "add", "notes/tracked.md");
  gitIn(b, "commit", "-q", "-m", "add tracked");
  const head = gitIn(b, "rev-parse", "HEAD");
  write(path.join(b, "notes", "tracked.md"), "changed by hand\n");
  gitIn(b, "add", "notes/tracked.md"); // staged
  write(path.join(b, "notes", "by-hand.md"), "untracked\n");

  assert.throws(
    () => runArchive(m.config, { pull: true }, log),
    (err: Error) => {
      assert.ok(err instanceof GitError);
      assert.match(err.message, /uncommitted changes/);
      assert.ok(err.message.includes(b), "names the repo");
      assert.match(err.message, /commit or stash them/);
      return true;
    },
  );
  assert.equal(gitIn(b, "rev-parse", "HEAD"), head);
  const status = gitIn(b, "status", "--porcelain");
  assert.match(status, /M  notes\/tracked\.md/);
  assert.match(status, /\?\? notes\/by-hand\.md/);
});

test("--pull ignores uncommitted changes outside the target folders", () => {
  const { a, b } = twoClones();
  const ma = machine(a, "a");
  const mb = machine(b, "b");
  write(path.join(ma.from, "from-a.md"), "from A\n");
  runArchive(ma.config, { push: true }, log);
  write(path.join(b, "scratch.txt"), "work in progress\n");
  write(path.join(mb.from, "local.md"), "local\n");

  lines = [];
  const result = runArchive(mb.config, { pull: true }, log);
  assert.equal(result.status, "committed");
  assert.ok(existsSync(path.join(b, "notes", "from-a.md")));
  assert.equal(existsSync(path.join(b, "scratch.txt")), true, "unrelated work is left alone");
});

test("--pull with mirror mode plans the other machine's file for removal", () => {
  const { a, b } = twoClones();
  const ma = machine(a, "a", true);
  const mb = machine(b, "b", true);
  write(path.join(ma.from, "from-a.md"), "from A\n");
  write(path.join(mb.from, "from-b.md"), "from B\n");
  runArchive(ma.config, { push: true }, log);

  lines = [];
  const result = runArchive(mb.config, { pull: true }, log);
  assert.equal(result.status, "committed");
  assert.ok(result.plans.some((p) => p.remove.includes("notes/from-a.md")));
  assert.equal(existsSync(path.join(b, "notes", "from-a.md")), false, "mirror removed A's file");
  assert.match(lines.join("\n"), /"mirror": true removes files that exist only on the other machine/);
});

test("a rebase conflict is aborted, leaves the repo as it was and exits 3", () => {
  const { b, mb, head } = conflictSetup();
  assert.throws(() => runArchive(mb.config, { pull: true }, log), GitError);
  assert.equal(gitIn(b, "rev-parse", "HEAD"), head);
  assert.equal(gitIn(b, "status", "--porcelain"), "");
  assert.equal(existsSync(path.join(b, ".git", "rebase-merge")), false);
  assert.equal(existsSync(path.join(b, ".git", "rebase-apply")), false);
});

test("a conflicted --pull exits 3 through the CLI, naming the repo", () => {
  const { b, mb, head } = conflictSetup();
  const file = path.join(b, "vefkit.config.json");
  write(file, JSON.stringify({ archive: { repo: ".", sources: [{ from: mb.from, to: "notes" }], mirror: false } }));
  const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
  const result = spawnSync(process.execPath, [cli, "archive", "--pull"], { cwd: b, encoding: "utf8" });
  assert.equal(result.status, 3, result.stderr);
  assert.match(result.stderr, /git pull --rebase failed/);
  assert.match(result.stderr, /Resolve or stash your local changes/);
  assert.ok(result.stderr.includes(b), "names the repo");
  assert.equal(gitIn(b, "rev-parse", "HEAD"), head);
  assert.equal(gitIn(b, "status", "--porcelain", "--", "notes"), "", "no conflict left in the target");
  assert.equal(existsSync(path.join(b, ".git", "rebase-merge")), false);
  assert.equal(existsSync(path.join(b, ".git", "rebase-apply")), false);
});

// --- archive lock (#109) ---

const lockFile = () => path.join(repo, ".git", "vefkit.lock");
const holdLock = (info: { pid: number; host?: string; started?: string }) =>
  writeFileSync(
    lockFile(),
    JSON.stringify({ host: hostname(), started: "2026-12-20T14:02:00.000Z", ...info }) + "\n",
  );
const deadPid = () => spawnSync(process.execPath, ["-e", ""]).pid as number;

test("two runs: a live lock in this repo blocks the second run and is left alone", () => {
  holdLock({ pid: process.pid });
  assert.throws(
    () => runArchive(config, {}, log),
    (err: unknown) =>
      err instanceof LockError &&
      err.message ===
        `another vefkit archive is running in this repo (pid ${process.pid}, started 2026-12-20T14:02:00.000Z); if none is, remove the lock file ${lockFile()}`,
  );
  assert.ok(existsSync(lockFile()), "the blocked run must not remove the other run's lock");
  assert.equal(git("rev-list", "--count", "HEAD"), "1", "the blocked run commits nothing");
});

test("a blocked run from the command exits as a git or file error (3), not a usage error", async () => {
  holdLock({ pid: process.pid });
  const cfgFile = path.join(root, "vefkit.config.json");
  writeFileSync(cfgFile, JSON.stringify({ archive: { repo, sources: [{ from: notes, to: "notes" }] } }));
  await assert.rejects(
    archiveCommand.run({ argv: ["-c", cfgFile], cwd: root, log }),
    (err: unknown) => err instanceof LockError && !(err instanceof ConfigError),
  );
});

test("a stale lock (dead pid) is reported in one line, replaced, and removed after the run", () => {
  holdLock({ pid: deadPid() });
  const result = runArchive(config, {}, log);
  assert.equal(result.status, "committed");
  assert.ok(lines.some((l) => l.startsWith("! removing stale archive lock: pid")));
  assert.ok(!existsSync(lockFile()));
});

test("a lock older than a day is replaced even when its pid is alive", () => {
  const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
  holdLock({ pid: process.pid });
  utimesSync(lockFile(), old, old);
  const result = runArchive(config, {}, log);
  assert.equal(result.status, "committed");
  assert.ok(!existsSync(lockFile()));
});

test("a lock from another host blocks while it is young (its pid cannot be checked here)", () => {
  holdLock({ pid: 1, host: "some-other-machine" });
  assert.throws(() => runArchive(config, {}, log), LockError);
  assert.ok(existsSync(lockFile()));
});

test("the lock is released after a successful run", () => {
  assert.equal(runArchive(config, {}, log).status, "committed");
  assert.ok(!existsSync(lockFile()));
});

test("the lock is released after a blocked scan", () => {
  write(path.join(notes, "deploy.md"), `token: ${FAKE_TOKEN}\n`);
  assert.equal(runArchive(config, {}, log).status, "blocked");
  assert.ok(!existsSync(lockFile()));
});

test("the lock is released when the run throws", () => {
  assert.throws(
    () =>
      runArchive(config, {
        beforeCopy: () => {
          throw new Error("disk full");
        },
      }, log),
    /disk full/,
  );
  assert.ok(!existsSync(lockFile()));
});

const takeoverFile = () => path.join(repo, ".git", "vefkit.lock.takeover");
const holdTakeover = (pid: number, ageMs = 0) => {
  writeFileSync(takeoverFile(), JSON.stringify({ pid, host: hostname(), started: "2026-12-22T21:00:00.000Z" }) + "\n");
  const t = new Date(Date.now() - ageMs);
  utimesSync(takeoverFile(), t, t);
};

test("a takeover in progress stops a second run from taking over the stale lock", () => {
  const stale = JSON.stringify({ pid: deadPid(), host: hostname(), started: "2026-12-20T14:02:00.000Z" }) + "\n";
  writeFileSync(lockFile(), stale);
  holdTakeover(process.pid);
  assert.throws(() => runArchive(config, {}, log), LockError);
  assert.equal(readFileSync(lockFile(), "utf8"), stale, "the stale lock is left as it was");
  assert.ok(existsSync(takeoverFile()), "the run that holds the takeover keeps it");
});

test("a takeover file left by a crash for over ten seconds is removed, and the run takes over", () => {
  holdLock({ pid: deadPid() });
  holdTakeover(deadPid(), 60 * 1000);
  const result = runArchive(config, {}, log);
  assert.equal(result.status, "committed");
  assert.ok(!existsSync(takeoverFile()));
  assert.ok(!existsSync(lockFile()));
});

test("three runs in turn over one stale lock: one holds it, the others are blocked", () => {
  holdLock({ pid: deadPid() });
  const first = acquireLock(repo, log);
  assert.throws(() => acquireLock(repo, log), LockError);
  assert.throws(() => acquireLock(repo, log), LockError);
  assert.equal(JSON.parse(readFileSync(lockFile(), "utf8")).pid, process.pid);
  first.release();
  assert.ok(!existsSync(lockFile()));
  assert.ok(!existsSync(takeoverFile()));
});

test("dry run takes no lock and works while another run holds it", () => {
  holdLock({ pid: process.pid });
  const result = runArchive(config, { dryRun: true }, log);
  assert.equal(result.status, "dry-run");
  assert.ok(existsSync(lockFile()));
});

test("a repo that is a git worktree keeps its lock in the worktree's own git directory", () => {
  const wt = path.join(root, "archive-wt");
  git("worktree", "add", "-q", "-b", "wt-branch", wt);
  const wtConfig = { ...config, repo: wt };
  assert.equal(runArchive(wtConfig, {}, log).status, "committed");
  const gitdir = execFileSync("git", ["rev-parse", "--git-dir"], { cwd: wt, encoding: "utf8" }).trim();
  assert.ok(path.resolve(wt, gitdir).includes(path.join(".git", "worktrees")));
  assert.ok(!existsSync(path.join(path.resolve(wt, gitdir), "vefkit.lock")));
});

test("--push with no remote stops before pushing and says what to type; the commit stays", () => {
  assert.throws(() => runArchive(config, { push: true }, log), /no remote is configured\. Add one with: git remote add origin <url>\. Any commit from this run is saved locally/);
  assert.notEqual(git("log", "-1", "--format=%s"), "init", "the archive commit was made before the push check");
});

test("--push on a branch with no upstream names the real branch in the hint", () => {
  const bare = path.join(root, "remote.git");
  execFileSync("git", ["init", "-q", "--bare", bare]);
  git("remote", "add", "origin", bare);
  assert.throws(() => runArchive(config, { push: true }, log), /the current branch has no upstream\. Run once: git push -u origin main\./);
  assert.notEqual(git("log", "-1", "--format=%s"), "init", "the archive commit stays local");
  assert.throws(() => git("rev-parse", "--verify", "-q", "@{u}"), "vefkit did not set an upstream");
});

test("--push with one remote named otherwise names that remote in the upstream hint", () => {
  const bare = path.join(root, "fork.git");
  execFileSync("git", ["init", "-q", "--bare", bare]);
  git("remote", "add", "fork", bare);
  assert.throws(() => runArchive(config, { push: true }, log), /git push -u fork main\./);
});

test("--push with push.autoSetupRemote succeeds without an upstream set by hand", () => {
  const bare = path.join(root, "auto.git");
  execFileSync("git", ["init", "-q", "--bare", bare]);
  git("remote", "add", "origin", bare);
  git("config", "push.autoSetupRemote", "true");
  assert.doesNotThrow(() => runArchive(config, { push: true }, log));
});

// --- #171: approved Claude commands are checked before the archive commits --

test("an approved command with an inline credential blocks the archive by key path", () => {
  write(
    path.join(sessions, ".claude", "settings.local.json"),
    JSON.stringify({
      permissions: {
        allow: ['Bash(curl -H "Authorization: Basic EXAMPLEEXAMPLEEXAMPLE" https://example.invalid)'],
      },
    }),
  );

  lines = [];
  const result = runArchive(config, { dryRun: true }, log);
  const out = lines.join("\n");
  assert.equal(result.status, "blocked");
  assert.match(out, /permissions\.allow\[0\]: .*\[claude-permission-allow\]/);
  assert.ok(out.includes("claude-sessions/.claude/settings.local.json"));
  assert.ok(!out.includes("EXAMPLEEXAMPLEEXAMPLE"), "the credential is never printed");
  assert.ok(!out.includes("Authorization: Basic"), "the approved command is never printed");
});

test("a Bearer token already reported by bearer-token is not reported twice in an archive", () => {
  const token = "Zq8Kp3Wx9Lm2Vb7Nc4Td5Yh6";
  write(
    path.join(sessions, ".claude", "settings.local.json"),
    JSON.stringify({
      permissions: { allow: [`Bash(curl -H "Authorization: Bearer ${token}" https://example.invalid)`] },
    }),
  );

  lines = [];
  const result = runArchive(config, { dryRun: true }, log);
  assert.equal(result.status, "blocked");
  assert.equal(result.secrets.reduce((n, f) => n + f.findings.length, 0), 1, "exactly one finding");
  assert.deepEqual(result.secrets[0]!.findings.map((f) => f.rule), ["bearer-token"]);
});

test("an excluded Claude settings file does not block the archive", () => {
  write(
    path.join(sessions, ".claude", "settings.local.json"),
    JSON.stringify({
      permissions: {
        allow: ['Bash(curl -H "Authorization: Basic EXAMPLEEXAMPLEEXAMPLE" https://example.invalid)'],
      },
    }),
  );

  const excluded = parseArchiveConfig(
    { repo, sources: config.sources.map((s) => ({ from: s.from, to: s.to, area: s.area })), exclude: [".claude/**"], maxFileSize: "1kb" },
    root,
  );
  lines = [];
  assert.equal(runArchive(excluded, { dryRun: true }, log).status, "dry-run");
});

test("a clean Claude settings file does not block the archive", () => {
  write(
    path.join(sessions, ".claude", "settings.json"),
    JSON.stringify({ permissions: { allow: ["Bash(git status)"] } }),
  );

  lines = [];
  assert.equal(runArchive(config, { dryRun: true }, log).status, "dry-run");
});

test("environment-variable references and vefkit-allow entries do not block the archive", () => {
  write(
    path.join(sessions, ".claude", "settings.local.json"),
    JSON.stringify({
      permissions: {
        allow: [
          'Bash(curl -H "Authorization: Bearer $GITHUB_TOKEN" https://example.invalid)',
          'Bash(curl -H "Authorization: Bearer ${TOKEN}" https://example.invalid)',
          'Bash(curl -H "Authorization: Basic <YOUR_TOKEN>" https://example.invalid)',
          'Bash(curl -H "Authorization: Bearer EXAMPLEEXAMPLEEXAMPLE" https://example.invalid) # vefkit-allow',
        ],
      },
    }),
  );

  lines = [];
  assert.equal(runArchive(config, { dryRun: true }, log).status, "dry-run");
});

test("a file that became a folder in the source, and the way back, is archived", () => {
  write(path.join(notes, "todo"), "file\n");
  runArchive(config, {}, log);
  rmSync(path.join(notes, "todo"));
  write(path.join(notes, "todo/list.md"), "folder\n");
  assert.equal(runArchive(config, {}, log).status, "committed");
  assert.deepEqual(git("ls-files", "notes").split("\n"), ["notes/ideas.md", "notes/todo/list.md"]);

  rmSync(path.join(notes, "todo"), { recursive: true });
  write(path.join(notes, "todo"), "file again\n");
  assert.equal(runArchive(config, {}, log).status, "committed");
  assert.deepEqual(git("ls-files", "notes").split("\n"), ["notes/ideas.md", "notes/todo"]);
  assert.equal(git("status", "--porcelain"), "");
});

test("a file that became a folder is archived with mirror: false too", () => {
  const keep = { ...config, mirror: false };
  write(path.join(notes, "todo"), "file\n");
  runArchive(keep, {}, log);
  rmSync(path.join(notes, "todo"));
  write(path.join(notes, "todo/list.md"), "folder\n");
  assert.equal(runArchive(keep, {}, log).status, "committed");
  assert.deepEqual(git("ls-files", "notes").split("\n"), ["notes/ideas.md", "notes/todo/list.md"]);
});

test("a name that changes only in case keeps its content in the archive", () => {
  write(path.join(notes, "Drafts/plan.md"), "plan\n");
  runArchive(config, {}, log);
  rmSync(path.join(notes, "ideas.md"));
  write(path.join(notes, "Ideas.md"), "ideas\n");
  rmSync(path.join(notes, "Drafts"), { recursive: true });
  write(path.join(notes, "drafts/plan.md"), "plan\n");

  // on a file system that ignores case the old name used to be deleted, and the file with it
  assert.equal(runArchive(config, {}, log).status, "committed");
  assert.deepEqual(git("ls-tree", "-r", "--name-only", "HEAD", "notes").split("\n"), ["notes/Ideas.md", "notes/drafts/plan.md"]);
  assert.equal(readFileSync(path.join(repo, "notes/Ideas.md"), "utf8"), "ideas\n");
  assert.equal(git("status", "--porcelain"), "");
  assert.equal(runArchive(config, {}, log).status, "no-changes");
});

test("files staged by hand outside the archive folders stay out of the commit", () => {
  write(path.join(repo, "mine.txt"), "mine\n");
  git("add", "mine.txt");
  assert.equal(runArchive(config, {}, log).status, "committed");
  assert.equal(git("diff", "--cached", "--name-only"), "mine.txt");
});

test("an archive commit never concludes a merge that is in progress", () => {
  runArchive(config, {}, log);
  git("checkout", "-q", "-b", "other");
  git("commit", "-q", "--allow-empty", "-m", "other");
  git("checkout", "-q", "main");
  git("merge", "-q", "--no-ff", "--no-commit", "other");
  write(path.join(notes, "new.md"), "new\n");
  assert.throws(() => runArchive(config, {}, log), GitError);
  assert.ok(existsSync(path.join(repo, ".git/MERGE_HEAD")));
});

test("files that a .gitignore keeps out of the commit are named, also with --quiet", () => {
  write(path.join(repo, ".gitignore"), "*.log\n");
  write(path.join(notes, "run.log"), "log\n");
  for (const quiet of [false, true]) {
    lines = [];
    runArchive(config, { quiet }, log);
    const text = lines.join("\n");
    assert.match(text, /! 1 file copied but not committed, because a \.gitignore rule matches:\n    ! notes\/run\.log/);
  }
});

test("an archive in a folder of a larger repo uses paths relative to that folder", () => {
  const inner = path.join(repo, "inner");
  mkdirSync(inner);
  write(path.join(notes, "sample.md"), `token ${FAKE_TOKEN}\n`);
  const nested = parseArchiveConfig({ repo: inner, sources: [{ from: notes, to: "notes" }], allowSecrets: ["sample.md"] }, root);
  const result = runArchive(nested, {}, log);
  assert.equal(result.status, "committed");
  assert.equal(result.commit?.message, "notes: sync 2 files (+2 ~0 -0)");
  assert.deepEqual(git("ls-files", "inner").split("\n"), ["inner/notes/ideas.md", "inner/notes/sample.md"]);
});

test(
  "walkSource: a file in a folder that cannot be entered is named in the error, or reported and passed over",
  { skip: process.platform === "win32" || process.getuid?.() === 0 ? "needs mode bits that apply to this user" : false },
  () => {
    const folder = path.join(root, "walk-closed");
    write(path.join(folder, "open/a.md"), "a\n");
    write(path.join(folder, "closed/b.md"), "b\n");
    const closed = path.join(folder, "closed");
    chmodSync(closed, 0o644);
    try {
      const matcher = createExcludeMatcher([], []);
      // archive passes no handler: it stops, and the message says which path and why
      assert.throws(
        () => walkSource(folder, matcher, 1024 * 1024, () => {}, []),
        (err: NodeJS.ErrnoException) => {
          assert.equal(err.code, "EACCES");
          assert.ok(err.message.startsWith(`cannot read ${path.join(closed, "b.md")} (EACCES): this user is not allowed in`), err.message);
          assert.doesNotMatch(err.message, /lstat/);
          return true;
        },
      );
      // scan and lint pass one: the file is reported and the walk goes on
      const kept: string[] = [];
      const reported: string[] = [];
      walkSource(folder, matcher, 1024 * 1024, (rel) => kept.push(rel), [], (rel, err, kind) => reported.push(`${kind} ${rel} ${err.code}`));
      assert.deepEqual(kept, ["open/a.md"]);
      assert.deepEqual(reported, ["file closed/b.md EACCES"]);
    } finally {
      chmodSync(closed, 0o755);
    }
  },
);
