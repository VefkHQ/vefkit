import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { deflateRawSync, gzipSync } from "node:zlib";
import { scanFile } from "../src/archive/secrets.js";
import { officeText } from "../src/archive/office-text.js";
import { isZip, readZip } from "../src/archive/zip.js";
import { scanCommand } from "../src/commands/scan.js";

// assembled at runtime so no token-shaped string sits in the repository
const TOKEN = "ghp" + "_" + "aB3dE6gH9".repeat(4);
const LIMIT = 1 << 20;

interface Made {
  name: string;
  data: string | Uint8Array;
  method?: number;
  /** general purpose flags; 1 = encrypted */
  flags?: number;
  /** leave the entry out of the index */
  hidden?: boolean;
  /** overwrite the unpacked size in the headers */
  claims?: number;
  /** bytes put after the compressed stream, inside the entry */
  tail?: string;
}

/** Builds a container in memory, the way the ZIP specification lays it out. */
function zip(entries: Made[], change: { count?: number; startShift?: number; comment?: string } = {}): Buffer {
  const files: Buffer[] = [];
  const index: Buffer[] = [];
  let at = 0;
  for (const e of entries) {
    const raw = Buffer.from(e.data as Uint8Array);
    const method = e.method ?? 8;
    const packed = Buffer.concat([method === 8 ? deflateRawSync(raw) : raw, Buffer.from(e.tail ?? "")]);
    const name = Buffer.from(e.name);
    const shared = Buffer.alloc(26);
    shared.writeUInt16LE(20, 0);
    shared.writeUInt16LE(e.flags ?? 0, 2);
    shared.writeUInt16LE(method, 4);
    shared.writeUInt32LE(0, 10);
    shared.writeUInt32LE(packed.length, 14);
    shared.writeUInt32LE(e.claims ?? raw.length, 18);
    shared.writeUInt16LE(name.length, 22);
    const local = Buffer.concat([Buffer.from("PK\x03\x04", "latin1"), shared, name, packed]);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(at, 10);
    if (!e.hidden) index.push(Buffer.concat([Buffer.from("PK\x01\x02\x14\x00", "latin1"), shared, tail, name]));
    files.push(local);
    at += local.length;
  }
  const list = Buffer.concat(index);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", 0, "latin1");
  end.writeUInt16LE(change.count ?? index.length, 8);
  end.writeUInt16LE(change.count ?? index.length, 10);
  end.writeUInt32LE(list.length, 12);
  end.writeUInt32LE(at + (change.startShift ?? 0), 16);
  end.writeUInt16LE((change.comment ?? "").length, 20);
  return Buffer.concat([...files, list, end, Buffer.from(change.comment ?? "")]);
}

const LONG = `${Array.from({ length: 199 }, (_, i) => `line ${i} of a report`).join("\n")}\ntoken: ${TOKEN}\n`;
const reason = (buf: Uint8Array, limit = LIMIT) => scanFile(buf, limit).unscanned ?? "";

test("a token in a deflated and in a stored entry is found once, with the entry and its line", () => {
  for (const method of [8, 0]) {
    const scan = scanFile(zip([{ name: "[Content_Types].xml", data: "<Types/>" }, { name: "word/document.xml", data: LONG, method }]), LIMIT);
    assert.deepEqual(scan.findings.map((f) => [f.rule, f.member, f.line]), [["github-token", "word/document.xml", 200]], `method ${method}`);
    assert.equal(scan.unscanned, null);
  }
});

