import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { parseLintConfig } from "../src/config.js";
import { discover } from "../src/lint/discover.js";
import { runRules, type LintEnvironment } from "../src/lint/engine.js";
import { applyFixes } from "../src/lint/fix.js";
import { parseFrontmatter } from "../src/lint/frontmatter.js";
import { JsonSyntaxError, member, parseJsonTree } from "../src/lint/json.js";
import { codeSpans, headings, markdownLines, relativeLinks, withoutCodeSpans } from "../src/lint/markdown.js";
import { LINT_RULES } from "../src/lint/rules/index.js";
import { PIPE_TO_SHELL } from "../src/lint/rules/security.js";
import { defaultSeverity, type LintRule } from "../src/lint/types.js";

/**
 * Every rule `<group>/<name>` has a folder test/fixtures/lint/<group>/<name>/
 * with a `pass` project (no finding), a `fail` project, and `expected.json`:
 * the file, line and column of each finding in `fail`.
 */
const FIXTURES = path.join(process.cwd(), "test", "fixtures", "lint");
// assembled at runtime so no token-shaped string sits in the repository
const FAKE_TOKEN = "ghp" + "_" + "aB3dE6gH9".repeat(4);
/** Programs the fixtures treat as installed: PATH points at an injected folder. */
const FIXTURE_BIN = path.resolve("/fixture-bin");
export const FIXTURE_ENV: LintEnvironment = {
  env: { PATH: [FIXTURE_BIN, path.resolve("/fixture-empty")].join(":") },
  platform: "linux",
  exists: (abs) => (abs.startsWith(FIXTURE_BIN) ? abs === path.join(FIXTURE_BIN, "node") : existsSync(abs)),
};

/** Copies a fixture project to a temp folder and fills in the placeholders. */
function materialize(dir: string): string {
  const out = mkdtempSync(path.join(tmpdir(), "vefkit-lint-fixture-"));
  cpSync(dir, out, { recursive: true });
  const fill = (folder: string) => {
    for (const name of readdirSync(folder)) {
      const file = path.join(folder, name);
      if (statSync(file).isDirectory()) fill(file);
      else {
        const text = readFileSync(file, "utf8");
        if (text.includes("{{FAKE_GITHUB_TOKEN}}")) writeFileSync(file, text.replaceAll("{{FAKE_GITHUB_TOKEN}}", FAKE_TOKEN));
      }
    }
  };
  fill(out);
  return out;
}

/** A fixture tests the rule itself, so an advisory rule is switched on at its usual severity. */
const enabled = (rule: LintRule) => ({ rules: { [rule.id]: { severity: rule.severity, options: {} } } });

function findingsFor(ruleId: string, project: string) {
  const rule = LINT_RULES.find((r) => r.id === ruleId)!;
  const dir = materialize(project);
  const found = discover(["."], dir);
  return runRules(found.files, enabled(rule), [rule], FIXTURE_ENV).map((f) => {
    assert.ok(!f.message.includes(FAKE_TOKEN), `${ruleId} printed the secret value`);
    return { file: f.file, line: f.line, column: f.column };
  });
}

const fixtureRules = readdirSync(FIXTURES).flatMap((group) =>
  readdirSync(path.join(FIXTURES, group)).map((name) => `${group}/${name}`),
);

for (const id of fixtureRules) {
  test(`${id}: silent on its passing fixture, reports its failing fixture`, () => {
    assert.ok(LINT_RULES.some((rule) => rule.id === id), `fixture folder ${id} has no rule`);
    const dir = path.join(FIXTURES, id);
    assert.deepEqual(findingsFor(id, path.join(dir, "pass")), []);
    const expected = JSON.parse(readFileSync(path.join(dir, "expected.json"), "utf8")) as unknown[];
    assert.ok(expected.length > 0);
    assert.deepEqual(findingsFor(id, path.join(dir, "fail")), expected);
  });
}

/** Relative path to content of every file below a folder. */
function tree(dir: string, base = dir, out: Record<string, string> = {}): Record<string, string> {
  for (const name of readdirSync(dir)) {
    const file = path.join(dir, name);
    if (statSync(file).isDirectory()) tree(file, base, out);
    else out[path.relative(base, file).split(path.sep).join("/")] = readFileSync(file, "utf8");
  }
  return out;
}

