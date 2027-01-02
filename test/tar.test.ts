import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { deflateRawSync, gzipSync } from "node:zlib";
import { scanFile } from "../src/archive/secrets.js";
import { isTar, readTar } from "../src/archive/tar.js";
import { scanCommand } from "../src/commands/scan.js";

// assembled at runtime so no token-shaped string sits in the repository
const TOKEN = "ghp" + "_" + "aB3dE6gH9".repeat(4);
const OTHER = "ghp" + "_" + "zY9wV6tS3".repeat(4);
const LIMIT = 1 << 20;

interface Made {
  name: string;
  data?: string | Uint8Array;
  type?: string;
  prefix?: string;
  /** GNU writes "ustar  " and no prefix */
  gnu?: boolean;
  /** the size field, when it should not fit the data */
  claims?: number;
  /** what fills the last block */
  filler?: string;
}

/** One header and its data, the way POSIX lays them out. */
function entry({ name, data = "", type = "0", prefix = "", gnu, claims, filler = "\0" }: Made): Buffer {
  const body = Buffer.from(data as Uint8Array);
  const header = Buffer.alloc(512);
  header.write(name, 0, 100);
  header.write("0000644\x000000000\x000000000\x00", 100);
  header.write((claims ?? body.length).toString(8).padStart(11, "0"), 124);
  header.write("00000000000", 136);
  header.write("        ", 148);
  header.write(type, 156);
  header.write(gnu ? "ustar  \0" : "ustar\x0000", 257);
  header.write(prefix, 345, 155);
  header.write(header.reduce((a, b) => a + b, 0).toString(8).padStart(6, "0") + "\0 ", 148);
  return Buffer.concat([header, body, Buffer.alloc((512 - (body.length % 512)) % 512, filler)]);
}
const tar = (...entries: Made[]) => Buffer.concat([...entries.map(entry), Buffer.alloc(1024)]);
const pax = (key: string, value: string): Made => {
  const body = ` ${key}=${value}\n`;
  let length = Buffer.byteLength(body);
  length += String(length + String(length).length).length;
  return { name: "PaxHeader", type: "x", data: length + body };
};

const LONG = `${Array.from({ length: 199 }, (_, i) => `line ${i} of a report`).join("\n")}\ntoken: ${TOKEN}\n`;
const places = (buf: Uint8Array) => scanFile(buf, LIMIT).findings.map((f) => [f.rule, f.member, f.line]);
const reason = (buf: Uint8Array, limit = LIMIT) => scanFile(buf, limit).unscanned ?? "";

test("a finding names the file in a .tar and a .tar.gz, and its line there", () => {
  const made = tar({ name: "in/", type: "5" }, { name: "in/first.md", data: "one\ntwo\n" }, { name: "in/a.txt", data: LONG }, { name: "in/z.md", data: "last\n" });
  for (const buf of [made, gzipSync(made)]) {
    assert.deepEqual(places(buf), [["github-token", "in/a.txt", 200]]);
    assert.equal(reason(buf), "");
  }
});

test("megabytes of zeros after the files do not end the scan", () => {
  const made = Buffer.concat([tar({ name: "in/a.txt", data: LONG }), Buffer.alloc(12_000_000)]);
  assert.deepEqual(scanFile(made, made.length).findings.map((f) => [f.rule, f.member, f.line]), [["github-token", "in/a.txt", 200]]);
});

test("a clean archive counts as scanned, one with only pictures or folders as binary", () => {
  const picture = { name: "a.png", data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]) };
  assert.deepEqual(scanFile(tar({ name: "a.txt", data: "hello" }, picture), LIMIT), { findings: [], suppressed: 0, unscanned: null });
  assert.equal(reason(tar(picture)), "binary");
  assert.equal(reason(tar({ name: "in/", type: "5" })), "binary");
});

