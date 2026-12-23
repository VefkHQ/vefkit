import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { explainRule, lintCommand } from "../src/commands/lint.js";
import { rulesCommand } from "../src/commands/rules.js";
import type { Command } from "../src/commands/types.js";
import { ConfigError } from "../src/config.js";
import { LINT_RULES } from "../src/lint/rules/index.js";
import { defaultSeverity, type LintRule } from "../src/lint/types.js";

const base = { id: "demo", severity: "warning", description: "demo", rationale: "demo", kinds: ["memory"], check: () => [] } as const;

// Compile-time: a rule names its source and the day it was checked, or says it is advisory.
// Each @ts-expect-error below fails the build if the line under it ever starts to compile.
const sourced: LintRule = { ...base, kinds: ["memory"], source: "https://example.test/spec", checkedAt: "2026-12-22" };
const advisory: LintRule = { ...base, kinds: ["memory"], advisory: true };
// @ts-expect-error neither a source nor advisory
const bare: LintRule = { ...base, kinds: ["memory"] };
// @ts-expect-error a source without the day it was checked
const undated: LintRule = { ...base, kinds: ["memory"], source: "https://example.test/spec" };
// @ts-expect-error advisory and sourced at once
const both: LintRule = { ...base, kinds: ["memory"], advisory: true, source: "https://example.test/spec", checkedAt: "2026-12-22" };
// @ts-expect-error no rationale
const silent: LintRule = { id: "demo", severity: "warning", description: "demo", kinds: ["memory"], check: () => [], advisory: true };
void [sourced, advisory, bare, undated, both, silent];

async function run(command: Command, argv: string[], cwd = process.cwd()) {
  const lines: string[] = [];
  const code = await command.run({ argv, cwd, log: (line) => lines.push(line) });
  return { code, lines };
}

test("every built-in rule has a rationale and either a source with a check date or the advisory label", () => {
  for (const rule of LINT_RULES) {
    assert.match(rule.rationale, /^[A-Z.].{30,}\.$/, `${rule.id}: one sentence of rationale`);
    if (rule.advisory) {
      assert.equal(rule.source, undefined, rule.id);
      assert.equal(defaultSeverity(rule), "off", rule.id);
      continue;
    }
    // a runtime check too: a rule written in plain JavaScript, or cast, gets past the compiler
    assert.match(String(rule.source), /^https:\/\/[a-z0-9.-]+\/\S*$/, `${rule.id} needs a source URL or advisory: true`);
    assert.match(String(rule.checkedAt), /^\d{4}-\d\d-\d\d$/, `${rule.id} needs checkedAt`);
    assert.ok(!Number.isNaN(Date.parse(rule.checkedAt)) && Date.parse(rule.checkedAt) <= Date.now(), `${rule.id}: checkedAt is a past day`);
    assert.equal(defaultSeverity(rule), rule.severity);
  }
  assert.deepEqual(LINT_RULES.filter((rule) => rule.advisory).map((rule) => rule.id), ["memory/duplicate-heading", "skill/frontmatter-whitespace"]);
});

test("lint --explain prints what a rule checks, why, its source and the day it was checked", async () => {
  const { code, lines } = await run(lintCommand, ["--explain", "skill/name-mismatch"]);
  assert.equal(code, 0);
  assert.deepEqual(lines, [
    "skill/name-mismatch",
    "  The skill name must be kebab-case and equal to its folder name",
    "",
    "  Why:      The specification limits a name to lowercase letters, digits and single hyphens, at most 64 characters, and requires it to equal the folder name.",
    "  Default:  error",
    "  Files:    skill",
    "  Source:   https://agentskills.io/specification",
    "  Checked:  2026-12-22",
  ]);
  for (const rule of LINT_RULES) {
    const text = explainRule(rule).join("\n");
    assert.ok(text.includes(rule.rationale) && text.includes(rule.advisory ? "Source:   none" : rule.source), rule.id);
  }
});

test("lint --explain on an advisory rule says so and shows how to switch it on; an unknown id is an error", async () => {
  const { lines } = await run(lintCommand, ["--explain", "memory/duplicate-heading"]);
  assert.ok(lines.includes(`  Default:  off (advisory; "warning" is the usual setting)`));
  assert.ok(lines.includes("  Source:   none. This is advice, not something a vendor document requires."));
  assert.ok(lines.includes(`  Enable:   { "lint": { "rules": { "memory/duplicate-heading": "warning" } } }`));
  await assert.rejects(
    run(lintCommand, ["--explain", "memory/too-lon"]),
    (err: Error) => err instanceof ConfigError && /no rule "memory\/too-lon"; did you mean "memory\/too-long"\?/.test(err.message),
  );
});

test("an advisory rule is off until the config gives it a severity", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vefkit-advisory-"));
  writeFileSync(path.join(dir, "CLAUDE.md"), "# Project\n\n## Testing\n\nRun the tests.\n\n## Testing\n\nRun them again.\n");
  const quiet = await run(lintCommand, ["--format", "json"], dir);
  assert.deepEqual((JSON.parse(quiet.lines.join("\n")) as { findings: unknown[] }).findings, []);
  mkdirSync(path.join(dir, "cfg"));
  writeFileSync(path.join(dir, "vefkit.config.json"), JSON.stringify({ lint: { rules: { "memory/duplicate-heading": "warning" } } }));
  const loud = await run(lintCommand, ["--format", "json"], dir);
  const findings = (JSON.parse(loud.lines.join("\n")) as { findings: { rule: string; severity: string }[] }).findings;
  assert.deepEqual(findings.map((f) => [f.rule, f.severity]), [["memory/duplicate-heading", "warning"]]);
});

test("vefkit rules --lint lists every lint rule with its default, source and check date", async () => {
  const { code, lines } = await run(rulesCommand, ["--lint"]);
  assert.equal(code, 0);
  assert.equal(lines.length, LINT_RULES.length);
  assert.match(lines.find((line) => line.startsWith("mcp/duplicate-server"))!, /warning\s+https:\/\/www\.rfc-editor\.org\/rfc\/rfc8259#section-4 \(checked \d{4}-\d\d-\d\d\)$/);
  assert.match(lines.find((line) => line.startsWith("skill/frontmatter-whitespace"))!, /off\s+advisory, no vendor source$/);
  const json = JSON.parse((await run(rulesCommand, ["--lint", "--format", "json"])).lines.join("\n")) as Record<string, unknown>[];
  assert.deepEqual(Object.keys(json[0]!), ["id", "default", "description", "rationale", "advisory", "source", "checkedAt"]);
  assert.deepEqual(json.map((rule) => rule.id), LINT_RULES.map((rule) => rule.id));
});

test("the README table shows each rule's real default, and CONTRIBUTING requires a source", () => {
  const readme = readFileSync("README.md", "utf8");
  for (const rule of LINT_RULES) assert.ok(readme.includes(`| \`${rule.id}\` | ${defaultSeverity(rule)} |`), rule.id);
  assert.match(readme, /vefkit lint --explain/);
  assert.match(readFileSync("CONTRIBUTING.md", "utf8"), /## Adding a lint rule[\s\S]*`source`[\s\S]*`checkedAt`[\s\S]*`advisory: true`/);
});
