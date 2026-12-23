import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// scripts/install-smoke.sh itself runs in .github/workflows/install-smoke.yml: it
// packs and installs the package, which is too slow for the unit suite.

test("the install smoke fixture is a valid config with one note", () => {
  const config = JSON.parse(readFileSync("test/fixtures/install-smoke/vefkit.config.json", "utf8")) as {
    archive: { sources: { from: string; to: string }[] };
  };
  assert.deepEqual(config.archive.sources, [{ from: "../notes", to: "notes" }]);
  assert.match(readFileSync("test/fixtures/install-smoke/notes/hello.md", "utf8"), /^# Hello/);
});

test("the install smoke workflow pins every action and asks for read access only", () => {
  const workflow = readFileSync(".github/workflows/install-smoke.yml", "utf8");
  const uses = workflow.match(/uses: .+/g) ?? [];
  assert.ok(uses.length >= 3);
  for (const line of uses) assert.match(line, /^uses: actions\/[a-z-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/, line);
  assert.match(workflow, /\npermissions:\n  contents: read\n/);
  assert.doesNotMatch(workflow, /pull_request_target|secrets\./);
  for (const system of ["node:20-bookworm", "node:24-alpine", "ubuntu-22.04", "macos-latest", "windows-latest", "mode: npx"]) {
    assert.ok(workflow.includes(system), system);
  }
  assert.match(readFileSync("README.md", "utf8"), /runs wherever Node 20\+ runs[\s\S]*workflows\/install-smoke\.yml/);
});
