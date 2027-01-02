import assert from "node:assert/strict";
import { test } from "node:test";
import { parseArchiveConfig } from "../src/config.js";
import { scanFile } from "../src/archive/secrets.js";

// Tokens are assembled at runtime, like in secrets.test.ts.
const rep = (chars: string, n: number) => chars.repeat(Math.ceil(n / chars.length)).slice(0, n);
const MIXED = "aB3dE5gH7jK9mN1pQ";
const token = "ghp" + "_" + rep(MIXED, 36);
const b64 = (text: string | Buffer) => Buffer.from(text).toString("base64");
const scan = (text: string, depth?: number) => scanFile(Buffer.from(text), 1 << 20, true, undefined, depth);

test("a fake token base64-encoded inside a JSON string is found, at its own line, with a note", () => {
  const text = `{\n  "ok": 1,\n  "data": "${b64("GITHUB_TOKEN=" + token)}"\n}\n`;
  const { findings } = scan(text);
  assert.equal(findings.length, 1, JSON.stringify(findings));
  assert.equal(findings[0]!.rule, "github-token");
  assert.equal(findings[0]!.line, 3);
  assert.match(findings[0]!.description, /\(inside base64\)$/);
  assert.ok(!JSON.stringify(findings).includes(token));
});

test("a pasted .env file in base64 is found, URL-safe alphabet and missing padding included", () => {
  const env = Buffer.from("A=1\nB=2\nANTHROPIC" + "_KEY=" + token + "\n?>>>>");
  const urlSafe = env.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  assert.ok(scan("secret: " + urlSafe).findings.some((f) => f.rule === "github-token"));
});

test("a normal base64 string that decodes to binary produces no finding", () => {
  const binary = Buffer.from(Array.from({ length: 300 }, (_, i) => (i * 37 + 200) % 256));
  assert.deepEqual(scan("x " + b64(binary)).findings, []);
  // a long identifier is valid base64 characters but not text
  assert.deepEqual(scan("const name = 'ThisIsAVeryLongCamelCaseIdentifierNameForATest';").findings, []);
});

test("a 200 KB data:image blob produces no finding and is not decoded", () => {
  // decodes to text that holds a token: if it were decoded, it would be found
  const payload = b64(rep(token + " ", 150_000)).slice(0, 200_000);
  const text = `![x](data:image/png;base64,${payload})\n`;
  const start = process.hrtime.bigint();
  assert.deepEqual(scan(text).findings, []);
  assert.ok(Number(process.hrtime.bigint() - start) / 1e6 < 5000, "scan took too long");
  for (const mime of ["audio/mpeg", "video/mp4", "image/svg+xml"]) {
    assert.deepEqual(scan(`data:${mime};base64,${b64(token)}`).findings, [], mime);
  }
  // a text data: URL is decoded
  assert.equal(scan(`data:text/plain;base64,${b64(token)}`).findings.length, 1);
});

test("depth: 1 by default, up to 3 with archive.decodeDepth, 0 is off", () => {
  const twice = b64(b64("key " + token));
  const thrice = b64(twice);
  assert.deepEqual(scan(twice).findings.length, 0);
  assert.equal(scan(twice, 2).findings.length, 1);
  assert.equal(scan(b64("key " + token)).findings.length, 1);
  assert.equal(scan(thrice, 2).findings.length, 0);
  assert.equal(scan(thrice, 3).findings.length, 1);
  assert.equal(scan(b64("key " + token), 0).findings.length, 0);
});

test("a marker on the line still accepts the finding", () => {
  assert.deepEqual(scan(`# vefkit-allow\n${b64(token)}`).findings.length, 1);
  assert.deepEqual(scan(`${b64(token)} vefkit-allow`).findings, []);
});

test("short values are not decoded", () => {
  assert.deepEqual(scan("Zm9vYmFy " + b64("short")).findings, []);
});

test("the decoded-bytes limit stops decoding in a file, and the first lines still count", () => {
  const filler = b64(rep("x", 3 * 1024 * 1024)); // text, decoded, spends the budget
  const lines = [b64(token), filler, filler, filler, b64(token)];
  const found = scanFile(Buffer.from(lines.join("\n")), 64 << 20).findings;
  assert.deepEqual(found.map(f => f.line), [1]);
});

test("archive.decodeDepth is validated", () => {
  const parse = (decodeDepth?: unknown) =>
    parseArchiveConfig({ sources: [{ from: "/a", to: "a" }], ...(decodeDepth === undefined ? {} : { decodeDepth }) }, "/work");
  assert.equal(parse().decodeDepth, 1);
  assert.equal(parse(3).decodeDepth, 3);
  assert.equal(parse(0).decodeDepth, 0);
  for (const bad of [4, -1, 1.5, "2", null]) assert.throws(() => parse(bad), /archive\.decodeDepth must be a whole number from 0 to 3/);
});

