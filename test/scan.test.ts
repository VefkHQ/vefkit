import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { commands } from "../src/commands/index.js";
import { MAX_GITIGNORE_SIZE, parseGitignore, scanCommand, scanPaths } from "../src/commands/scan.js";
import { formatSize } from "../src/archive/exclude.js";
import { ConfigError } from "../src/config.js";

/** scanPaths reports paths with the separator of the system; the tests compare them with "/". */
const slash = (p: string) => p.split(path.sep).join("/");

// assembled at runtime so no token-shaped string sits in the repository
const FAKE_TOKEN = "ghp" + "_" + "aB3dE6gH9".repeat(4);

function fixture(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "vefkit-scan-"));
  const write = (rel: string, content: string) => {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), content);
  };
  write("notes/clean.md", "# nothing here\n");
  write("notes/deep/plan.md", "plan\n");
  // scan reads these by default (only --as-archive skips them), so they stay clean here
  write("raw/transcript.jsonl", `{"t":"no secret here"}\n`);
  write(".env", `TOKEN=placeholder\n`);
  write("node_modules/pkg/index.js", `const t = "${FAKE_TOKEN}";\n`);
  return dir;
}

async function run(cwd: string, argv: string[] = []): Promise<{ code: number; lines: string[] }> {
  const lines: string[] = [];
  const code = await scanCommand.run({ argv, cwd, log: (line) => lines.push(line) });
  return { code, lines };
}

test("scan is a registered command", () => {
  assert.ok(commands.includes(scanCommand));
});

test("a clean folder without config or .git exits 0 and counts scanned and skipped files", async () => {
  const dir = fixture();
  const { code, lines } = await run(dir);
  assert.equal(code, 0);
  assert.equal(lines[0], "✓ Secret scan: clean. 4 files scanned, 1 skipped.");
  assert.match(lines[1]!, /excluded: /);
});

test("a finding exits 1 and reports file, line and rule without the value", async () => {
  const dir = fixture();
  writeFileSync(path.join(dir, "notes", "deploy.md"), `line one\ntoken: ${FAKE_TOKEN}\n`);
  const { code, lines } = await run(dir);
  const out = lines.join("\n");
  assert.equal(code, 1);
  assert.match(lines[0]!, /^✗ Secret scan: 1 finding in 1 file\. 5 files scanned, 1 skipped\.$/);
  assert.ok(lines.includes(`  ${"notes/deploy.md"}`));
  assert.match(out, /line 2, col \d+: .*\[github-token\]/);
  assert.ok(!out.includes(FAKE_TOKEN));
});

test("vefkit-allow on a line is honoured", async () => {
  const dir = fixture();
  writeFileSync(path.join(dir, "notes", "docs.md"), `example: ${FAKE_TOKEN} vefkit-allow\n`);
  assert.equal((await run(dir)).code, 0);
});

test("a single file is scanned, even one the built-in excludes would skip in a folder", async () => {
  const dir = fixture();
  const clean = await run(dir, ["notes/clean.md"]);
  assert.equal(clean.code, 0);
  assert.equal(clean.lines[0], "✓ Secret scan: clean. 1 file scanned, 0 skipped.");

  writeFileSync(path.join(dir, ".env"), `TOKEN=${FAKE_TOKEN}\n`);
  const env = await run(dir, [".env"]);
  assert.equal(env.code, 1);
  assert.ok(env.lines.includes("  .env"));
});

test("a folder walk reads .env, key files and transcripts by default", async () => {
  const dir = fixture();
  writeFileSync(path.join(dir, ".env"), `TOKEN=${FAKE_TOKEN}\n`);
  writeFileSync(path.join(dir, "raw", "transcript.jsonl"), `{"t":"${FAKE_TOKEN}"}\n`);
  writeFileSync(path.join(dir, "id_ed25519"), `token: ${FAKE_TOKEN}\n`);
  const { code, lines } = await run(dir);
  assert.equal(code, 1);
  for (const rel of [".env", "raw/transcript.jsonl", "id_ed25519"]) {
    assert.ok(lines.includes(`  ${rel}`), `${rel} is scanned`);
  }
});

test("--as-archive skips the secret group in a folder walk, as archive does", async () => {
  const dir = fixture();
  writeFileSync(path.join(dir, ".env"), `TOKEN=${FAKE_TOKEN}\n`);
  writeFileSync(path.join(dir, "raw", "transcript.jsonl"), `{"t":"${FAKE_TOKEN}"}\n`);
  const { code, lines } = await run(dir, ["--as-archive", "--verbose"]);
  assert.equal(code, 0);
  assert.equal(lines[0], "✓ Secret scan: clean. 2 files scanned, 3 skipped.");
  assert.ok(lines.some((l) => l.includes(".env") && l.includes("excluded by")));
  // naming the file directly still scans it
  assert.equal((await run(dir, ["--as-archive", ".env"])).code, 1);
});

test("agent login files are read by scan and skipped with --as-archive", async () => {
  const dir = fixture();
  const home = path.join(dir, ".codex");
  mkdirSync(home);
  writeFileSync(path.join(home, "auth.json"), `{"t":"${FAKE_TOKEN}"}\n`);
  writeFileSync(path.join(dir, ".credentials.json"), `{"t":"${FAKE_TOKEN}"}\n`);
  for (const argv of [[], [".codex"]]) assert.equal((await run(dir, argv)).code, 1);
  for (const argv of [["--as-archive"], ["--as-archive", ".codex"]]) assert.equal((await run(dir, argv)).code, 0);
  // an ignored .codex folder must not hide the login from --gitignore
  writeFileSync(path.join(dir, ".gitignore"), ".codex/\n");
  const { lines } = await run(dir, ["--gitignore"]);
  assert.ok(lines.some((l) => l.includes("auth.json")));
});

