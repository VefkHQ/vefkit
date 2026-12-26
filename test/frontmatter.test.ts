import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { discover, MAX_LINT_FILE_BYTES } from "../src/lint/discover.js";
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