const run = (text: string, format = "") => `<w:r>${format}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const docx = (body: string, name = "word/document.xml") =>
  scanFile(zip([{ name, data: `<?xml version="1.0"?>\n<w:document><w:body>${body}</w:body></w:document>` }]), LIMIT);
const [HEAD, TAIL] = [TOKEN.slice(0, 15), TOKEN.slice(15)];

test("a token split over text runs is found, in Word, PowerPoint and Excel", () => {
  const split = docx(`<w:p>${run("intro")}</w:p>\n<w:p>${run(`token ${HEAD}`)}<w:proofErr w:type="x"/>${run(TAIL, "<w:rPr><w:b/></w:rPr>")}</w:p>`);
  assert.deepEqual(split.findings.map((f) => [f.rule, f.member, f.line]), [["github-token", "word/document.xml", 3]]);
  const slide = `<a:p><a:r><a:t>${HEAD}</a:t></a:r><a:r><a:rPr b="1"/><a:t>${TAIL}</a:t></a:r></a:p>`;
  assert.equal(docx(slide, "ppt/slides/slide1.xml").findings.length, 1);
  assert.equal(docx(`<si><r><t>${HEAD}</t></r><r><rPr><b/></rPr><t>${TAIL}</t></r></si>`, "xl/sharedStrings.xml").findings.length, 1);
  // a text box is a paragraph inside a run of another one
  const box = `<w:p>${run(HEAD)}<w:r><w:txbxContent><w:p>${run("in the box")}</w:p></w:txbxContent></w:r>${run(TAIL)}</w:p>`;
  assert.equal(docx(box).findings.length, 1);
});

test("a token in one run is reported once, and paragraphs are never joined", () => {
  assert.equal(docx(`<w:p>${run(`token ${TOKEN} end`)}</w:p>`).findings.length, 1);
  assert.deepEqual(docx(`<w:p>${run(HEAD)}</w:p><w:p>${run(TAIL)}</w:p>`).findings, []);
  assert.deepEqual(docx(`<w:p>${run(HEAD)}<w:r><w:tab/></w:r>${run(TAIL)}</w:p>`).findings, []);
});

test("a marker in one paragraph does not accept a finding in another", () => {
  const scan = docx(`<w:p>${run("vefkit-allow")}</w:p><w:p>${run("text")}</w:p><w:p>${run(TOKEN)}</w:p>`);
  assert.equal(scan.findings.length, 1);
  assert.deepEqual(docx(`<w:p>${run(`${TOKEN} vefkit-allow`)}</w:p>`).findings, []);
});

test("officeText decodes entities, and broken XML neither throws nor takes long", () => {
  const text = (xml: string) => officeText(xml).lines.filter(Boolean);
  assert.deepEqual(text("<w:p><w:t>a &amp; &quot;b&quot; &#65;&#x42; &nope; &#0;</w:t></w:p>"), ['a & "b" AB &nope; &#0;']);
  assert.deepEqual(text("<w:p><w:t>a</w:t><w:br/><w:t>b</w:t><w:noBreakHyphen/><w:t>c</w:t></w:p>"), ["a", "b-c"]);
  assert.deepEqual(text("<w:p><!-- <w:t>no</w:t> --><w:t>yes</w:t><w:t/><w:p/></w:p></w:p>"), ["yes"]);
  assert.deepEqual(text("<w:p><w:t>cut off"), ["cut off"]);
  for (const broken of ["", "<", "<<<", "</w:p>", "<w:p", "<!--", "<w:p><w:t", "no xml", "<constructor/><w:p><toString/></w:p>"]) assert.deepEqual(text(broken), []);
  const started = performance.now();
  for (const part of ["<w:p>", "<w:t>", "<!--", "<", "&#", "<w:p>\n<w:t>x"]) officeText(part.repeat(1_000_000 / part.length));
  assert.ok(performance.now() - started < 1500, "the time grows with the size, not with its square");
});

test("a clean container counts as scanned, one with only pictures as binary", () => {
  assert.deepEqual(scanFile(zip([{ name: "a.txt", data: "hello\n".repeat(50) }]), LIMIT), { findings: [], suppressed: 0, unscanned: null });
  const picture = { name: "media/image1.png", data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]) };
  assert.equal(scanFile(zip([{ name: "a.txt", data: "hello" }, picture]), LIMIT).unscanned, null);
  assert.equal(scanFile(zip([picture]), LIMIT).unscanned, "binary");
  assert.equal(scanFile(zip([]), LIMIT).unscanned, "binary");
  assert.equal(scanFile(zip([{ name: "a.txt", data: "hello" }], { comment: "made by hand" }), LIMIT).unscanned, null);
});

test("the unpacked size is counted while inflating, whatever the headers claim", () => {
  const bomb = zip([{ name: "a.txt", data: Buffer.alloc(50 << 20, "a"), claims: 10 }]);
  assert.ok(bomb.length < LIMIT, "the container itself is small");
  const started = performance.now();
  assert.match(reason(bomb), /larger than the size limit once unpacked/);
  assert.ok(performance.now() - started < 5000);
  // the limit is for all entries together
  const half = { data: Buffer.alloc(600, "a") };
  assert.match(reason(zip([{ name: "1", ...half }, { name: "2", ...half }]), 1000), /larger than the size limit/);
  assert.equal(reason(zip([{ name: "1", ...half }, { name: "2", ...half }]), 1200), "");
  // what was read before the limit is still reported
  const partly = scanFile(zip([{ name: "1", data: TOKEN }, { name: "2", ...half }]), 500);
  assert.equal(partly.findings.length, 1);
  assert.match(partly.unscanned!, /larger than the size limit/);
});

test("the first part of an entry over the limit is scanned, and damaged entries do not multiply the work", () => {
  const filler = "some text on a line\n".repeat(5000);
  for (const method of [8, 0]) {
    const scan = scanFile(zip([{ name: "a.log", data: `${TOKEN}\n${filler}`, method }]), 50_000);
    assert.deepEqual([...new Set(scan.findings.map((f) => f.rule))], ["github-token"]);
    assert.match(scan.unscanned!, /larger than the size limit/);
  }
  // each would inflate to 1 MB before it fails
  const bad = { data: Buffer.alloc(1 << 20, "a\n"), tail: "x" };
  const many = zip(Array.from({ length: 300 }, (_, i) => ({ name: `${i}`, ...bad })));
  let bytes = 0;
  readZip(many, LIMIT * 3, ({ data }) => (bytes += data.length));
  assert.ok(bytes <= LIMIT * 3);
});

test("what cannot be read is named, never passed as clean", () => {
  const plain = { name: "a.txt", data: "hello hello hello" };
  assert.match(reason(zip([plain, { ...plain, flags: 1 }])), /encrypted entries/);
  assert.match(reason(zip([plain, { ...plain, method: 9 }])), /unsupported compression method/);
  assert.match(reason(zip([plain, { name: "in.zip", data: zip([plain]) }])), /another archive inside/);
  assert.match(reason(zip([plain, { name: "in.gz", data: gzipSync("x") }])), /another archive inside/);
  assert.match(reason(zip([plain], { count: 0xffff })), /ZIP64/);
  assert.match(reason(zip([plain], { count: 2 })), /corrupt/);
  assert.match(reason(zip([plain], { startShift: 5 })), /corrupt/);
  assert.match(reason(zip([plain, { ...plain, tail: "after the stream" }])), /corrupt/);
  assert.match(reason(zip([plain, { name: "b.txt", data: LONG, hidden: true }])), /data its index does not list/);
  assert.match(reason(zip([{ name: "b.txt", data: LONG, hidden: true }])), /data its index does not list/);
  // an entry that cannot be read does not hide the others
  assert.equal(scanFile(zip([{ ...plain, flags: 1 }, { name: "b.txt", data: LONG }]), LIMIT).findings.length, 1);
});

test("the local header and the index must agree on the compression method", () => {
  const buf = zip([{ name: "a.txt", data: LONG }]);
  buf.writeUInt16LE(0, buf.lastIndexOf("PK\x01\x02", undefined, "latin1") + 10);
  assert.match(reason(buf), /corrupt/);
});

test("overlapping entries are read once, and the number of entries has a limit", () => {
  const buf = zip([{ name: "a.txt", data: "hello" }, { name: "b.txt", data: "world" }]);
  const second = buf.lastIndexOf("PK\x01\x02", undefined, "latin1");
  buf.writeUInt32LE(0, second + 42);
  let calls = 0;
  const problems = readZip(buf, LIMIT, () => calls++);
  assert.equal(calls, 1);
  assert.ok(problems.has("overlapping entries"));

  calls = 0;
  const many = zip(Array.from({ length: 5 }, (_, i) => ({ name: `${i}`, data: "x" })));
  assert.deepEqual([...readZip(many, LIMIT, () => calls++, 3)], ["more entries than the limit"]);
  assert.equal(calls, 3);
});

test("a truncated or damaged container neither throws nor passes as fully checked", () => {
  const whole = zip([{ name: "a.txt", data: LONG }, { name: "b.txt", data: "x", method: 0 }]);
  for (let n = 4; n < whole.length; n++) {
    assert.match(reason(whole.subarray(0, n)), /^ZIP file not fully checked: /, `cut at ${n}`);
  }
  let seed = 7;
  const next = (max: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % max;
  for (let i = 0; i < 3000; i++) {
    const damaged = Buffer.from(whole);
    for (let k = 0; k <= next(3); k++) damaged[4 + next(damaged.length - 4)] = next(256);
    assert.ok(isZip(damaged));
    scanFile(damaged, LIMIT);
  }
});

test("scan: text, JSON and SARIF name the entry, with control characters escaped", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vefkit-zip-"));
  writeFileSync(path.join(dir, "report.docx"), zip([{ name: "word/\x1b[2Kdoc.xml", data: LONG }]));
  const run = async (...argv: string[]) => {
    const lines: string[] = [];
    const code = await scanCommand.run({ argv, cwd: dir, log: (l) => lines.push(l) });
    const out = lines.join("\n");
    assert.equal(code, 1);
    assert.ok(!out.includes(TOKEN) && !out.includes("\x1b"));
    return out;
  };
  assert.match(await run("report.docx"), /report\.docx\n {4}word\/\\x1b\[2Kdoc\.xml line 200: GitHub token \[github-token\]/);
  const [row] = JSON.parse(await run("--format", "json")).secrets;
  assert.deepEqual([row.file, row.member, row.line], ["report.docx", "word/\x1b[2Kdoc.xml", 200]);
  const [result] = JSON.parse(await run("--format", "sarif")).runs[0].results;
  assert.match(result.message.text, /in word\/\\x1b\[2Kdoc\.xml, line 200/);
  assert.equal(result.locations[0].physicalLocation.region, undefined);
});