test("--exclude skips matching files and can be repeated", async () => {
  const dir = fixture();
  writeFileSync(path.join(dir, "notes", "deploy.md"), `token: ${FAKE_TOKEN}\n`);
  writeFileSync(path.join(dir, "old.txt"), `token: ${FAKE_TOKEN}\n`);
  assert.equal((await run(dir)).code, 1);
  assert.equal((await run(dir, ["--exclude", "deploy.md", "-e", "old.txt"])).code, 0);
});

test("scan still detects secrets in protected names re-included in a folder walk", async () => {
  const dir = fixture();
  const pem = "certs/deploy.pem";
  const key = "keys/id_rsa";
  mkdirSync(path.join(dir, "certs"), { recursive: true });
  mkdirSync(path.join(dir, "keys"), { recursive: true });
  writeFileSync(path.join(dir, pem), `token: ${FAKE_TOKEN}\n`);
  writeFileSync(path.join(dir, key), `token: ${FAKE_TOKEN}\n`);

  // folder walks read these names by default, so a folder holding a key is not clean
  const { code, lines } = await run(dir);
  assert.equal(code, 1);
  const out = lines.join("\n");
  assert.ok(lines.includes(`  ${pem}`), "the .pem is scanned and reported");
  assert.ok(lines.includes(`  ${key}`), "id_rsa is scanned and reported");
  assert.match(out, /\[github-token\]/);
  assert.ok(!out.includes(FAKE_TOKEN));
});

test("scan still reads the credential names that archive protects", async () => {
  const dir = fixture();
  const files = [".ssh/config", ".npmrc", ".netrc", "certs/app.keystore"];
  for (const rel of files) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), `token: ${FAKE_TOKEN}\n`);
  }

  const { code, lines } = await run(dir, ["--verbose"]);
  assert.equal(code, 1, "the secrets in those names are found");
  const out = lines.join("\n");
  for (const rel of files) assert.ok(lines.some((l) => l.includes(rel)), `${rel} is scanned`);
  assert.match(out, /\[github-token\]/);
  assert.ok(!out.includes(FAKE_TOKEN));
});

test("a transcript with a secret is found by the folder walk, and by name with --as-archive", async () => {
  const dir = fixture();
  writeFileSync(path.join(dir, "raw", "transcript.jsonl"), `{"t":"${FAKE_TOKEN}"}\n`);
  assert.equal((await run(dir)).code, 1);
  assert.equal((await run(dir, ["--as-archive"])).code, 0);
  const named = await run(dir, ["--as-archive", "raw/transcript.jsonl"]);
  assert.equal(named.code, 1);
  assert.ok(named.lines.includes(`  ${"raw/transcript.jsonl"}`));
});

test("several paths are scanned once each, and a missing path is a usage error", () => {
  const dir = fixture();
  const result = scanPaths(["notes", "notes/clean.md", "notes"], dir);
  assert.equal(result.scanned, 2);
  assert.throws(() => scanPaths(["nope"], dir), ConfigError);
});

test("a vefkit.config.json in the folder is not read", async () => {
  const dir = fixture();
  writeFileSync(path.join(dir, "vefkit.config.json"), "{ this is not json");
  writeFileSync(path.join(dir, "notes", "deploy.md"), `token: ${FAKE_TOKEN}\n`);
  assert.equal((await run(dir)).code, 1);
});

test("--verbose lists every skipped entry with its reason", async () => {
  const { lines } = await run(fixture(), ["--verbose"]);
  assert.ok(lines.some((l) => l.includes("node_modules") && l.includes("excluded by node_modules/")));
});

const noSymlinks = process.platform === "win32" ? "creating symlinks needs extra rights on Windows" : false;
// chmod 000 does not stop root, and Windows has no such mode
const noChmod =
  process.platform === "win32" || process.getuid?.() === 0 ? "cannot make a file unreadable here" : false;

test("symlinks inside the tree are skipped, never followed", { skip: noSymlinks }, async () => {
  const dir = fixture();
  // a folder outside the scanned tree that looks like ~/.ssh, and a file next to it
  const outside = mkdtempSync(path.join(tmpdir(), "vefkit-scan-outside-"));
  mkdirSync(path.join(outside, ".ssh"));
  writeFileSync(path.join(outside, ".ssh", "config"), `# token ${FAKE_TOKEN}\n`);
  writeFileSync(path.join(outside, "secret.md"), `token: ${FAKE_TOKEN}\n`);
  symlinkSync(path.join(outside, ".ssh"), path.join(dir, "notes", "ssh-link"), "dir");
  symlinkSync(path.join(outside, "secret.md"), path.join(dir, "notes", "file-link.md"), "file");

  const { code, lines } = await run(dir, ["--verbose"]);
  assert.equal(code, 0);
  assert.equal(lines[0], "✓ Secret scan: clean. 4 files scanned, 3 skipped.");
  for (const name of ["ssh-link", "file-link.md"]) {
    assert.ok(lines.some((l) => l.includes(path.join("notes", name)) && l.includes("(symlink)")));
  }
});

