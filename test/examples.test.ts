import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync, mkdtempSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { ConfigError, loadConfig } from "../src/config.js";

const ROOT = "examples";
const names = readdirSync(ROOT).filter((name) => existsSync(path.join(ROOT, name, "vefkit.config.json")));

test("the four example folders are there, each with a config and a short README", () => {
  assert.deepEqual(names.sort(), ["include-transcripts", "session-exports", "several-projects", "vendor-docs"]);
  for (const name of names) {
    const readme = readFileSync(path.join(ROOT, name, "README.md"), "utf8").trimEnd().split("\n");
    // a title, a blank line and at most five lines of text
    assert.ok(readme.length <= 7, `${name}/README.md has ${readme.length} lines`);
    assert.match(readme.join("\n"), /\bNot for\b/, `${name}: says when not to use it`);
  }
});

for (const name of names) {
  test(`examples/${name} parses with loadConfig`, async () => {
    const config = await loadConfig(path.join(ROOT, name));
    assert.ok(config.archive, name);
    assert.ok(config.archive.sources.length >= 1);
    // generic paths only: every source sits under the reader's Documents folder
    const raw = readFileSync(path.join(ROOT, name, "vefkit.config.json"), "utf8");
    for (const from of raw.matchAll(/"from": "([^"]+)"/g)) assert.match(from[1]!, /^~\/Documents\//);
  });
}

test("the examples say what they are for in their settings", async () => {
  const load = async (name: string) => (await loadConfig(path.join(ROOT, name))).archive!;
  const defaults = await load("session-exports");
  assert.deepEqual([defaults.mirror, defaults.exclude, defaults.allowSecrets], [true, [], []]);
  const several = await load("several-projects");
  assert.deepEqual(several.sources.map((s) => s.area), ["claude", "website", "app"]);
  assert.equal(several.mirror, false);
  assert.ok((await load("include-transcripts")).exclude.includes("!*.jsonl"));
  assert.deepEqual((await load("vendor-docs")).allowSecrets, ["vendor-docs/**"]);
});

test("an invalid key in an example fails the load, and examples/ is not published", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vefkit-examples-"));
  cpSync(path.join(ROOT, "session-exports"), dir, { recursive: true });
  const file = path.join(dir, "vefkit.config.json");
  writeFileSync(file, readFileSync(file, "utf8").replace('"sources"', '"mirorr": true, "sources"'));
  await assert.rejects(loadConfig(dir), ConfigError);
  const { files } = JSON.parse(readFileSync("package.json", "utf8")) as { files: string[] };
  assert.ok(!files.some((entry) => entry.startsWith("examples")));
  assert.match(readFileSync("README.md", "utf8"), /\]\(examples\/\)/);
});