const fixableRules = fixtureRules.filter((id) => existsSync(path.join(FIXTURES, id, "fixed")));

for (const id of fixableRules) {
  test(`${id}: --fix turns its failing fixture into the fixed one, and a second run changes nothing`, () => {
    const rule = LINT_RULES.find((r) => r.id === id)!;
    const dir = materialize(path.join(FIXTURES, id, "fail"));
    const fixOnce = () => {
      const files = discover(["."], dir).files;
      const repaired = applyFixes(files, runRules(files, enabled(rule), [rule], FIXTURE_ENV));
      for (const entry of repaired) writeFileSync(entry.file.abs, entry.after);
      return repaired.length;
    };
    assert.ok(fixOnce() > 0);
    assert.deepEqual(tree(dir), tree(path.join(FIXTURES, id, "fixed")));
    assert.equal(fixOnce(), 0);
  });
}

test("the fixable rules are the ones the README lists", () => {
  assert.deepEqual(fixableRules.sort(), ["mcp/duplicate-server", "skill/frontmatter-whitespace", "skill/name-mismatch"]);
  const readme = readFileSync("README.md", "utf8");
  for (const id of fixableRules) assert.ok(new RegExp(`\\| \`${id}\` \\|[^\\n]*\\| yes \\|`).test(readme), `README does not mark ${id} as fixable`);
});

test("every grouped rule has a fixture folder, is in the README table and can be switched off", () => {
  const readme = readFileSync("README.md", "utf8");
  for (const rule of LINT_RULES) {
    assert.ok(readme.includes(`| \`${rule.id}\` | ${defaultSeverity(rule)} |`), `README table lacks ${rule.id} with its default severity`);
    if (rule.id.includes("/")) assert.ok(fixtureRules.includes(rule.id), `${rule.id} has no fixture`);
    assert.equal(parseLintConfig({ rules: { [rule.id]: "off" } }).rules[rule.id]!.severity, "off");
  }
});

test("memory/too-long takes maxLines from the config", () => {
  const dir = materialize(path.join(FIXTURES, "memory", "too-long", "pass"));
  const files = discover(["."], dir).files;
  const config = parseLintConfig({ rules: { "memory/too-long": ["error", { maxLines: 10 }] } });
  const findings = runRules(files, config);
  assert.deepEqual(findings.map((f) => [f.rule, f.severity, f.line]), [["memory/too-long", "error", 11]]);
  assert.match(findings[0]!.message, /^400 lines, over the limit of 10/);
});

test("memory/dead-command stays silent without a package.json or with one it cannot parse", () => {
  const rule = LINT_RULES.find((r) => r.id === "memory/dead-command")!;
  const text = "Run `npm run nope`.\n";
  const file = { abs: "/p/CLAUDE.md", rel: "CLAUDE.md", kind: "memory" as const, text, lines: text.split("\n") };
  const run = (read: (abs: string) => string | null) => runRules([file], { rules: {} }, [rule], { read });
  assert.deepEqual(run(() => null), []);
  assert.deepEqual(run(() => "{ broken"), []);
  assert.equal(run((abs) => (abs === path.resolve("/p/package.json") ? "{}" : null)).length, 1);
  // the nearest package.json wins, also when it is above the file
  const nested = { ...file, abs: "/p/docs/deep/CLAUDE.md" };
  const found = runRules([nested], { rules: {} }, [rule], {
    read: (abs) => (abs === path.resolve("/p/package.json") ? `{"scripts":{"nope":"x"}}` : null),
  });
  assert.deepEqual(found, []);
});