test("a symlink given as a path is skipped too", { skip: noSymlinks }, async () => {
  const dir = fixture();
  const outside = mkdtempSync(path.join(tmpdir(), "vefkit-scan-outside-"));
  writeFileSync(path.join(outside, "secret.md"), `token: ${FAKE_TOKEN}\n`);
  symlinkSync(outside, path.join(dir, "link"), "dir");
  const result = scanPaths(["link"], dir);
  assert.deepEqual(result, { scanned: 0, skipped: [{ rel: "link", reason: "symlink" }], secrets: [], unscanned: [], suppressed: 0 });
});

test("a binary file is skipped and not counted as scanned", async () => {
  const dir = fixture();
  writeFileSync(path.join(dir, "notes", "image.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 1]));
  const { code, lines } = await run(dir);
  assert.equal(code, 0);
  assert.equal(lines[0], "✓ Secret scan: clean. 4 files scanned, 2 skipped.");
  assert.match(lines[1]!, /1 binary/);

  const single = await run(dir, ["notes/image.png"]);
  assert.equal(single.code, 0);
  assert.equal(single.lines[0], "! Secret scan: nothing was checked. 0 files scanned, 1 skipped.");
  assert.doesNotMatch(single.lines.join("\n"), /clean/);
});

test("an empty folder says nothing was checked, not clean, and exits 0", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vefkit-scan-empty-"));
  const { code, lines } = await run(dir);
  assert.equal(code, 0);
  assert.equal(lines[0], "! Secret scan: nothing was checked. 0 files scanned, 0 skipped.");
  assert.doesNotMatch(lines.join("\n"), /clean/);
});

test("a text file with a NUL byte is still checked: its token is reported and the exit code is 1", async () => {
  const dir = fixture();
  writeFileSync(path.join(dir, "notes", "nul.md"), Buffer.concat([Buffer.from([0]), Buffer.from(`key ${FAKE_TOKEN}\n`)]));
  const { code, lines } = await run(dir);
  assert.equal(code, 1);
  assert.match(lines.join("\n"), /nul\.md\n\s+line 1, col \d+: GitHub token \[github-token\]/);
  assert.ok(!lines.join("\n").includes(FAKE_TOKEN));
});

test("a file or folder that cannot be read is reported as skipped, and the scan goes on", { skip: noChmod }, async () => {
  const dir = fixture();
  const lockedFile = path.join(dir, "notes", "locked.md");
  const lockedDir = path.join(dir, "notes", "locked-dir");
  writeFileSync(lockedFile, `token: ${FAKE_TOKEN}\n`);
  mkdirSync(lockedDir);
  writeFileSync(path.join(dir, "notes", "zz-after.md"), `token: ${FAKE_TOKEN}\n`);
  chmodSync(lockedFile, 0o000);
  chmodSync(lockedDir, 0o000);
  try {
    const { code, lines } = await run(dir, ["--verbose"]);
    // the readable file after the locked ones is still scanned and reported
    assert.equal(code, 1);
    assert.match(lines[0]!, /1 finding in 1 file\. 5 files scanned, 3 skipped\./);
    assert.ok(lines.some((l) => l.includes("locked.md") && l.includes("could not read (EACCES)")));
    assert.ok(lines.some((l) => l.includes("locked-dir") && l.includes("could not read (EACCES)")));
  } finally {
    chmodSync(lockedFile, 0o644);
    chmodSync(lockedDir, 0o755);
  }
});

test("gzip is scanned inside, and a corrupt gzip is listed by name, not reported clean", async () => {
  const dir = fixture();
  writeFileSync(path.join(dir, "notes", "secret.md.gz"), gzipSync(`token: ${FAKE_TOKEN}\n`));
  writeFileSync(path.join(dir, "notes", "fine.md.gz"), gzipSync("# nothing here\n"));
  writeFileSync(path.join(dir, "notes", "broken.md.gz"), Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0x00, 0x01]));
  const result = scanPaths(["notes"], dir);
  assert.equal(result.secrets.length, 1);
  assert.equal(slash(result.secrets[0]!.file), "notes/secret.md.gz");
  assert.deepEqual(
    result.unscanned.map((f) => slash(f.file)),
    ["notes/broken.md.gz"],
  );
  const { code, lines } = await run(dir, ["notes"]);
  assert.equal(code, 1);
  assert.match(lines[0]!, /^✗ Secret scan: 1 finding in 1 file\./);
  const broken = await run(dir, ["notes/broken.md.gz"]);
  assert.equal(broken.code, 0);
  assert.match(broken.lines[0]!, /^! Secret scan: no secrets in the files it could check, but 1 path not checked\./);
  assert.ok(broken.lines.some((l) => l.includes("notes/broken.md.gz") || l.includes("notes\\broken.md.gz")));
});

