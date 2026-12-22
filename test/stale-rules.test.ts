import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { LINT_RULES } from "../src/lint/rules/index.js";
// @ts-expect-error a plain .mjs script without type declarations
import { report, staleRules } from "../../scripts/stale-rules.mjs";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const rules = [
  { id: "a/fresh", source: "https://example.test/a", checkedAt: "2026-12-01" },
  { id: "b/old", source: "https://example.test/b", checkedAt: "2026-06-01" },
  { id: "c/older", source: "https://example.test/c", checkedAt: "2026-01-15" },
  { id: "d/exactly-ninety", source: "https://example.test/d", checkedAt: "2026-09-23" },
  { id: "e/advice", advisory: true },
];

test("stale-rules lists the sourced rules checked more than 90 days ago, oldest first", () => {
  assert.deepEqual(staleRules(rules, 90, NOW).map((rule: { id: string }) => rule.id), ["c/older", "b/old"]);
  const lines = report(rules, 90, NOW) as string[];
  assert.equal(lines[0], "2 of 4 sourced lint rules were last compared with their source more than 90 days ago:");
  assert.equal(lines[1], "  c/older  checked 2026-01-15 (341 days ago)  https://example.test/c");
  assert.deepEqual(report(rules, 400, NOW), ["All 4 sourced lint rules were checked in the last 400 days."]);
});

test("the script exits 0 whatever it finds, and the workflow only prints", () => {
  // the script reads the rules from dist/, which a fresh clone does not have before a build
  if (existsSync("dist/lint/rules/index.js")) {
    // 0 days makes every rule stale as soon as it is a day old; the exit code stays 0
    const out = execFileSync(process.execPath, ["scripts/stale-rules.mjs", "0"], { encoding: "utf8" });
    assert.match(out, /sourced lint rules/);
  }
  assert.match((report(LINT_RULES, 0) as string[])[0]!, /sourced lint rules/);
  const workflow = readFileSync(".github/workflows/stale-rules.yml", "utf8");
  assert.match(workflow, /schedule:\n\s+- cron:/);
  assert.match(workflow, /permissions:\n  contents: read\n/);
  assert.doesNotMatch(workflow, /: write|secrets\.|pull_request/);
  for (const [, ref] of workflow.matchAll(/uses: \S+@(\S+)/g)) assert.match(ref!, /^[0-9a-f]{40}$/);
});
