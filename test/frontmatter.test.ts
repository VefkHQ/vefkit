import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { discover, MAX_LINT_FILE_BYTES } from "../src/lint/discover.js";
import { headings, relativeLinks } from "../src/lint/markdown.js";
import { parseFrontmatter } from "../src/lint/frontmatter.js";

test("quoted descriptions decode escapes without changing the key line", () => {
  const examples = [
    ['"a \\"quoted\\" word"', 'a "quoted" word'],
    ['"line\\nbreak"', "line\nbreak"],
    ['"tab\\there"', "tab\there"],
    ['"back\\\\slash"', "back\\slash"],
    ["'it''s'", "it's"],
  ];
  for (const [raw, expected] of examples) {
    const result = parseFrontmatter("---\ndescription: " + raw + "\n---\n");
    assert.ok(result);
    assert.deepEqual(result.problems, []);
    assert.equal(result.entries.length, 1);
    assert.equal(result.entries[0]!.value, expected);
    assert.equal(result.entries[0]!.line, 2);
  }
});

test("broken quotes produce a problem on the key line and no value", () => {
  for (const raw of ['"unfinished', "'it's'", '"a "quoted" word"']) {
    const result = parseFrontmatter("---\nname: sample\ndescription: " + raw + "\n---");
    assert.ok(result);
    assert.deepEqual(result.problems.map(p => p.line), [3]);
    assert.deepEqual(result.entries.map(e => e.key), ["name"]);
  }
});

test("list items at the margin, a comment after a quote and a quote over two lines are read", () => {
  const text = ["---", 'name: "sample" # shown in the list', 'description: "first', '  second"', "allowed-tools:", "- Read", "- Grep", "license: MIT", "---"].join("\n");
  const result = parseFrontmatter(text);
  assert.ok(result);
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.entries.map(({ key, value, line }) => [key, value, line]), [
    ["name", "sample", 2],
    ["description", "first second", 3],
    ["allowed-tools", null, 5],
    ["license", "MIT", 8],
  ]);
  // --fix writes into this range: it must hold the value alone, and not exist for a value over two lines
  const range = result.entries[0]!.range!;
  assert.equal(text.slice(range.start, range.end), "sample");
  assert.equal(result.entries[1]!.range, undefined);
  // an item without a key that opens a list is still a problem
  assert.deepEqual(parseFrontmatter("---\nname: a\n- b\n---")!.problems.map((p) => p.line), [3]);
});

test("text below its key is read, and a map or list there is not taken for text", () => {
  const read = (lines: string) => {
    const result = parseFrontmatter(`---\n${lines}\n---`)!;
    assert.deepEqual(result.problems, [], lines);
    return result.entries[0]!.value;
  };
  for (const [lines, expected] of [
    ["a:\n  Reviews the diff.", "Reviews the diff."],
    ["a:\n  Reviews # the code\n  the diff.", "Reviews the diff."],
    ['a:\n  "Use: after\n  a change"', "Use: after a change"],
    ["a: # todo", ""],
    ["a: # todo\n  # later", ""],
    ["a:\n  b: c", null],
    ["a:\n  b:\n    - c", null],
    ['a:\n  "b": c', null],
    ["a:\n  - b", null],
    ["a:\n  [b, c]", null],
    [`a: "d" # it's "ok"`, "d"],
    ["a: 'it''s' # it's", "it's"],
  ] as const) assert.equal(read(lines), expected, lines);
  assert.equal(parseFrontmatter('---\na: "open \\" # x\n---')!.problems.length, 1);
});

test("BOM and CRLF preserve keys, decoded values and line numbers", () => {
  const text = "---\nname: sample\ndescription: 'it''s here'\n---\n";
  const entries = (input: string) => {
    const result = parseFrontmatter(input);
    assert.ok(result);
    assert.deepEqual(result.problems, []);
    return result.entries.map(({ key, value, line }) => ({ key, value, line }));
  };
  assert.deepEqual(entries("\uFEFF" + text), entries(text));
  assert.deepEqual(entries(text.replaceAll("\n", "\r\n")), entries(text));
});

test("discovery skips only files larger than the byte limit", t => {
  const root = mkdtempSync(path.join(tmpdir(), "vefkit-limit-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(path.join(root, "CLAUDE.md"), "x".repeat(MAX_LINT_FILE_BYTES + 1));
  writeFileSync(path.join(root, "AGENTS.md"), "x".repeat(MAX_LINT_FILE_BYTES));
  const result = discover(["CLAUDE.md", "AGENTS.md"], root);
  assert.deepEqual(result.skipped, [{ rel: "CLAUDE.md", reason: "larger than 1 MB" }]);
  assert.deepEqual(result.files.map(file => file.rel), ["AGENTS.md"]);
});

test("a long run of spaces is read in linear time", () => {
  const gap = " ".repeat(500_000);
  for (const text of [`---\nname: a${gap}b\n---\n`, `---\nname:\n  a${gap}b\n---\n`]) {
    const started = performance.now();
    assert.equal(parseFrontmatter(text)!.entries[0]!.value, `a${gap}b`);
    // quadratic work takes minutes here
    assert.ok(performance.now() - started < 5_000);
  }
});

test("links are found in linear time, and the column is the one of the target", () => {
  const links = (text: string) => relativeLinks([{ line: 1, text, fenced: false, language: "" }]).map(({ column, target }) => [column, target]);
  assert.deepEqual(links("See [a.md](a.md) and ![x [y](<b c.md> 'title')."), [[12, "a.md"], [30, "b c.md"]]);
  assert.deepEqual(links(String.raw`[a\](no.md) [b\\](yes.md) [c] (no.md) [d](no.md "x`), [[19, "yes.md"]]);
  const started = performance.now();
  for (const unit of ["[", "[a](", "[a](<", "`a` ", "[a](b.md \""]) links(unit.repeat(Math.floor(400_000 / unit.length)) + " x)");
  // quadratic work takes minutes here
  assert.ok(performance.now() - started < 10_000);
});

test("headings lose their closing hashes, in linear time", () => {
  const read = (text: string) => headings([{ line: 1, text, fenced: false, language: "" }])[0]?.text;
  for (const [text, title] of [["# A b ##", "A b"], ["## A#", "A#"], ["# A # b", "A # b"], ["# A \t#\t", "A"], ["## ##", "##"], ["#  ", undefined], ["#A", undefined]]) assert.equal(read(text!), title, text);
  const started = performance.now();
  assert.equal(read(`# a${" ".repeat(400_000)}b`), `a${" ".repeat(400_000)}b`);
  assert.ok(performance.now() - started < 5_000);
});