test("a file over 10 MB is listed as not checked, and the run is not reported clean", async () => {
  const dir = fixture();
  writeFileSync(path.join(dir, "notes", "big.jsonl"), `${FAKE_TOKEN}\n${"x".repeat(10 * 1024 * 1024)}`);
  const inFolder = await run(dir, ["notes", "notes/big.jsonl"]);
  const named = await run(dir, ["notes/big.jsonl"]);
  for (const { code, lines } of [inFolder, named]) {
    assert.equal(code, 0);
    assert.match(lines[0]!, /^! Secret scan: no secrets in the files it could check, but 1 path not checked\./);
    assert.equal(lines.filter((l) => /big\.jsonl {2}\(larger than 10\.0 MB/.test(l)).length, 1);
  }
  const doc = JSON.parse((await run(dir, ["notes", "--format", "json"])).lines.join("\n"));
  assert.equal(doc.status, "unchecked");
  assert.deepEqual(doc.unscanned.map((f: { file: string }) => f.file), ["notes/big.jsonl"]);
});

test("an unreadable file or folder is not reported clean", { skip: noChmod }, async () => {
  const dir = fixture();
  const file = path.join(dir, "notes", "locked.md");
  const folder = path.join(dir, "notes", "locked-dir");
  writeFileSync(file, "x\n");
  mkdirSync(folder);
  chmodSync(file, 0o000);
  chmodSync(folder, 0o000);
  try {
    const { code, lines } = await run(dir, ["notes"]);
    assert.equal(code, 0);
    assert.match(lines[0]!, /but 2 paths not checked\./);
  } finally {
    chmodSync(file, 0o644);
    chmodSync(folder, 0o755);
  }
});

// --- #140 / #155: `vefkit scan --gitignore` ----------------------------------

test("parseGitignore keeps supported patterns and lists unsupported ones", () => {
  assert.deepEqual(parseGitignore("# comment\n\n   \n*.log\n!keep.log\ndata/\n/src\n[ab].txt\n\\#lit\n"), {
    patterns: ["*.log", "!keep.log", "data/", "/src"],
    unsupported: ["[ab].txt", "\\#lit"],
  });
});

test("gitignore is off by default: an ignored file is still scanned", async () => {
  const dir = fixture();
  writeFileSync(path.join(dir, ".gitignore"), "local.txt\n");
  writeFileSync(path.join(dir, "local.txt"), `token: ${FAKE_TOKEN}\n`);

  const plain = await run(dir);
  assert.equal(plain.code, 1);
  assert.ok(plain.lines.includes("  local.txt"));
  assert.ok(!plain.lines.join("\n").includes("ignored by .gitignore"));
  assert.deepEqual(scanPaths(["."], dir).secrets.map((s) => slash(s.file)), ["local.txt"]);
});

test("--gitignore skips a file matched by the root .gitignore, with the reason", async () => {
  const dir = fixture();
  writeFileSync(path.join(dir, ".gitignore"), "local.txt\n");
  writeFileSync(path.join(dir, "local.txt"), `token: ${FAKE_TOKEN}\n`);

  const result = scanPaths(["."], dir, [], false, true);
  assert.equal(result.secrets.length, 0);
  assert.ok(result.skipped.some((s) => slash(s.rel) === "local.txt" && s.reason === "ignored by .gitignore"));

  const { code, lines } = await run(dir, ["--gitignore", "--verbose"]);
  assert.equal(code, 0);
  assert.ok(lines.some((l) => l.includes("local.txt") && l.includes("ignored by .gitignore")));
});

test("the skipped summary counts .gitignore skips with that reason", async () => {
  const dir = fixture();
  writeFileSync(path.join(dir, ".gitignore"), "a.txt\nb.txt\n");
  writeFileSync(path.join(dir, "a.txt"), "clean\n");
  writeFileSync(path.join(dir, "b.txt"), "clean\n");
  const { lines } = await run(dir, ["--gitignore"]);
  assert.ok(lines.some((l) => /2 ignored by \.gitignore/.test(l)), lines.join("\n"));
});

test("a ! line in .gitignore re-includes a file and the last match wins", async () => {
  const dir = fixture();
  writeFileSync(path.join(dir, ".gitignore"), "*.log\n!important.log\n");
  writeFileSync(path.join(dir, "debug.log"), `token: ${FAKE_TOKEN}\n`);
  writeFileSync(path.join(dir, "important.log"), `token: ${FAKE_TOKEN}\n`);

  let result = scanPaths(["."], dir, [], false, true);
  assert.deepEqual(result.secrets.map((s) => slash(s.file)), ["important.log"]);
  assert.ok(result.skipped.some((s) => slash(s.rel) === "debug.log" && s.reason === "ignored by .gitignore"));
  assert.equal((await run(dir, ["--gitignore"])).code, 1);

  // flipping the order makes the exclusion win instead
  writeFileSync(path.join(dir, ".gitignore"), "!important.log\n*.log\n");
  result = scanPaths(["."], dir, [], false, true);
  assert.deepEqual(result.secrets.map((s) => slash(s.file)), []);
  assert.equal((await run(dir, ["--gitignore"])).code, 0);
});

test("a file given directly is scanned even when .gitignore matches it", async () => {
  const dir = fixture();
  writeFileSync(path.join(dir, ".gitignore"), "secret.txt\n");
  writeFileSync(path.join(dir, "secret.txt"), `token: ${FAKE_TOKEN}\n`);

  assert.equal(scanPaths(["."], dir, [], false, true).secrets.length, 0, "a folder walk skips it");
  const named = scanPaths(["secret.txt"], dir, [], false, true);
  assert.deepEqual(named.secrets.map((s) => slash(s.file)), ["secret.txt"]);
  assert.equal((await run(dir, ["--gitignore", "secret.txt"])).code, 1);
});

test("comments and blank lines in .gitignore are ignored", async () => {
  const dir = fixture();
  writeFileSync(path.join(dir, ".gitignore"), "# secret.txt\n\n   \n");
  writeFileSync(path.join(dir, "secret.txt"), `token: ${FAKE_TOKEN}\n`);
  assert.deepEqual(scanPaths(["."], dir, [], false, true).secrets.map((s) => slash(s.file)), ["secret.txt"]);
});

test("unsupported .gitignore patterns are ignored, not applied, and do not crash", async () => {
  const dir = fixture();
  writeFileSync(path.join(dir, ".gitignore"), "[ab].txt\n\\#lit\n");
  writeFileSync(path.join(dir, "a.txt"), `token: ${FAKE_TOKEN}\n`);
  writeFileSync(path.join(dir, "#lit"), `token: ${FAKE_TOKEN}\n`);
  const result = scanPaths(["."], dir, [], false, true);
  assert.deepEqual(result.secrets.map((s) => slash(s.file)).sort(), ["#lit", "a.txt"].sort());
});

test("--verbose reports unsupported .gitignore patterns", async () => {
  const dir = fixture();
  writeFileSync(path.join(dir, ".gitignore"), "[ab].txt\n\\#lit\n");
  const plain = await run(dir, ["--gitignore"]);
  assert.ok(!plain.lines.join("\n").includes("unsupported by vefkit"));

  const verbose = await run(dir, ["--gitignore", "--verbose"]);
  const out = verbose.lines.join("\n");
  assert.match(out, /\.gitignore patterns not applied \(unsupported by vefkit\)/);
  assert.ok(out.includes("[ab].txt"));
  assert.ok(out.includes("\\#lit"));
});

test(".gitignore uses the exclude matcher's *, **, trailing / and leading /", async () => {
  const dir = fixture();
  writeFileSync(path.join(dir, ".gitignore"), ["*.tmp", "/root.txt", "generated/", "logs/**/*.log"].join("\n"));
  for (const rel of ["deep/a.tmp", "root.txt", "deep/root.txt", "generated/x.txt", "logs/nested/app.log"]) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), `token: ${FAKE_TOKEN}\n`);
  }
  const result = scanPaths(["."], dir, [], false, true);
  // only the unanchored root.txt at depth is scanned; the anchored pattern does not reach it
  assert.deepEqual(result.secrets.map((s) => slash(s.file)), ["deep/root.txt"]);
});