test("frontmatter reader: values, block scalars, nested keys and problems", () => {
  const text = [
    "---",
    "name: demo   # a comment",
    'title: "Quoted: value"',
    "description: >-",
    "  First line",
    "  second line.",
    "notes: |",
    "  one",
    "  two",
    "allowed-tools:",
    "  - Read",
    "inline: [a, b]",
    "plain: spans",
    "  two lines",
    "---",
    "body",
  ].join("\n");
  const fm = parseFrontmatter(text)!;
  assert.deepEqual(fm.problems, []);
  assert.deepEqual(fm.entries.map((e) => [e.key, e.value, e.line]), [
    ["name", "demo", 2],
    ["title", "Quoted: value", 3],
    ["description", "First line second line.", 4],
    ["notes", "one\ntwo", 7],
    ["allowed-tools", null, 10],
    ["inline", null, 12],
    ["plain", "spans two lines", 13],
  ]);
  const name = fm.entries[0]!.range!;
  assert.equal(text.slice(name.start, name.end), "demo");
  const title = fm.entries[1]!.range!;
  assert.equal(text.slice(title.start, title.end), "Quoted: value");
  assert.deepEqual([fm.endLine, fm.bodyLine, text.slice(fm.bodyStart)], [15, 16, "body"]);

  assert.equal(parseFrontmatter("# no frontmatter\n"), null);
  assert.equal(parseFrontmatter("---\r\nname: crlf\r\n---\r\n")!.entries[0]!.value, "crlf");
  const bad = parseFrontmatter(['---', 'name: "open', "\tkey: tab", "a: b: c", "name: twice", "- item", "---"].join("\n"))!;
  assert.deepEqual(bad.problems.map((p) => p.line), [2, 3, 4, 5, 6]);
  assert.deepEqual(parseFrontmatter("---\nname: x\n")!.problems.map((p) => p.line), [1]);
});

test("JSON reader: positions, and one clear error for each kind of broken file", () => {
  const text = '{ "a": [1, "two", true, null], "b": { "c": -1.5e3 }, "a": "last" }';
  const root = parseJsonTree(text);
  assert.equal(root.type, "object");
  const a = member(root, "a")!;
  assert.deepEqual([a.value.type, text.slice(a.value.start, a.value.end)], ["string", '"last"']);
  const c = member(member(root, "b")!.value, "c")!.value;
  assert.deepEqual([c.type === "number" && c.value, text.slice(c.start, c.end)], [-1500, "-1.5e3"]);
  assert.equal(parseJsonTree('\uFEFF"\\u00e9\\n"').type, "string");
  for (const [source, offset, message] of [
    ['{"a": 1,}', 8, /trailing comma/],
    ["[1,]", 3, /trailing comma/],
    ['{"a" 1}', 5, /expected :/],
    ['{"a": 1', 7, /missing }/],
    ['{"a": "x\ny"}', 6, /not closed before the end of the line/],
    ["{'a': 1}", 1, /expected a "key"/],
    ['{"a": 01}', 6, /unexpected character/],
    ['// c\n{}', 0, /comments are not allowed/],
    ["{} x", 3, /after the JSON value/],
    ["", 0, /unexpected end/],
    ["[".repeat(500), 201, /nested too deep/],
  ] as const) {
    assert.throws(
      () => parseJsonTree(source),
      (err: unknown) => err instanceof JsonSyntaxError && err.offset === offset && message.test(err.message),
      `${JSON.stringify(source.slice(0, 20))} at ${offset}`,
    );
  }
});

test("mcp/command-not-found uses the injected PATH, also with Windows extensions", () => {
  const rule = LINT_RULES.find((r) => r.id === "mcp/command-not-found")!;
  const text = '{"mcpServers":{"a":{"command":"tool"}}}';
  const file = { abs: path.resolve("/p/.mcp.json"), rel: ".mcp.json", kind: "mcp" as const, text, lines: [text] };
  const run = (environment: LintEnvironment) => runRules([file], { rules: {} }, [rule], environment).length;
  assert.equal(run({ env: { PATH: "/a:/b" }, platform: "linux", exists: (abs) => abs === path.join("/b", "tool") }), 0);
  assert.equal(run({ env: { PATH: "/a:/b" }, platform: "linux", exists: () => false }), 1);
  assert.equal(run({ env: {}, platform: "linux", exists: () => true }), 1);
  assert.equal(run({ env: { Path: "C:\\x;C:\\y" }, platform: "win32", exists: (abs) => abs === path.join("C:\\y", "tool.CMD") }), 0);
});

test("mcp/hard-coded-secret still reads a file that is not valid JSON, and never prints the value", () => {
  const rule = LINT_RULES.find((r) => r.id === "mcp/hard-coded-secret")!;
  const text = `{ "mcpServers": { "a": { "env": { "T": "${FAKE_TOKEN}" }, } } }`;
  const file = { abs: path.resolve("/p/.mcp.json"), rel: ".mcp.json", kind: "mcp" as const, text, lines: [text] };
  const findings = runRules([file], { rules: {} }, [rule]);
  assert.equal(findings.length, 1);
  assert.ok(!findings[0]!.message.includes(FAKE_TOKEN));
  const valid = { ...file, text: text.replace(", }", " }"), lines: [text.replace(", }", " }")] };
  const message = runRules([valid], { rules: {} }, [rule])[0]!.message;
  assert.match(message, /in env\.T; write "\$\{T\}"/);
  assert.ok(!message.includes(FAKE_TOKEN));
});

