import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
// @ts-expect-error a plain .mjs script without type declarations
import { annotation, describe, list, readInputs, run, summary } from "../../action/run.mjs";

// the CLI this test run was compiled from, so no test needs npm or the network
const CLI = path.join(process.cwd(), ".test-build", "src", "cli.js");
const TOKEN = "ghp_" + "Zq8Kp3Wx9Lm2Vb7Nc4Td5Yh6Rj1Fs0Gu8Ae2";

function runAction(env: Record<string, string>): { code: number; out: string[] } {
  const out: string[] = [];
  const code = run({ VEFKIT_VERSION: "0.2.0", ...env }, (line: string) => out.push(line), () => CLI);
  return { code, out };
}

test("action: a finding fails the step and is annotated on its file and line, without the secret", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "vefkit-action-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(path.join(root, "notes, old.md"), `one\nkey ${TOKEN}\n`);
  const { code, out } = runAction({ VEFKIT_PATH: root });
  assert.equal(code, 1);
  // the log names file and line in plain text, with commands switched off
  assert.match(out[0]!, /^::stop-commands::/);
  assert.match(out[1]!, /notes, old\.md:2  error  \[github-token\]  GitHub token ghp_\*{8} \(40 chars\)$/);
  assert.match(out[3]!, /^::error file=.*notes%2C old\.md,line=2,title=vefkit github-token::GitHub token ghp_\*{8} \(40 chars\)/);
  assert.equal(out.at(-1), "vefkit scan: findings 1, files scanned 1, skipped 0");
  assert.ok(!out.join("\n").includes(TOKEN.slice(4)));
  // a pattern in "args" reaches the command as one argument
  assert.equal(runAction({ VEFKIT_PATH: root, VEFKIT_ARGS: "--exclude=notes, *.md" }).code, 0);
});

test("action: lint errors fail the step, warnings do not", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "vefkit-action-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, "ok"));
  writeFileSync(path.join(root, "CLAUDE.md"), "See @missing.md\n");
  writeFileSync(path.join(root, "ok", "CLAUDE.md"), "Run the tests.\n");
  const failed = runAction({ VEFKIT_COMMAND: "lint", VEFKIT_PATH: root });
  assert.equal(failed.code, 1);
  assert.match(failed.out.find((line) => line.startsWith("::error"))!, /^::error file=.*CLAUDE\.md,line=1,title=vefkit memory\/broken-reference::/);
  assert.equal(runAction({ VEFKIT_COMMAND: "lint", VEFKIT_PATH: path.join(root, "ok") }).code, 0);
  const report = { files: ["a"], findings: [{ file: "a", line: 1, severity: "warning", rule: "r", message: "m" }], skipped: [], errors: 0, warnings: 1 };
  assert.match(describe("lint", report)[0], /^::warning file=a,line=1,title=vefkit r::m$/);
});

test("action: files that were not checked are shown as warnings", () => {
  const report = { secrets: [], unscanned: [{ file: "big.log", reason: "over 10 MB" }], notices: [], scanned: 0, skipped: 1 };
  assert.equal(describe("scan", report)[0], "::warning file=big.log,title=vefkit%3A not checked::Not checked for secrets: over 10 MB");
});

test("action: a finding inside a container names the entry and sets no line on the file", () => {
  const finding = { file: "report.docx", member: "word/document.xml", line: 200, rule: "github-token", description: "GitHub token", preview: "ghp_********" };
  const report = { secrets: [finding], unscanned: [], notices: [], scanned: 1, skipped: 0 };
  assert.match(describe("scan", report)[0]!, /^::error file=report\.docx,title=vefkit github-token::word\/document\.xml line 200: GitHub token /);
});

test("action: names and messages from the repository cannot start a workflow command", () => {
  const line = annotation("error", { file: "a\n::add-path::x", line: 1, title: "t", message: "m\r\n::error::y %0A" });
  assert.equal(line, "::error file=a%0A%3A%3Aadd-path%3A%3Ax,line=1,title=t::m%0D%0A::error::y %250A");
  // plain text of the CLI is printed with commands switched off
  const { code, out } = runAction({ VEFKIT_PATH: "::error::missing" });
  assert.equal(code, 2);
  const token = /^::stop-commands::([0-9a-f-]{36})$/.exec(out[0]!)?.[1];
  assert.ok(token);
  assert.equal(out[2], `::${token}::`);
});

test("action: bad inputs stop with exit code 2 before anything is installed", () => {
  const version = "0.2.0";
  for (const env of [
    { VEFKIT_VERSION: "1; id" },
    { VEFKIT_VERSION: "^0.2.0" },
    { VEFKIT_VERSION: "" },
    { VEFKIT_VERSION: version, VEFKIT_COMMAND: "archive" },
    { VEFKIT_VERSION: version, VEFKIT_ARGS: "--write-baseline" },
    { VEFKIT_VERSION: version, VEFKIT_ARGS: "--format=text" },
    { VEFKIT_VERSION: version, VEFKIT_ARGS: "--" },
  ]) {
    const out: string[] = [];
    const code = run(env, (line: string) => out.push(line), () => assert.fail("must not install"));
    assert.equal(code, 2, JSON.stringify(env));
    assert.doesNotMatch(out.join("\n"), /must not install/);
  }
  assert.deepEqual(readInputs({ VEFKIT_VERSION: version, VEFKIT_PATH: "docs\n my notes \n", VEFKIT_ARGS: "--gitignore\n" }).argv, [
    "scan", "--format", "json", "--gitignore", "--", "docs", "my notes",
  ]);
});