test("a very long unbroken base64 run does not crash the scan", () => {
  // a regex over a run this long overflows V8's stack
  for (const text of ["A".repeat(8_000_000), `"image/png": "${rep("iVBORw0KGgo", 7_000_000)}"`, "data:foo;base64," + rep(MIXED, 6_000_000)]) {
    assert.deepEqual(scan(text).findings, []);
  }
});

test("hashes, paths, ids and JWT parts do not decode to text", () => {
  const hex = Array.from({ length: 200 }, (_, i) => ((i * 2654435761) >>> 0).toString(16).padStart(8, "0").repeat(8)).join("\n");
  const paths = "/Users/someone/Documents/project/src/archive/secrets/some-long-file-name.test.ts and ./node_modules/@scope/package-name/dist/index.js";
  const jwtParts = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4ifQ";
  assert.deepEqual(scan([hex, paths, jwtParts, "sha256-47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU="].join("\n"), 3).findings, []);
});

// ---- review of #211: filters, wrapped lines, the decode limit, baseline ----

import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildSecretRules } from "../src/archive/secrets.js";
import { MAX_DECODED_BYTES } from "../src/archive/base64.js";
import { scanCommand } from "../src/commands/scan.js";

const wrap = (text: string, width: number, eol = "\n") => b64(text).match(new RegExp(`.{1,${width}}`, "g"))!.join(eol);
const SAMPLE_AWS = "AKIA" + "IOSFODNN7" + "EXAMPLE";
const REAL_AWS = "AKIA" + "Q7ZX2M4N".repeat(2);

test("the sample filter and allowPatterns apply to decoded text, and suppressed counts them", () => {
  const rules = buildSecretRules({ disabledRules: [], allowPatterns: ["^ghp_aB3"], rules: [] });
  const sample = scanFile(Buffer.from(`k: ${b64("A=" + SAMPLE_AWS)}\n`), 1 << 20, true, rules);
  assert.deepEqual(sample.findings, []);
  assert.equal(sample.suppressed, 1);
  const allowed = scanFile(Buffer.from(`k: ${b64("T=" + token)}\n`), 1 << 20, true, rules);
  assert.deepEqual(allowed.findings, []);
  assert.equal(allowed.suppressed, 1);
  // a real value in the same file is still found, and the plain and decoded spelling of one dropped value count once
  const mixed = scanFile(Buffer.from(`${SAMPLE_AWS} ${b64(SAMPLE_AWS + " x")}\nz ${b64("A=" + REAL_AWS)}\n`), 1 << 20, true, rules);
  assert.deepEqual(mixed.findings.map((f) => f.line), [2]);
  assert.equal(mixed.suppressed, 1);
});

test("a token that crosses a line break of `base64` output (76 and 64 columns) is found on the first line", () => {
  for (const width of [76, 64]) {
    for (const eol of ["\n", "\r\n"]) {
      const body = "# notes\r\n".replace("\r\n", eol) + wrap("PAD=" + "x".repeat(width * 0.75 - 9) + "\nGITHUB_TOKEN=" + token + "\nEND=1\n", width, eol) + eol + "after" + eol;
      const text = body;
      const lines = text.split(/\r\n|\n/);
      const lineOfFirst = lines.findIndex((l) => l.length === width) + 1;
      const { findings } = scan(text);
      assert.equal(findings.length, 1, `${width} ${JSON.stringify(eol)} ${JSON.stringify(findings)}`);
      assert.equal(findings[0]!.line, lineOfFirst);
      assert.match(findings[0]!.description, /\(inside base64\)$/);
    }
  }
  // the token really straddles a break in this fixture
  const plain = "PAD=" + "x".repeat(76 * 0.75 - 9) + "\nGITHUB_TOKEN=" + token + "\nEND=1\n";
  const first = wrap(plain, 76).split("\n")[0]!;
  assert.ok(!scan(first).findings.length);
});

test("consecutive lines that are not full-width base64 are not joined", () => {
  // not after a name such as GITHUB_TOKEN=, where the first half is a finding of its own
  const half = b64("first note: " + token);
  const cut = Math.floor(half.length / 2) - (Math.floor(half.length / 2) % 4);
  // split at 40 columns: not a wrap width, so the break is not bridged
  assert.deepEqual(scan(half.slice(0, cut) + "\n" + half.slice(cut) + "\n").findings, []);
  // two separate values on consecutive 76-column lines are each decoded once, on the first line of the run
  const a = wrap("A=" + rep("q", 80), 76).split("\n")[0]!;
  assert.equal(a.length, 76);
  const two = `${a}\n${wrap("GITHUB_TOKEN=" + token + "  ", 76)}\n`;
  assert.equal(scan(two).findings.length, 1);
  // a long hex digest line next to others decodes to nothing and costs nothing
  assert.deepEqual(scan(["a".repeat(64), "b".repeat(64), "c".repeat(64)].join("\n")).findings, []);
});