test("long names: the prefix field, a pax record and a GNU record", () => {
  const long = `${"folder/".repeat(30)}notes.md`;
  assert.deepEqual(places(tar({ name: "notes.md", prefix: "a/b", data: TOKEN })), [["github-token", "a/b/notes.md", 1]]);
  assert.deepEqual(places(tar(pax("path", long), { name: "cut", data: TOKEN }, { name: "b", data: OTHER })), [
    ["github-token", long, 1],
    ["github-token", "b", 1],
  ]);
  assert.deepEqual(places(tar({ name: "././@LongLink", type: "L", data: `${long}\0`, gnu: true }, { name: "cut", data: TOKEN, gnu: true })), [
    ["github-token", long, 1],
  ]);
  // the field after the magic word is not a prefix in the GNU format
  assert.deepEqual(places(tar({ name: "a.md", prefix: "0001234", data: TOKEN, gnu: true })), [["github-token", "a.md", 1]]);
});

test("recognised by its header and not by its name; text that mentions ustar is text", () => {
  assert.ok(isTar(tar({ name: "a", data: "x" })));
  const damaged = tar({ name: "a", data: "x" });
  damaged[0]! ^= 1;
  assert.ok(!isTar(damaged));
  assert.ok(!isTar(Buffer.from("x".repeat(257) + "ustar" + "x".repeat(400))));
  assert.ok(!isTar(new Uint8Array()));
});

test("nothing is lost: a secret anywhere in the archive is found, where a file cannot be named too", () => {
  const hidden: Record<string, Buffer> = {
    "a file name": tar({ name: `${TOKEN}.txt`, data: "x" }),
    "a pax record": tar(pax("comment", TOKEN), { name: "a", data: "x" }),
    "a global pax record": tar({ name: "g", type: "g", data: `60 comment=${TOKEN}\n` }, { name: "a", data: "x" }),
    "the filler of a block": tar({ name: "a", data: "x", filler: ` ${TOKEN} ` }, { name: "b", data: "y" }),
    "the filler after a record": tar({ name: "L", type: "L", data: "n", filler: ` ${TOKEN} ` }, { name: "b", data: "y" }),
    "data after a folder": Buffer.concat([entry({ name: "d/", type: "5" }), Buffer.from(TOKEN.padEnd(512)), tar({ name: "b", data: "y" })]),
    "data of a link": tar({ name: "l", type: "1", data: TOKEN }, { name: "b", data: "y" }),
    "a sparse file": tar({ name: "s", type: "S", data: TOKEN }, { name: "b", data: "y" }),
    "an unknown type": tar({ name: "u", type: "Z", data: TOKEN }),
    "after the end": Buffer.concat([tar({ name: "a", data: "x" }), Buffer.from(`${TOKEN}\n`)]),
  };
  for (const [what, buf] of Object.entries(hidden)) assert.equal(scanFile(buf, LIMIT).findings.length, 1, what);
  for (const what of ["data after a folder", "data of a link", "a sparse file", "after the end"]) {
    assert.match(reason(hidden[what]!), /^tar file not fully checked: /, what);
  }
  // an archive put behind another one
  assert.deepEqual(places(Buffer.concat([tar({ name: "a", data: TOKEN }), tar({ name: "b", data: OTHER })])), [
    ["github-token", "a", 1],
    ["github-token", "b", 1],
  ]);
});

test("two files next to each other are never read as one text", () => {
  assert.deepEqual(places(tar({ name: "a", data: TOKEN.slice(0, 20) }, { name: TOKEN.slice(20), data: "x" })), []);
});

test("an archive inside is named and not opened", () => {
  assert.match(reason(tar({ name: "a.md", data: "x" }, { name: "b.gz", data: gzipSync("x") })), /another archive inside/);
  const zip = Buffer.concat([Buffer.from("PK\x03\x04", "latin1"), deflateRawSync("x")]);
  assert.match(reason(tar({ name: "a.md", data: "x" }, { name: "b.zip", data: zip })), /another archive inside/);
});

test("the size limit is for everything together, and the number of entries has one", () => {
  const big = tar({ name: "a.md", data: `${TOKEN}\n` }, { name: "b.log", data: "some text on a line\n".repeat(20_000) });
  const scan = scanFile(gzipSync(big), 100_000);
  assert.deepEqual(scan.findings.map((f) => f.member), ["a.md"]);
  assert.match(scan.unscanned!, /^gzip file not fully checked: larger than the size limit/);

  const names: string[] = [];
  const many = tar(...Array.from({ length: 5 }, (_, i) => ({ name: `${i}`, data: i === 4 ? TOKEN : "x" })));
  const read = readTar(many, ({ name }) => names.push(name), 3);
  assert.deepEqual(names, ["0", "1", "2"]);
  assert.deepEqual([...read.problems], ["more entries than the limit"]);
  assert.ok(read.rest.includes(TOKEN));
});