test("only each scanned folder's root .gitignore applies, not nested ones", async () => {
  const dir = fixture();
  writeFileSync(path.join(dir, ".gitignore"), "root-only.txt\n");
  writeFileSync(path.join(dir, "root-only.txt"), `token: ${FAKE_TOKEN}\n`);
  mkdirSync(path.join(dir, "sub"), { recursive: true });
  writeFileSync(path.join(dir, "sub", ".gitignore"), "nested-only.txt\n");
  writeFileSync(path.join(dir, "sub", "nested-only.txt"), `token: ${FAKE_TOKEN}\n`);

  const result = scanPaths(["."], dir, [], false, true);
  assert.deepEqual(result.secrets.map((s) => slash(s.file)), ["sub/nested-only.txt"]);
});

test("each scanned folder uses its own root .gitignore", async () => {
  const dir = fixture();
  for (const folder of ["a", "b"]) {
    mkdirSync(path.join(dir, folder), { recursive: true });
    writeFileSync(path.join(dir, folder, ".gitignore"), folder === "a" ? "skip.txt\n" : "keep.txt\n");
    for (const name of ["skip.txt", "keep.txt"]) {
      writeFileSync(path.join(dir, folder, name), `token: ${FAKE_TOKEN}\n`);
    }
  }
  const result = scanPaths(["a", "b"], dir, [], false, true);
  assert.deepEqual(result.secrets.map((s) => slash(s.file)).sort(), [
    "a/keep.txt",
    "b/skip.txt",
  ].sort());
});

test("SCAN_ALWAYS is gone: a ! line in .gitignore cannot override an explicit -e .env", async () => {
  const dir = fixture();
  // SCAN_ALWAYS used to append !.env after the user's -e, so the user's own
  // exclude lost. A .gitignore re-include must not do the same (#155).
  writeFileSync(path.join(dir, ".gitignore"), "!.env\n");
  writeFileSync(path.join(dir, ".env"), `TOKEN=${FAKE_TOKEN}\n`);
  writeFileSync(path.join(dir, "notes.md"), `token: ${FAKE_TOKEN}\n`);

  const found = scanPaths(["."], dir, [".env"], false, true).secrets.map((s) => slash(s.file));
  assert.ok(!found.includes(".env"), "the explicit -e .env wins over the .gitignore re-include");
  assert.ok(found.includes("notes.md"), "the scan still runs on other files");

  const { code } = await run(dir, ["--gitignore", "-e", ".env"]);
  assert.equal(code, 1, "only the unrelated file with a secret is found");
});

test("an explicit -e also wins for a credential inside a .gitignore-ignored folder", async () => {
  const dir = fixture();
  writeFileSync(path.join(dir, ".gitignore"), "secrets/\n");
  mkdirSync(path.join(dir, "secrets"), { recursive: true });
  writeFileSync(path.join(dir, "secrets", ".env"), `TOKEN=${FAKE_TOKEN}\n`);
  const found = scanPaths(["."], dir, [".env"], false, true).secrets.map((s) => slash(s.file));
  assert.ok(!found.includes("secrets/.env"), "the explicit -e is honoured in the ignored folder too");
});

