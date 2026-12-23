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
  assert.equal(scan("secret: " + urlSafe).findings[0]?.rule, "github-token");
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