test("a damaged block does not hide the files after it, and a wrong size loses nothing", () => {
  const first = entry({ name: "a", data: "x" });
  first[3]! ^= 0xff;
  const damaged = Buffer.concat([entry({ name: "ok", data: "x" }), first, tar({ name: "b", data: TOKEN })]);
  assert.deepEqual(places(damaged), [["github-token", "b", 1]]);
  assert.match(reason(damaged), /corrupt/);
  for (const claims of [0, 1, 511, 5000, 1e9]) {
    const buf = Buffer.concat([entry({ name: "a", data: `${"x ".repeat(300)}${TOKEN}`, claims }), tar({ name: "b", data: OTHER })]);
    assert.equal(new Set(scanFile(buf, LIMIT).findings.map((f) => f.digest)).size, 2, `claims ${claims}`);
  }
});

test("an archive that is cut off or altered never throws, and a cut one does not pass as checked", () => {
  const whole = Buffer.concat([entry({ name: "a.md", data: LONG }), tar(pax("path", "long"), { name: "b", data: "y" })]);
  for (let n = 513; n < 512 + LONG.length; n += 97) {
    assert.match(reason(whole.subarray(0, n)), /^tar file not fully checked: corrupt$/, `cut at ${n}`);
  }
  const packed = gzipSync(whole);
  for (let n = 20; n < packed.length; n += 7) assert.match(reason(packed.subarray(0, n)), /^gzip file not fully checked: /);
  let seed = 7;
  const next = (max: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % max;
  for (let i = 0; i < 2000; i++) {
    const copy = Buffer.from(whole);
    for (let k = 0; k <= next(4); k++) copy[next(copy.length)] = next(256);
    scanFile(copy, LIMIT);
  }
});

test("many small entries and long runs without a header are read in linear time", () => {
  const started = performance.now();
  scanFile(Buffer.concat(Array.from({ length: 20_000 }, (_, i) => entry({ name: `${i}` }))), 1 << 30);
  scanFile(Buffer.concat([entry({ name: "a" }), Buffer.alloc(10 << 20, " ")]), 1 << 30);
  scanFile(Buffer.concat([entry({ name: "a" }), Buffer.alloc(10 << 20)]), 1 << 30);
  const ms = performance.now() - started;
  assert.ok(ms < 8_000, `took ${ms.toFixed(0)} ms`);
});

test("an archive made by the system's tar: text, JSON and SARIF name the file", { skip: spawnSync("tar", ["--version"]).status !== 0 }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vefkit-tar-"));
  const deep = `in/${"deep-folder-name/".repeat(7)}ünlü notes.md`;
  mkdirSync(path.dirname(path.join(dir, deep)), { recursive: true });
  writeFileSync(path.join(dir, "in/a.txt"), `${TOKEN}\n`);
  writeFileSync(path.join(dir, deep), `one\n${OTHER}\n`);
  execFileSync("tar", ["-czf", "x.tar.gz", "in"], { cwd: dir });
  assert.ok(readFileSync(path.join(dir, "x.tar.gz")).length > 0);
  const run = async (...argv: string[]) => {
    const lines: string[] = [];
    assert.equal(await scanCommand.run({ argv, cwd: dir, log: (l) => lines.push(l) }), 1);
    const out = lines.join("\n");
    assert.ok(!out.includes(TOKEN) && !out.includes(OTHER));
    return out;
  };
  assert.match(await run("x.tar.gz"), /in\/a\.txt line 1: GitHub token/);
  const rows = JSON.parse(await run("x.tar.gz", "--format", "json")).secrets as { member: string; line: number }[];
  assert.deepEqual(rows.map((r) => [r.member.normalize("NFC"), r.line]).sort(), [["in/a.txt", 1], [deep.normalize("NFC"), 2]].sort());
  const { results } = JSON.parse(await run("x.tar.gz", "--format", "sarif")).runs[0];
  assert.ok(results.some((r: { message: { text: string } }) => r.message.text.includes("in in/a.txt, line 1")));
});