test("--gitignore still scans protected names listed directly (.env, *.pem)", async () => {
  const dir = fixture();
  writeFileSync(path.join(dir, ".gitignore"), ".env\n*.pem\nlocal.txt\n");
  const protectedFiles = [".env", "deploy.pem", "certs/deploy.pem"];
  for (const rel of protectedFiles) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), `token: ${FAKE_TOKEN}\n`);
  }
  // an ordinary directly-listed file is still skipped, with the gitignore reason
  writeFileSync(path.join(dir, "local.txt"), `token: ${FAKE_TOKEN}\n`);

  // Without the flag, #161 reads every one of these names by default.
  assert.deepEqual(
    scanPaths(["."], dir).secrets.map((s) => slash(s.file)).sort(),
    [...protectedFiles, "local.txt"].sort(),
  );

  // With the flag a .gitignore line cannot hide a protected name at any level:
  // the root `.env` and both `*.pem` files are still scanned, not skipped.
  const result = scanPaths(["."], dir, [], false, true);
  assert.deepEqual(result.secrets.map((s) => slash(s.file)).sort(), [...protectedFiles].sort());
  for (const rel of protectedFiles) {
    assert.ok(!result.skipped.some((s) => slash(s.rel) === rel), `${rel} is not listed as skipped`);
  }
  assert.ok(
    result.skipped.some((s) => slash(s.rel) === "local.txt" && s.reason === "ignored by .gitignore"),
    "an ordinary listed file is still skipped with the gitignore reason",
  );

  const { code, lines } = await run(dir, ["--gitignore"]);
  assert.equal(code, 1);
  for (const rel of protectedFiles) assert.ok(lines.some((l) => l.includes(rel)), `${rel} is reported`);
});

test("an explicit -e still wins for a protected name listed in .gitignore", async () => {
  const dir = fixture();
  // `!.env` cannot bring back a name the caller excluded themselves (#155).
  writeFileSync(path.join(dir, ".gitignore"), ".env\n");
  writeFileSync(path.join(dir, ".env"), `TOKEN=${FAKE_TOKEN}\n`);
  writeFileSync(path.join(dir, "notes.md"), `token: ${FAKE_TOKEN}\n`);

  const found = scanPaths(["."], dir, [".env"], false, true).secrets.map((s) => slash(s.file));
  assert.deepEqual(found, ["notes.md"], "the explicit -e .env is honoured");
});

test("protected credentials inside a .gitignore-ignored directory are scanned", async () => {
  const dir = fixture();
  writeFileSync(path.join(dir, ".gitignore"), "secrets/\nsub/\n");
  const files = ["secrets/.env", "sub/id_rsa", "sub/deploy.pem"];
  for (const rel of files) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), `token: ${FAKE_TOKEN}\n`);
  }
  // ordinary non-credential files in the same ignored folders stay ignored
  writeFileSync(path.join(dir, "secrets", "notes.txt"), `token: ${FAKE_TOKEN}\n`);
  writeFileSync(path.join(dir, "sub", "readme.txt"), `token: ${FAKE_TOKEN}\n`);

  const result = scanPaths(["."], dir, [], false, true);
  const found = result.secrets.map((s) => slash(s.file));
  for (const rel of files) assert.ok(found.includes(rel), `${rel} is scanned despite its ignored folder`);
  assert.ok(!found.includes("secrets/notes.txt"), "ordinary files stay ignored");
  assert.ok(!found.includes("sub/readme.txt"), "ordinary files stay ignored");
  assert.ok(
    result.skipped.some((s) => ["secrets", "secrets/"].includes(slash(s.rel)) && s.reason === "ignored by .gitignore"),
    "the ignored folder itself is still reported as skipped",
  );

  const { code, lines } = await run(dir, ["--gitignore"]);
  assert.equal(code, 1);
  for (const rel of files) assert.ok(lines.some((l) => l.includes(rel)), `${rel} is reported`);
});

test("--gitignore never walks .git, even when the ignore file re-includes it", async () => {
  const dir = fixture();
  const gitDir = path.join(dir, ".git");
  mkdirSync(gitDir, { recursive: true });
  writeFileSync(path.join(gitDir, "config"), `token: ${FAKE_TOKEN}\n`);
  writeFileSync(path.join(gitDir, "description"), `token: ${FAKE_TOKEN}\n`);
  // A negated protected-name list used to re-include .git and its config (#155).
  writeFileSync(path.join(dir, ".gitignore"), ".git/\n!.git/\n!.env\n");

  const result = scanPaths(["."], dir, [], false, true);
  assert.ok(!result.secrets.some((s) => s.file.split(/[\\/]/).some((p) => p === ".git")), "git metadata is never scanned");
  assert.ok(!result.skipped.some((s) => s.rel.split(/[\\/]/).some((p) => p === ".git")), "nor listed as skipped");

  const { code, lines } = await run(dir, ["--gitignore", "--verbose"]);
  assert.equal(code, 0);
  assert.ok(!lines.join("\n").includes(".git/config"), lines.join("\n"));
});

test("an oversized .gitignore is reported and not applied", async () => {
  const dir = fixture();
  const ignored = "local.txt\n";
  // One byte over the cap; if it were read, local.txt would be ignored.
  writeFileSync(path.join(dir, ".gitignore"), Buffer.concat([
    Buffer.alloc(MAX_GITIGNORE_SIZE - ignored.length + 1, 0x61),
    Buffer.from(ignored),
  ]));
  writeFileSync(path.join(dir, "local.txt"), `token: ${FAKE_TOKEN}\n`);

  const result = scanPaths(["."], dir, [], false, true);
  assert.deepEqual(result.secrets.map((s) => slash(s.file)), ["local.txt"]);

  const { code, lines } = await run(dir, ["--gitignore"]);
  assert.equal(code, 1);
  assert.match(lines[0]!, /^✗ Secret scan:/, "the summary is still the first line");
  assert.ok(
    lines.some((l) => l.includes(".gitignore") && l.includes(`larger than ${formatSize(MAX_GITIGNORE_SIZE)}`)),
    lines.join("\n"),
  );
});