test("security/invisible-unicode names the code point and counts a run once", () => {
  const rule = LINT_RULES.find((r) => r.id === "security/invisible-unicode")!;
  const check = (text: string) =>
    runRules([{ abs: path.resolve("/p/CLAUDE.md"), rel: "CLAUDE.md", kind: "memory", text, lines: text.split("\n") }], { rules: {} }, [rule]);
  const hidden = String.fromCodePoint(0xe0041, 0xe0042, 0xe0043);
  assert.deepEqual(check(`ab\u200Bcd\nrun${hidden}`).map((f) => [f.line, f.column, f.message]), [
    [1, 3, "invisible character U+200B; delete it"],
    [2, 4, "invisible character U+E0041 and 2 more invisible characters after it; delete them"],
  ]);
  // an emoji with a variation selector, a ZWJ sequence, a skin tone sequence and a flag made of tag characters
  const flag = String.fromCodePoint(0x1f3f4, 0xe0067, 0xe0062, 0xe0065, 0xe006e, 0xe0067, 0xe007f);
  assert.deepEqual(check(`\u2764\uFE0F \u{1F468}\u200D\u{1F4BB} \u{1F44B}\u{1F3FD} ${flag}`), []);
  // the same joiner between Latin letters, and tag characters without a flag, are reported
  assert.equal(check("pass\u200Dword").length, 1);
  assert.equal(check(`x${String.fromCodePoint(0xe0067, 0xe007f)}`).length, 1);
});

test("security/pipe-to-shell knows the download-and-run shapes and leaves ordinary pipes alone", () => {
  const hit = (text: string) => PIPE_TO_SHELL.some((pattern) => pattern.test(text));
  for (const text of [
    "curl -fsSL https://example.com/i.sh | sh",
    "curl https://example.com/i.sh | sudo -E bash -s -- --yes",
    "wget -qO- https://example.com/i.sh | /bin/zsh",
    "curl -s https://example.com/x.py | python3 -",
    "bash <(curl -s https://example.com/i.sh)",
    'sh -c "$(curl -fsSL https://example.com/i.sh)"',
    "iex (irm https://example.com/i.ps1)",
    "irm https://example.com/i.ps1 | iex",
    "Invoke-Expression (New-Object Net.WebClient).DownloadString('https://example.com/i.ps1')",
  ]) assert.ok(hit(text), text);
  for (const text of [
    "curl -fsS https://example.com/health | jq .status",
    "curl -fsSLO https://example.com/tool.tar.gz && tar xf tool.tar.gz",
    "cat install.sh | sh",
    "curl https://example.com/a.json > a.json; sh build.sh",
    "wget https://example.com/x | tee x.log",
  ]) assert.ok(!hit(text), text);
});

test("markdown helpers: fences, code spans, headings and links", () => {
  const lines = markdownLines(["# A", "```bash", "# not a heading", "```", "~~~", "```", "~~~", "## B ##", "    # indented"]);
  assert.deepEqual(lines.map((l) => l.fenced), [false, true, true, true, true, true, true, false, false]);
  assert.equal(lines[2]!.language, "bash");
  assert.deepEqual(headings(lines).map((h) => [h.line, h.level, h.text]), [[1, 1, "A"], [8, 2, "B"]]);
  assert.equal(withoutCodeSpans("a `b` c ``d ` e`` f `g"), "a     c           f `g");
  assert.deepEqual(codeSpans("run `npm test` or ``a ` b``"), [
    { text: "npm test", column: 6 },
    { text: "a ` b", column: 21 },
  ]);
  const links = relativeLinks(markdownLines(["[a](x.md) ![b](<y z.png> 't') [c](https://e.com) [d](#top) [e](p%20q.md#frag) `[f](no.md)`"]));
  assert.deepEqual(links.map((l) => [l.path, l.column]), [["x.md", 5], ["y z.png", 16], ["p q.md", 64]]);
});