test("wrapped runs are linear and the byte limit holds for the joined text", () => {
  const lines = Array.from({ length: 200_000 }, (_, i) => "A".repeat(75) + "QRSTUVWXYZ"[i % 10]);
  const start = process.hrtime.bigint();
  const big = scanFile(Buffer.from(lines.join("\n")), 64 << 20);
  assert.ok(Number(process.hrtime.bigint() - start) / 1e6 < 8000, "scan took too long");
  assert.ok(15_000_000 > MAX_DECODED_BYTES); // 200,000 lines decode to ~11 MB: over the limit
  assert.equal(big.unscanned, "base64 values over the decode limit");
});

test("a file that reaches the decode limit is not fully checked; below the limit it is clean", () => {
  const filler = b64(rep("x", 3 * 1024 * 1024));
  const over = scanFile(Buffer.from([filler, filler, filler].join("\n")), 64 << 20);
  assert.equal(over.unscanned, "base64 values over the decode limit");
  assert.equal(scanFile(Buffer.from(filler), 64 << 20).unscanned, null);
  assert.equal(scan("plain text\n").unscanned, null);
});

async function runScan(cwd: string, argv: string[] = []) {
  const lines: string[] = [];
  const code = await scanCommand.run({ argv, cwd, log: (line) => lines.push(line) });
  return { code, out: lines.join("\n") };
}

test("scan: a file over the decode limit is listed, never clean, in text and JSON", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vefkit-b64-"));
  // base64 of base64: each level spends the byte budget, so two levels of 4 MiB pass the 8 MiB limit under the 10 MB file limit
  writeFileSync(path.join(dir, "big.txt"), b64(b64(rep("x", 4 * 1024 * 1024))));
  writeFileSync(path.join(dir, "vefkit.config.json"), JSON.stringify({ archive: { sources: [{ from: "../notes", to: "notes" }], decodeDepth: 2 } }));
  const args = ["big.txt", "--config", "vefkit.config.json"];
  const text = await runScan(dir, args);
  assert.equal(text.code, 0);
  assert.ok(!/no secrets found|clean/i.test(text.out), text.out);
  assert.match(text.out, /1 path not checked/);
  assert.match(text.out, /big\.txt\s+\(base64 values over the decode limit\)/);
  const json = JSON.parse((await runScan(dir, [...args, "--format", "json"])).out);
  assert.notEqual(json.status, "clean");
  assert.deepEqual(json.unscanned, [{ file: "big.txt", reason: "base64 values over the decode limit" }]);
  // SARIF lists findings only (no unscanned section on main), so it carries no false finding either
  assert.deepEqual(JSON.parse((await runScan(dir, [...args, "--format", "sarif"])).out).runs[0].results, []);
});

test("baseline: a finding inside base64 is suppressed on the next scan, and the file holds no part of the secret", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vefkit-b64-"));
  mkdirSync(path.join(dir, "notes"));
  writeFileSync(path.join(dir, "notes", "k.md"), `x\n${wrap("GITHUB_TOKEN=" + token + "\n", 76)}\n`);
  assert.equal((await runScan(dir)).code, 1);
  assert.equal((await runScan(dir, ["--write-baseline"])).code, 0);
  const baseline = readFileSync(path.join(dir, ".vefkit-baseline.json"), "utf8");
  for (const len of [6, 12]) {
    for (let i = 0; i + len <= token.length; i++) assert.ok(!baseline.includes(token.slice(i, i + len)));
    for (let i = 0; i + len <= b64(token).length; i++) assert.ok(!baseline.includes(b64(token).slice(i, i + len)));
  }
  const after = await runScan(dir);
  assert.equal(after.code, 0);
  assert.match(after.out, /1 finding suppressed by baseline/);
});

test("a stray short line after wrapped base64 does not hide a token in the full-width lines", () => {
  const text = wrap("PAD=" + "x".repeat(40) + "\nGITHUB_TOKEN=" + token + "\n" + "y".repeat(200), 76);
  for (const after of ["---", "EOF", "abcd"]) {
    const found = scan(`${text}\n${after}\n`).findings;
    assert.equal(found.length, 1, after);
    assert.equal(found[0]!.line, 1);
  }
});