test("an unreadable .gitignore is reported and not treated as empty", { skip: noChmod }, async () => {
  const dir = fixture();
  const gitignore = path.join(dir, ".gitignore");
  writeFileSync(gitignore, "local.txt\n");
  writeFileSync(path.join(dir, "local.txt"), `token: ${FAKE_TOKEN}\n`);
  chmodSync(gitignore, 0o000);
  try {
    const result = scanPaths(["."], dir, [], false, true);
    assert.deepEqual(result.secrets.map((s) => slash(s.file)), ["local.txt"]);

    const { code, lines } = await run(dir, ["--gitignore"]);
    assert.equal(code, 1);
    assert.ok(
      lines.some((l) => l.includes(".gitignore") && l.includes("could not read (EACCES)")),
      lines.join("\n"),
    );
  } finally {
    chmodSync(gitignore, 0o644);
  }
});

// --- #171: permissions.allow entries in Claude Code settings ---------------

const CLAUDE_FIXTURE = 'Bash(curl -H "Authorization: Bearer EXAMPLEEXAMPLEEXAMPLE" https://example.invalid)';

function writeClaudeSettings(dir: string, allow: unknown, name = "settings.local.json"): void {
  const file = path.join(dir, ".claude", name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ permissions: { allow } }));
}

test("an approved command with an inline credential is reported by key path, not command", async () => {
  const dir = fixture();
  writeClaudeSettings(dir, [CLAUDE_FIXTURE]);

  const { code, lines } = await run(dir);
  const out = lines.join("\n");
  assert.equal(code, 1);
  assert.ok(lines.includes("  .claude/settings.local.json"));
  assert.match(out, /permissions\.allow\[0\]: .*\[claude-permission-allow\]/);
  assert.ok(!out.includes(CLAUDE_FIXTURE), "the approved command is never printed");
  assert.ok(!out.includes("EXAMPLEEXAMPLEEXAMPLE"), "the credential is never printed");
});

test("a clean permissions.allow file exits 0", async () => {
  const dir = fixture();
  writeClaudeSettings(dir, ["Bash(git status)", "Read(//tmp/**)"]);
  const { code, lines } = await run(dir);
  assert.equal(code, 0);
  assert.match(lines[0]!, /^✓ Secret scan: clean\./);
});

test("each permissions.allow entry is its own unit and the entry index is reported", () => {
  const dir = fixture();
  writeClaudeSettings(dir, ["Bash(git status)", CLAUDE_FIXTURE, "Bash(echo ok)"]);
  const found = scanPaths(["."], dir).secrets.find((s) => slash(s.file) === ".claude/settings.local.json");
  assert.ok(found);
  assert.deepEqual(found!.findings.map((f) => f.entry), ["permissions.allow[1]"]);
});

test(".claude/settings.json is checked too", async () => {
  const dir = fixture();
  writeClaudeSettings(dir, [CLAUDE_FIXTURE], "settings.json");
  assert.equal((await run(dir)).code, 1);
});

test("environment-variable and placeholder references in permissions.allow are not findings", async () => {
  const dir = fixture();
  writeClaudeSettings(dir, [
    'Bash(curl -H "Authorization: Bearer $GITHUB_TOKEN" https://example.invalid)',
    'Bash(curl -H "Authorization: Bearer ${TOKEN}" https://example.invalid)',
    'Bash(curl -H "Authorization: Basic <YOUR_TOKEN>" https://example.invalid)',
  ]);
  assert.equal((await run(dir)).code, 0);
});

test("vefkit-allow inside a permissions.allow entry accepts a known false positive", async () => {
  const dir = fixture();
  writeClaudeSettings(dir, [`${CLAUDE_FIXTURE} # vefkit-allow`]);
  assert.equal((await run(dir)).code, 0);
});

test("a Bearer token already reported by bearer-token is not reported twice", async () => {
  const dir = fixture();
  const token = "Zq8Kp3Wx9Lm2Vb7Nc4Td5Yh6";
  writeClaudeSettings(dir, [`Bash(curl -H "Authorization: Bearer ${token}" https://example.invalid)`]);

  const { code, lines } = await run(dir);
  const out = lines.join("\n");
  assert.equal(code, 1);
  assert.equal(lines.filter((l) => /\[[a-z-]+\]/.test(l)).length, 1, "exactly one finding");
  assert.match(out, /\[bearer-token\]/);
  assert.ok(!out.includes("[claude-permission-allow]"), "the entry check does not repeat the line finding");
  assert.ok(!out.includes(token), "the credential is never printed");
});

