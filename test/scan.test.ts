import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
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
  write("raw/transcript.jsonl", `{"t":"${FAKE_TOKEN}"}\n`);
  write(".env", `TOKEN=${FAKE_TOKEN}\n`);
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
  assert.equal(lines[0], "✓ Secret scan: clean. 2 files scanned, 3 skipped.");
  assert.match(lines[1]!, /excluded: /);
});

test("a finding exits 1 and reports file, line and rule without the value", async () => {
  const dir = fixture();
  writeFileSync(path.join(dir, "notes", "deploy.md"), `line one\ntoken: ${FAKE_TOKEN}\n`);
  const { code, lines } = await run(dir);
  const out = lines.join("\n");
  assert.equal(code, 1);
  assert.match(lines[0]!, /^✗ Secret scan: 1 finding in 1 file\. 3 files scanned, 3 skipped\.$/);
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

  const env = await run(dir, [".env"]);
  assert.equal(env.code, 1);
  assert.ok(env.lines.includes("  .env"));
});

test("--exclude skips matching files and can be repeated; ! re-includes a built-in exclude", async () => {
  const dir = fixture();
  writeFileSync(path.join(dir, "notes", "deploy.md"), `token: ${FAKE_TOKEN}\n`);
  writeFileSync(path.join(dir, "old.txt"), `token: ${FAKE_TOKEN}\n`);
  assert.equal((await run(dir)).code, 1);
  assert.equal((await run(dir, ["--exclude", "deploy.md", "-e", "old.txt"])).code, 0);

  const reincluded = await run(dir, ["-e", "deploy.md", "-e", "old.txt", "-e", "!*.jsonl"]);
  assert.equal(reincluded.code, 1);
  assert.ok(reincluded.lines.includes(`  ${path.join("raw", "transcript.jsonl")}`));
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
  assert.ok(lines.some((l) => l.includes(".env") && l.includes("excluded by")));
});
