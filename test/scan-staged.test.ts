import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { scanCommand } from "../src/commands/scan.js";
import { ConfigError } from "../src/config.js";

// assembled at runtime so no token-shaped string sits in the repository
const FAKE_TOKEN = "ghp" + "_" + "aB3dE6gH9".repeat(4);
const LEAK = `one\ntoken: ${FAKE_TOKEN}\n`;

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function repo(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "vefkit-staged-"));
  git(dir, "init", "-q");
  git(dir, "config", "core.autocrlf", "false");
  return dir;
}

function write(dir: string, rel: string, content: string | Uint8Array): void {
  mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  writeFileSync(path.join(dir, rel), content);
}

function commitAll(dir: string): void {
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "x");
}

async function run(cwd: string, ...argv: string[]): Promise<{ code: number; out: string }> {
  const lines: string[] = [];
  const code = await scanCommand.run({ argv: ["--staged", ...argv], cwd, log: (line) => lines.push(line) });
  return { code, out: lines.join("\n").replaceAll("\\", "/") };
}

async function files(cwd: string, ...argv: string[]): Promise<string[]> {
  const doc = JSON.parse((await run(cwd, "--format", "json", ...argv)).out) as { secrets: { file: string }[] };
  return [...new Set(doc.secrets.map((f) => f.file))].sort();
}

test("a secret that is staged and already removed from the file is found, before the first commit too", async () => {
  const dir = repo();
  write(dir, "a.md", LEAK);
  git(dir, "add", "a.md");
  write(dir, "a.md", "ok\n");
  const { code, out } = await run(dir);
  assert.equal(code, 1);
  assert.match(out, /^ {2}a\.md\n {4}line 2, col \d+: .*\[github-token\]/m);
  assert.ok(!out.includes(FAKE_TOKEN));
  // the file itself is gone: still what the commit records
  rmSync(path.join(dir, "a.md"));
  assert.equal((await run(dir)).code, 1);
});

test("a secret that is only in the working tree is not reported", async () => {
  const dir = repo();
  write(dir, "a.md", "ok\n");
  git(dir, "add", "a.md");
  write(dir, "a.md", LEAK);
  write(dir, "untracked.md", LEAK);
  const { code, out } = await run(dir);
  assert.equal(code, 0);
  assert.equal(out, "✓ Secret scan: clean. 1 file scanned, 0 skipped.");
});

test("unusual names work, deleted files are skipped and a renamed file has its new name", async () => {
  const dir = repo();
  write(dir, "old.md", LEAK);
  write(dir, "deleted.md", LEAK);
  write(dir, "untouched.md", LEAK);
  commitAll(dir);
  renameSync(path.join(dir, "old.md"), path.join(dir, "new.md"));
  rmSync(path.join(dir, "deleted.md"));
  for (const name of ["with space.md", "çay.md", "-dash.md", "[a].md"]) write(dir, name, LEAK);
  git(dir, "add", "-A");
  assert.deepEqual(await files(dir), ["-dash.md", "[a].md", "new.md", "with space.md", "çay.md"].sort());
});

test("from a subfolder the whole repo is checked, whatever diff.relative says", async () => {
  const dir = repo();
  git(dir, "config", "diff.relative", "true");
  write(dir, "top.md", LEAK);
  write(dir, "sub/in.md", LEAK);
  git(dir, "add", "-A");
  assert.deepEqual(await files(dir), ["sub/in.md", "top.md"]);
  const sub = path.join(dir, "sub");
  assert.deepEqual(await files(sub), ["../top.md", "in.md"]);
  // a baseline is committed, so it must not hold a path of this machine
  await run(sub, "--write-baseline");
  const doc = JSON.parse(readFileSync(path.join(sub, ".vefkit-baseline.json"), "utf8")) as { findings: { path: string }[] };
  assert.deepEqual(doc.findings.map((f) => f.path), ["../top.md", "in.md"]);
  assert.equal((await run(sub)).code, 0);
});

test("nothing staged, or only a deletion, exits 0 and says so", async () => {
  const dir = repo();
  write(dir, "a.md", LEAK);
  const message = /nothing to check, no added or changed file is staged/;
  let result = await run(dir);
  assert.equal(result.code, 0);
  assert.match(result.out, message);
  commitAll(dir);
  git(dir, "rm", "-q", "a.md");
  result = await run(dir);
  assert.equal(result.code, 0);
  assert.match(result.out, message);
  assert.deepEqual(await files(dir), []);
});