test("permissions.allow findings carry a digest so --write-baseline hides only that credential", async () => {
  const dir = fixture();
  const first = "Zq8Kp3Wx9Lm2Vb7Nc4Td5Yh6";
  const second = "M4nP7qR2sT9vW3xZ6bC1dF8g";
  const command = (token: string) => `Bash(curl -H "Authorization: Basic ${token}" https://example.invalid)`;
  writeClaudeSettings(dir, [command(first)]);

  assert.equal((await run(dir, ["--write-baseline"])).code, 0);
  const baseline = JSON.parse(readFileSync(path.join(dir, ".vefkit-baseline.json"), "utf8")) as { findings: unknown[] };
  assert.equal(baseline.findings.length, 1);
  assert.equal((await run(dir)).code, 0, "the baselined credential is hidden");

  writeClaudeSettings(dir, [command(second)]);
  const changed = await run(dir);
  assert.equal(changed.code, 1, "a different credential in the same entry is new");
  assert.match(changed.lines.join("\n"), /permissions\.allow\[0\]: .*\[claude-permission-allow\]/);
  assert.ok(!changed.lines.join("\n").includes(second));
});

test("an explicit -e wins, but --as-archive and --gitignore do not hide the check", async () => {
  const dir = fixture();
  writeClaudeSettings(dir, [CLAUDE_FIXTURE]);
  assert.equal((await run(dir, ["-e", ".claude/"])).code, 0);
  assert.equal((await run(dir, ["--as-archive"])).code, 1);
  assert.equal((await run(dir, ["--gitignore"])).code, 1);
});

test("a malformed settings file is left to the ordinary scan and does not crash", async () => {
  const dir = fixture();
  const file = path.join(dir, ".claude", "settings.local.json");
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, "{ not json");
  assert.equal((await run(dir)).code, 0);
});

async function* piped(...chunks: (string | Buffer)[]): AsyncIterable<Uint8Array | string> {
  for (const chunk of chunks) yield chunk;
}

async function runStdin(cwd: string, input: AsyncIterable<Uint8Array | string>, argv: string[] = ["-"]) {
  const lines: string[] = [];
  const code = await scanCommand.run({ argv, cwd, log: (line) => lines.push(line), stdin: input });
  return { code, lines };
}

test("scan - reports a token on standard input as (stdin) and exits 1", async () => {
  const dir = fixture();
  const { code, lines } = await runStdin(dir, piped(`token: ${FAKE_TOKEN}\n`));
  assert.equal(code, 1);
  const out = lines.join("\n");
  assert.match(out, /\(stdin\)/);
  assert.ok(!out.includes(FAKE_TOKEN), "the secret value must stay redacted");
});

test("scan - clean standard input exits 0 and counts one file", async () => {
  const dir = fixture();
  const { code, lines } = await runStdin(dir, piped("nothing secret here\n"));
  assert.equal(code, 0);
  assert.ok(lines.some((l) => /1 file scanned/.test(l)), lines.join("\n"));
});

test("scan - standard input is combined with a path", async () => {
  const dir = fixture();
  const { code, lines } = await runStdin(dir, piped(`token: ${FAKE_TOKEN}\n`), ["notes", "-"]);
  assert.equal(code, 1);
  assert.match(lines.join("\n"), /\(stdin\)/);
});

test("scan - standard input over 10 MB is refused with a usage error and not scanned", async () => {
  const dir = fixture();
  const big = Buffer.alloc(10 * 1024 * 1024 + 1, 0x61);
  await assert.rejects(runStdin(dir, piped(big)), ConfigError);
});

test("scan - a terminal with nothing piped does not wait and says how to pipe", async () => {
  const dir = fixture();
  const tty = Object.assign(piped(), { isTTY: true });
  await assert.rejects(runStdin(dir, tty), /nothing is piped in/);
});

test("scan - a vefkit-allow comment on a standard input line is honoured", async () => {
  const dir = fixture();
  const { code } = await runStdin(dir, piped(`token: ${FAKE_TOKEN} // vefkit-allow\n`));
  assert.equal(code, 0);
});

test(
  "a folder that cannot be entered is listed as not checked",
  { skip: process.platform === "win32" || process.getuid?.() === 0 ? "needs mode bits that apply to this user" : false },
  async () => {
    const dir = fixture();
    const closed = path.join(dir, "notes");
    chmodSync(closed, 0o000);
    try {
      const { code, lines } = await run(dir, ["notes"]);
      assert.equal(code, 0);
      assert.match(lines.join("\n"), /1 path not checked/);
      assert.match(lines.join("\n"), /could not read \(EACCES\)/);
    } finally {
      chmodSync(closed, 0o755);
    }
  },
);

test(
  "a folder that lists its files but cannot be entered: those files are not checked, the rest is scanned",
  { skip: process.platform === "win32" || process.getuid?.() === 0 ? "needs mode bits that apply to this user" : false },
  async () => {
    const dir = fixture();
    const closed = path.join(dir, "notes", "deep");
    writeFileSync(path.join(dir, "notes", "found.md"), `token: ${FAKE_TOKEN}\n`);
    chmodSync(closed, 0o644);
    try {
      const whole = await run(dir, ["notes"]);
      const text = whole.lines.join("\n");
      assert.equal(whole.code, 1, text);
      assert.match(text, /found\.md/);
      assert.match(text, /deep\/plan\.md\s+\(could not read \(EACCES\)\)/);
      assert.doesNotMatch(text, /permission denied/);

      // named directly, the same file is listed and the other path is still scanned
      const direct = await run(dir, [path.join("notes", "deep", "plan.md"), path.join("notes", "clean.md")]);
      assert.equal(direct.code, 0, direct.lines.join("\n"));
      assert.match(direct.lines.join("\n"), /1 path not checked/);
    } finally {
      chmodSync(closed, 0o755);
    }
  },
);
