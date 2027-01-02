import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { buildSecretRules, type SecretsConfig } from "../src/archive/secrets.js";
import { scanCommand, scanPaths, scanPathsParallel } from "../src/commands/scan.js";
import { MAX_WORKERS, PARALLEL_FROM, scanInParallel, workerCount } from "../src/scan-pool.js";

// assembled at runtime so no token-shaped string sits in the repository
const TOKEN = "ghp" + "_" + "aB3dE6gH9".repeat(4);
const OTHER = "ghp" + "_" + "zY8xW7vU6".repeat(4);

function fixture(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "vefkit-parallel-"));
  const write = (rel: string, content: string | Uint8Array) => {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), content);
  };
  for (let i = 0; i < 60; i++) write(`notes/d${i % 7}/n${i}.md`, `# ${i}\n${"text\n".repeat(i * 20)}${i % 9 ? "" : `token: ${TOKEN}\n`}`);
  write("notes/two.md", `a ${TOKEN}\nb ${OTHER}\nticket ACME-1234567890\n`);
  write("notes/encoded.md", Buffer.from(`token=${OTHER} and some more text`).toString("base64"));
  write("notes/log.gz", gzipSync(`x\n${TOKEN}\n`));
  write("notes/broken.gz", Buffer.from([0x1f, 0x8b, 8, 0, 0]));
  write("notes/picture.bin", Buffer.from([0x89, 0x50, 0, 1, 2]));
  write("notes/latin1.txt", Buffer.from("caf\u00e9\n", "latin1"));
  write("notes/empty.md", "");
  write("notes/large.log", Buffer.alloc(10 * 1024 * 1024 + 1, "a"));
  write("notes/ignored.md", TOKEN);
  write("notes/.gitignore", "ignored.md\n[ab].md\n");
  write("notes/.claude/settings.local.json", JSON.stringify({ permissions: { allow: [`Bash(curl -H "Authorization: Bearer ${TOKEN}" x)`] } }));
  write("notes/node_modules/x/i.js", TOKEN);
  if (process.platform !== "win32") {
    symlinkSync("two.md", path.join(dir, "notes/link.md"));
    write("notes/locked.md", TOKEN);
    chmodSync(path.join(dir, "notes/locked.md"), 0);
  }
  return dir;
}

test("the result of a parallel scan is the result of a plain one, whatever the config", async () => {
  const dir = fixture();
  const none: SecretsConfig = { disabledRules: [], rules: [] };
  const configs: (SecretsConfig | undefined)[] = [
    undefined,
    { ...none, rules: [{ id: "ticket", description: "Ticket", pattern: "acme-\\d{10}", flags: "i" }] },
    { ...none, disabledRules: ["github-token"] },
    { ...none, allowPatterns: ["zY8xW7vU6"] },
  ];
  for (const secrets of configs) {
    for (const [decodeDepth, gitignore] of [[undefined, false], [0, true]] as const) {
      const run = (heard: string[]): Parameters<typeof scanPaths> => [
        ["notes", "notes/two.md", "notes/ignored.md"], dir, ["*.txt"], false, gitignore,
        (where, pattern) => heard.push(`${where} ${pattern}`), (where, reason) => heard.push(`${where} ${reason}`),
        buildSecretRules(secrets), decodeDepth, secrets,
      ];
      const [plainHeard, parallelHeard]: [string[], string[]] = [[], []];
      const plain = scanPaths(...run(plainHeard));
      const parallel = await scanPathsParallel(run(parallelHeard), () => 3);
      assert.deepEqual(parallel, plain);
      assert.deepEqual(parallelHeard, plainHeard);
      assert.ok(plain.secrets.length > 0 || secrets?.disabledRules.length, "the fixture has findings to compare");
    }
  }
});

test("a small scan starts no thread, and their number has a limit", () => {
  assert.equal(workerCount(PARALLEL_FROM - 1, 1000, 12), 0);
  assert.equal(workerCount(1 << 30, 1, 12), 0, "one file cannot be split");
  assert.equal(workerCount(1 << 30, 1000, 2), 0, "one thread would only replace the main one");
  assert.equal(workerCount(1 << 30, 1000, 64), MAX_WORKERS);
  assert.equal(workerCount(PARALLEL_FROM, 1000, 12), 2);
});

test("a thread that fails ends the run with an error instead of leaving files unchecked", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vefkit-parallel-"));
  const jobs = Array.from({ length: 4 }, (_, i) => ({ key: `${i}`, input: { file: path.join(dir, `${i}`) }, size: 1 << 20 }));
  const script = (name: string, code: string) => {
    writeFileSync(path.join(dir, name), code);
    return pathToFileURL(path.join(dir, name));
  };
  const scan = (url: URL) => scanInParallel(jobs, { maxBytes: 1 << 20 }, 2, url);
  const listen = 'import { parentPort } from "node:worker_threads"; parentPort.on("message", () => {';
  await assert.rejects(scan(script("throws.mjs", `${listen} throw new Error("boom"); });`)), /a worker thread failed: boom/);
  await assert.rejects(scan(script("exits.mjs", `${listen} process.exit(0); });`)), /a worker thread stopped early/);
  await assert.rejects(scan(pathToFileURL(path.join(dir, "missing.mjs"))), /a worker thread failed/);
});

test("scan: a folder large enough for threads reports the same as its files one by one", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vefkit-parallel-"));
  for (let i = 0; i < 12; i++) {
    writeFileSync(path.join(dir, `f${String(i).padStart(2, "0")}.md`), `${"a line of text\n".repeat(55_000)}${i % 4 ? "" : `ACME-1234567890 ${TOKEN}`}\n`);
  }
  const config = { secrets: { rules: [{ id: "ticket", description: "Ticket", pattern: "ACME-\\d{10}" }] } };
  writeFileSync(path.join(dir, "vefkit.config.json"), JSON.stringify(config));
  const lines: string[] = [];
  const code = await scanCommand.run({ argv: [".", "-c", "vefkit.config.json", "--format", "json"], cwd: dir, log: (l) => lines.push(l) });
  const report = JSON.parse(lines.join("\n"));
  assert.equal(code, 1);
  assert.equal(report.scanned, 13);
  assert.deepEqual(
    report.secrets.map((s: { file: string; line: number; rule: string }) => `${s.file}:${s.line} ${s.rule}`),
    ["f00.md", "f04.md", "f08.md"].flatMap((f) => [`${f}:55001 github-token`, `${f}:55001 ticket`]),
  );
});