test("action.yml installs the version of this release and passes inputs through the environment only", () => {
  const text = readFileSync("action.yml", "utf8");
  const { version, files } = JSON.parse(readFileSync("package.json", "utf8")) as { version: string; files: string[] };
  assert.ok(text.includes(`default: "${version}"`), "raise the default version in action.yml with package.json");
  assert.doesNotMatch(text.slice(text.indexOf("      run:")), /\$\{\{/);
  assert.ok(!files.some((entry) => entry.startsWith("action")), "the action is not part of the npm package");
});

test("action: a run that found no file says so", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "vefkit-action-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { code, out } = runAction({ VEFKIT_PATH: root });
  assert.equal(code, 0);
  assert.match(out[0]!, /^::warning title=vefkit%3A nothing checked::No file was found to scan\. Run actions\/checkout/);
});

test("action: an option and its value on one line are refused with the right spelling", () => {
  assert.throws(() => readInputs({ VEFKIT_VERSION: "0.2.0", VEFKIT_ARGS: "--exclude docs/" }), /one option per line.*write --exclude=docs\//);
  // a space inside the value is fine
  assert.ok(readInputs({ VEFKIT_VERSION: "0.2.0", VEFKIT_ARGS: "--exclude=my docs/" }).argv.includes("--exclude=my docs/"));
});

test("action: -h is refused inside a group of short flags too, and a value that holds an h is not", () => {
  for (const args of ["-vh", "-hv", "-nh"]) {
    assert.throws(() => readInputs({ VEFKIT_VERSION: "0.2.0", VEFKIT_ARGS: args }), /"args" cannot contain -h \(found in -[a-z]+\)/, args);
  }
  for (const args of ["-v", "-ehidden", "-vehidden/", "-chere.json", "--exclude=-vh", "-e=h"]) {
    assert.ok(readInputs({ VEFKIT_VERSION: "0.2.0", VEFKIT_ARGS: args }).argv.includes(args), args);
  }
});

const scanOf = (files: string[]) => ({
  secrets: files.map((file) => ({ file, line: 3, rule: "github-token", description: "GitHub token", preview: "ghp_********" })),
  unscanned: [], notices: [], scanned: files.length, skipped: 0,
});

test("action: the summary lists the findings, says what to do and escapes names from the repository", () => {
  const text: string = summary("scan", scanOf(["a|b.md", "<img src=x>.md", "x`\n## y](http://z) @org.md"]));
  assert.match(text, /^### vefkit scan: failed\n/);
  assert.match(text, /rotate each credential at its provider first/);
  const rows = text.split("\n").filter((line) => line.startsWith("| <code>"));
  assert.equal(rows.length, 3);
  for (const row of rows) {
    assert.equal(row.split("|").length, 6, row);
    assert.ok(!/<(?!\/?code>)|[`@[\]()]/.test(row), row);
  }
  assert.match(summary("scan", { ...scanOf([]), scanned: 4, baseline: { suppressed: 2 } }), /scan: passed\n\n4 files checked, 0 findings, 2 suppressed by the baseline\./);
  assert.match(summary("scan", scanOf(Array.from({ length: 201 }, (_, i) => `f${i}.md`))), /And 1 more, listed in the log/);
  const lint = { files: ["a"], findings: [{ file: "a", line: 1, severity: "warning", rule: "r", message: "m" }], skipped: [], errors: 0, warnings: 1 };
  assert.match(summary("lint", lint), /lint: passed[^]*\| <code>a&#58;1<\/code> \| warning \| r \| m \|/);
});

test("action: the log keeps one line for each problem, whatever the file is called", () => {
  assert.deepEqual(list("scan", scanOf(["a\n::error::b\u001b[2K.md"])), ["a\\u000a::error::b\\u001b[2K.md:3  error  [github-token]  GitHub token ghp_********"]);
});

test("action: the summary file is written, and more findings than GitHub shows are pointed out", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "vefkit-action-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, "src"));
  for (let i = 0; i < 11; i++) writeFileSync(path.join(root, "src", `f${i}.md`), `key ${TOKEN}\n`);
  const file = path.join(root, "summary.md");
  const { code, out } = runAction({ VEFKIT_PATH: path.join(root, "src"), GITHUB_STEP_SUMMARY: file });
  assert.equal(code, 1);
  assert.match(out.at(-1)!, /^GitHub shows 10 annotations .* All 11 are listed above/);
  const text = readFileSync(file, "utf8");
  assert.match(text, /11 files checked, 11 findings\./);
  assert.ok(!text.includes(TOKEN.slice(4)));
  // a summary that cannot be written does not hide the result
  assert.equal(runAction({ VEFKIT_PATH: path.join(root, "src"), GITHUB_STEP_SUMMARY: root }).code, 1);
});

test("action: a run that skipped every file, and one that stopped, say why in the annotation", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "vefkit-action-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(path.join(root, "a.md"), "ok\n");
  assert.match(runAction({ VEFKIT_PATH: root, VEFKIT_ARGS: "--exclude=*.md" }).out[0]!, /nothing checked::No file was checked, 1 skipped\./);
  const stopped = runAction({ VEFKIT_PATH: path.join(root, "gone") });
  assert.equal(stopped.code, 2);
  assert.match(stopped.out.at(-1)!, /^::error title=vefkit::vefkit scan: path does not exist: .*gone \(exit code 2\)$/);
});
