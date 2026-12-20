import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { commands } from "../src/commands/index.js";
import { scanCommand, scanPaths } from "../src/commands/scan.js";
import { ConfigError } from "../src/config.js";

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
  assert.ok(lines.includes(`  ${path.join("notes", "deploy.md")}`));
  assert.match(out, /line 2: .*\[github-token\]/);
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
  for (const rel of [".env", path.join("raw", "transcript.jsonl"), "id_ed25519"]) {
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

test("--exclude skips matching files and can be repeated", async () => {
  const dir = fixture();
  writeFileSync(path.join(dir, "notes", "deploy.md"), `token: ${FAKE_TOKEN}\n`);
  writeFileSync(path.join(dir, "old.txt"), `token: ${FAKE_TOKEN}\n`);
  assert.equal((await run(dir)).code, 1);
  assert.equal((await run(dir, ["--exclude", "deploy.md", "-e", "old.txt"])).code, 0);
});

test("scan still detects secrets in protected names re-included in a folder walk", async () => {
  const dir = fixture();
  const pem = path.join("certs", "deploy.pem");
  const key = path.join("keys", "id_rsa");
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
  const files = [".ssh/config", ".npmrc", ".netrc", path.join("certs", "app.keystore")];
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
  const named = await run(dir, ["--as-archive", path.join("raw", "transcript.jsonl")]);
  assert.equal(named.code, 1);
  assert.ok(named.lines.includes(`  ${path.join("raw", "transcript.jsonl")}`));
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
  assert.deepEqual(result, { scanned: 0, skipped: [{ rel: "link", reason: "symlink" }], secrets: [], unscanned: [] });
});

test("a binary file is skipped and not counted as scanned", async () => {
  const dir = fixture();
  writeFileSync(path.join(dir, "notes", "image.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 1]));
  const { code, lines } = await run(dir);
  assert.equal(code, 0);
  assert.equal(lines[0], "✓ Secret scan: clean. 4 files scanned, 2 skipped.");
  assert.match(lines[1]!, /1 binary/);

  const single = await run(dir, [path.join("notes", "image.png")]);
  assert.equal(single.lines[0], "✓ Secret scan: clean. 0 files scanned, 1 skipped.");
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
  assert.equal(result.secrets[0]!.file, path.join("notes", "secret.md.gz"));
  assert.deepEqual(
    result.unscanned.map((f) => f.file),
    [path.join("notes", "broken.md.gz")],
  );
  const { code, lines } = await run(dir, ["notes"]);
  assert.equal(code, 1);
  assert.match(lines[0]!, /^✗ Secret scan: 1 finding in 1 file\./);
  const broken = await run(dir, ["notes/broken.md.gz"]);
  assert.equal(broken.code, 0);
  assert.match(broken.lines[0]!, /^! Secret scan: no secrets in the files it could check, but 1 file not checked\./);
  assert.ok(broken.lines.some((l) => l.includes("notes/broken.md.gz") || l.includes("notes\\broken.md.gz")));
});
