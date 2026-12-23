#!/usr/bin/env node
// Lists the lint rules whose `checkedAt` is older than a number of days
// (default 90), so someone re-reads the source. It only prints: the exit code
// is 0 whatever it finds. Needs a build: it reads the rules from dist/.
//
//   node scripts/stale-rules.mjs [days]
import { pathToFileURL } from "node:url";

/** The rules checked more than `days` before `now`, oldest first. Advisory rules have no source to re-read. */
export function staleRules(rules, days, now = Date.now()) {
  const day = 24 * 60 * 60 * 1000;
  return rules
    .filter((rule) => !rule.advisory)
    .map((rule) => ({ id: rule.id, source: rule.source, checkedAt: rule.checkedAt, age: Math.floor((now - Date.parse(rule.checkedAt)) / day) }))
    .filter((rule) => rule.age > days)
    .sort((a, b) => b.age - a.age || a.id.localeCompare(b.id));
}

export function report(rules, days, now = Date.now()) {
  const stale = staleRules(rules, days, now);
  const sourced = rules.filter((rule) => !rule.advisory).length;
  if (stale.length === 0) return [`All ${sourced} sourced lint rules were checked in the last ${days} days.`];
  return [
    `${stale.length} of ${sourced} sourced lint rules were last compared with their source more than ${days} days ago:`,
    ...stale.map((rule) => `  ${rule.id}  checked ${rule.checkedAt} (${rule.age} days ago)  ${rule.source}`),
    "Re-read each source, update the rule if the document changed, and set checkedAt to today.",
  ];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const days = process.argv[2] === undefined ? 90 : Number(process.argv[2]);
  if (!Number.isInteger(days) || days < 0) {
    console.error("usage: node scripts/stale-rules.mjs [days]");
    process.exit(2);
  }
  const { LINT_RULES } = await import("../dist/lint/rules/index.js");
  for (const line of report(LINT_RULES, days)) console.log(line);
}
