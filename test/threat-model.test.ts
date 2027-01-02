import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

test("the threat model names functions and tests that exist, in the files it links to", () => {
  const page = readFileSync("docs/threat-model.md", "utf8").replace(/\s+/g, " ");
  const links = [...page.matchAll(/\[([^[\]]+(?:\[[^\]]*\][^[\]]*)*)\]\(\.\.\/((?:src|test)\/[^)]+)\)/g)];
  assert.ok(links.length > 30, `only ${links.length} links found`);
  for (const [, label, target] of links) {
    // a line number is wrong as soon as somebody adds a line above it
    assert.doesNotMatch(target!, /#/, `${label}: link to the file, not to a line`);
    const code = readFileSync(path.resolve(target!), "utf8").replace(/\s+/g, " ").replaceAll('\\"', '"');
    // `git.push` is `push` in git.ts, and a long test name can end with "…"
    const name = label!.replace(/^[`"]|…?[`"]$/g, "").replace(/^git\./, "");
    if (target!.endsWith(name)) continue; // the file itself
    assert.ok(code.includes(name), `${target} has no "${name}"`);
  }
});