test("outside a git repo, or with a path, --staged is a usage error", async () => {
  const outside = mkdtempSync(path.join(tmpdir(), "vefkit-staged-"));
  await assert.rejects(run(outside), (err: unknown) => err instanceof ConfigError && /needs a git repository/.test(err.message));
  const dir = repo();
  await assert.rejects(run(path.join(dir, ".git")), ConfigError);
  for (const extra of ["a.md", "-", "--as-archive", "--gitignore"]) {
    await assert.rejects(run(dir, extra), (err: unknown) => err instanceof ConfigError && /cannot be combined/.test(err.message), extra);
  }
});

test("size limit, gzip, vefkit-allow and SARIF behave as for files", async () => {
  const dir = repo();
  write(dir, "big.txt", LEAK + "x".repeat(10 * 1024 * 1024));
  write(dir, "ok.md", `token: ${FAKE_TOKEN} vefkit-allow\n`);
  git(dir, "add", "-A");
  const big = await run(dir);
  assert.equal(big.code, 0);
  assert.match(big.out, /1 path not checked/);
  assert.match(big.out, /big\.txt {2}\(larger than /);
  write(dir, "log.gz", gzipSync(LEAK));
  git(dir, "add", "log.gz");
  assert.deepEqual(await files(dir), ["log.gz"]);
  const sarif = await run(dir, "--format", "sarif");
  assert.equal(sarif.code, 1);
  assert.match(sarif.out, /"uri": "log\.gz"/);
});

test("the baseline hides staged findings, and a partial write keeps the other entries", async () => {
  const dir = repo();
  write(dir, "a.md", LEAK);
  git(dir, "add", "a.md");
  await run(dir, "--write-baseline");
  const hidden = await run(dir);
  assert.equal(hidden.code, 0);
  assert.match(hidden.out, /1 finding suppressed by baseline/);
  commitAll(dir);
  // a.md is not staged any more, so it is neither resolved nor dropped
  write(dir, "b.md", LEAK);
  git(dir, "add", "b.md");
  const next = await run(dir);
  assert.equal(next.code, 1);
  assert.doesNotMatch(next.out, /Resolved/);
  await run(dir, "--write-baseline");
  const doc = JSON.parse(readFileSync(path.join(dir, ".vefkit-baseline.json"), "utf8")) as { findings: { path: string }[] };
  assert.deepEqual(doc.findings.map((f) => f.path), ["a.md", "b.md"]);
});

test("the permission entries of a staged Claude settings file are checked, in a subfolder too", async () => {
  const dir = repo();
  const settings = JSON.stringify({ permissions: { allow: ["Bash(ls)", `Bash(curl -H 'Authorization: Basic ${"dXNlcjpw"}')`] } });
  write(dir, ".claude/settings.json", settings);
  write(dir, "pkg/.claude/settings.local.json", settings);
  git(dir, "add", "-f", "-A");
  write(dir, ".claude/settings.json", "{}");
  const { code, out } = await run(dir);
  assert.equal(code, 1);
  assert.equal(out.match(/permissions\.allow\[1\]: .*\[claude-permission-allow\]/g)?.length, 2);
  assert.deepEqual(await files(dir, "-e", ".claude/"), []);
});

test("a folder a normal scan leaves out is checked; -e leaves out a file or a folder", async () => {
  const dir = repo();
  write(dir, "dist/out.js", LEAK);
  write(dir, "vendor/deep/x.js", LEAK);
  git(dir, "add", "-f", "-A");
  assert.deepEqual(await files(dir), ["dist/out.js", "vendor/deep/x.js"]);
  assert.deepEqual(await files(dir, "-e", "vendor/"), ["dist/out.js"]);
});

test("a symlink is skipped, and a file that replaces one is scanned", { skip: process.platform === "win32" ? "needs symlinks" : false }, async () => {
  const dir = repo();
  symlinkSync("target", path.join(dir, "link"));
  git(dir, "add", "-A");
  assert.match((await run(dir)).out, /0 files scanned, 1 skipped/);
  commitAll(dir);
  rmSync(path.join(dir, "link"));
  write(dir, "link", LEAK);
  git(dir, "add", "-A");
  assert.deepEqual(await files(dir), ["link"]);
});

test("a file with an unresolved conflict is listed as not checked", async () => {
  const dir = repo();
  write(dir, "a.md", "base\n");
  commitAll(dir);
  git(dir, "switch", "-q", "-c", "other");
  write(dir, "a.md", "theirs\n");
  commitAll(dir);
  git(dir, "switch", "-q", "-");
  write(dir, "a.md", "ours\n");
  commitAll(dir);
  assert.throws(() => git(dir, "merge", "other"));
  const { out } = await run(dir);
  assert.doesNotMatch(out, /clean/);
  assert.match(out, /a\.md {2}\(unresolved merge conflict\)/);
});
