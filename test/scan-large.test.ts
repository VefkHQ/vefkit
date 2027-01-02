import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { gzipSync } from "node:zlib";
import { scanLargeText } from "../src/archive/scan-large.js";
import { scanFile, SECRET_RULES } from "../src/archive/secrets.js";
import { scanCommand, scanPaths, scanPathsParallel } from "../src/commands/scan.js";

// assembled at runtime so no token-shaped string sits in the repository
const token = (n: number) => "ghp" + "_" + `aB3dE6gH9${n}xYz`.padEnd(36, "kQ7wR2").slice(0, 36);
const MB = 1024 * 1024;

function folder(t: TestContext) {
  const dir = mkdtempSync(path.join(tmpdir(), "vefkit-large-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, put: (name: string, content: string | Uint8Array) => (writeFileSync(path.join(dir, name), content), path.join(dir, name)) };
}

test("a file read in pieces gives the findings of the file read at once", (t) => {
  const { put } = folder(t);
  const filler = (i: number) => `${i} ${"some text çğ ".repeat(i % 90)}`;
  for (const eol of ["\n", "\r\n"]) {
    const lines = Array.from({ length: 4000 }, (_, i) => (i % 37 === 0 ? `key ${token(i)}` : i % 101 === 0 ? `${token(i)} vefkit-allow` : filler(i)));
    // a private key that lies across many pieces at every possible place
    for (let i = 50; i < 3900; i += 211) lines[i] = `-----BEGIN ${"RSA PRIVATE"} KEY-----`;
    const text = lines.join(eol);
    const file = put("a.jsonl", text);
    const whole = scanFile(Buffer.from(text), Infinity);
    assert.ok(whole.findings.length > 100);
    for (const piece of [1, 999, 20_000, 70_001, 10 * MB]) {
      const scan = scanLargeText(file, SECRET_RULES, undefined, piece)!;
      assert.deepEqual(scan.findings, whole.findings, `${piece} bytes`);
      assert.equal(scan.unscanned, null);
    }
  }
});

test("a line longer than a piece is read as one, and one over the limit is cut and said to be", (t) => {
  const { put } = folder(t);
  const file = put("a.jsonl", `{"a":1}\n{"text":"${"x ".repeat(100_000)}${token(1)}"}\n${token(2)}`);
  const scan = scanLargeText(file, SECRET_RULES, undefined, 1000)!;
  assert.deepEqual([scan.findings.map((f) => f.line), scan.unscanned], [[2, 3], null]);
  const cut = scanLargeText(file, SECRET_RULES, undefined, 1000, 50_000)!;
  assert.deepEqual(cut.findings.map((f) => f.line), [2, 3]);
  assert.match(cut.unscanned!, /^a line over .* was checked in parts$/);
});

test("--max-size checks large text, on threads too, and lists what is not text", async (t) => {
  const { dir, put } = folder(t);
  const big = Buffer.alloc(11 * MB, "a line of text\n");
  put("session.jsonl", Buffer.concat([big, Buffer.from(`\nkey ${token(3)}\n`)]));
  put("notes.md", token(4));
  put("video.raw", Buffer.concat([Buffer.from([0, 1, 2, 0]), big]));
  put("dump.gz", Buffer.concat([gzipSync("x"), big]));
  put("huge.log", Buffer.alloc(13 * MB, "b\n"));
  const args: Parameters<typeof scanPaths> = [["."], dir, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, 12 * MB];
  const plain = scanPaths(...args);
  assert.deepEqual(await scanPathsParallel([...args], () => 2), plain);
  const line = 1 + Math.ceil((11 * MB) / 15) ;
  assert.deepEqual(plain.secrets.map((s) => [s.file, s.findings[0]!.line]), [["notes.md", 1], ["session.jsonl", line]]);
  assert.deepEqual(plain.unscanned.map((u) => [u.file, u.reason.replace(/\(.*\)/, "()")]).sort(), [
    ["dump.gz", "larger than 10.0 MB (), not plain text"],
    ["huge.log", "larger than 12.0 MB ()"],
    ["video.raw", "larger than 10.0 MB (), not plain text"],
  ]);

  const run = async (...argv: string[]) => {
    const out: string[] = [];
    const code = await scanCommand.run({ argv, cwd: dir, log: (line) => out.push(line) });
    return { code, out: out.join("\n") };
  };
  const before = await run("session.jsonl");
  assert.equal(before.code, 0);
  assert.match(before.out, /raise the limit: --max-size 2GB/);
  const after = await run("session.jsonl", "--max-size", "2GB");
  assert.equal(after.code, 1);
  assert.doesNotMatch(after.out, /--max-size/);
  // no limit helps here, so none is suggested
  assert.doesNotMatch((await run("video.raw", "--max-size", "2GB")).out, /--max-size/);
  await assert.rejects(run("--max-size", "lots"), /--max-size: invalid size: "lots"/);
  await assert.rejects(run("--staged", "--max-size", "1GB"), /cannot be combined/);
});
