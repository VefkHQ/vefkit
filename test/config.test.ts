import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { ConfigError, expandHome, findConfigFile, loadConfig, parseArchiveConfig, parseConfig } from "../src/config.js";

const HOME = path.resolve("/home/tester");
const BASE = path.resolve("/work/archive");
const parse = (raw: unknown) => parseArchiveConfig(raw, BASE, HOME);

test("expandHome", () => {
  assert.equal(expandHome("~", HOME), HOME);
  assert.equal(expandHome("~/Documents/x", HOME), path.join(HOME, "Documents/x"));
  assert.equal(expandHome("/abs/~/x", HOME), "/abs/~/x");
  assert.equal(expandHome("~other/x", HOME), "~other/x");
});

test("parses a full archive config", () => {
  const cfg = parse({
    repo: "~/archive",
    sources: [
      { from: "~/Documents/claude-exports", to: "claude-sessions/", area: "claude" },
      { from: "../notes", to: "./projects/notes" },
    ],
    exclude: ["*.log"],
    maxFileSize: "5MB",
    mirror: false,
  });
  assert.equal(cfg.repo, path.join(HOME, "archive"));
  assert.deepEqual(cfg.sources, [
    { from: path.join(HOME, "Documents/claude-exports"), to: "claude-sessions", area: "claude" },
    { from: path.resolve(BASE, "../notes"), to: "projects/notes", area: "projects" },
  ]);
  assert.deepEqual(cfg.exclude, ["*.log"]);
  assert.equal(cfg.maxFileSize, 5 * 1024 * 1024);
  assert.equal(cfg.mirror, false);
});

test("applies defaults: repo is the config folder, 10 MB, mirror on", () => {
  const cfg = parse({ sources: [{ from: "/data/in", to: "in" }] });
  assert.equal(cfg.repo, BASE);
  assert.equal(cfg.maxFileSize, 10 * 1024 * 1024);
  assert.equal(cfg.mirror, true);
  assert.deepEqual(cfg.exclude, []);
});

test("rejects invalid configs with a message that names the field", () => {
  const bad: [unknown, RegExp][] = [
    [null, /"archive" must be an object/],
    [{}, /archive\.sources/],
    [{ sources: [] }, /archive\.sources/],
    [{ sources: ["~/x"] }, /sources\[0\] must be an object/],
    [{ sources: [{ to: "a" }] }, /sources\[0\]\.from/],
    [{ sources: [{ from: "/a" }] }, /sources\[0\]\.to/],
    [{ sources: [{ from: "/a", to: "" }] }, /sources\[0\]\.to/],
    [{ sources: [{ from: "/a", to: "/abs/path" }] }, /inside the archive repo/],
    [{ sources: [{ from: "/a", to: "~/x" }] }, /inside the archive repo/],
    [{ sources: [{ from: "/a", to: "../escape" }] }, /"\.\."/],
    [{ sources: [{ from: "/a", to: "x/../../y" }] }, /"\.\."/],
    [{ sources: [{ from: "/a", to: ".git/hooks" }] }, /\.git/],
    [{ sources: [{ from: "/a", to: "a", area: "two words" }] }, /area/],
    [{ sources: [{ from: "/a", to: "a" }], exclude: "*.log" }, /archive\.exclude/],
    [{ sources: [{ from: "/a", to: "a" }], maxFileSize: "huge" }, /archive\.maxFileSize/],
    [{ sources: [{ from: "/a", to: "a" }], mirror: "yes" }, /archive\.mirror/],
    [{ sources: [{ from: "/a", to: "a" }], repo: 42 }, /archive\.repo/],
  ];
  for (const [raw, message] of bad) {
    assert.throws(() => parse(raw), (err: Error) => err instanceof ConfigError && message.test(err.message), JSON.stringify(raw));
  }
});

test("accepts archive.allowSecrets and keeps its patterns", () => {
  const sources = [{ from: "/a", to: "a" }];
  const allowSecrets = ["docs/fixtures/*.md"];
  assert.deepEqual(parse({ sources, allowSecrets }).allowSecrets, allowSecrets);
  assert.throws(() => parse({ sources, allowSecret: [] }), /did you mean "allowSecrets"/);
});

test("rejects unknown keys, suggesting the closest known one", () => {
  const cases: [unknown, RegExp][] = [
    [{ sources: [{ from: "/a", to: "a" }], exlude: ["*.log"] }, /archive\.exlude is not a known option \(did you mean "exclude"\?\)/],
    [{ sources: [{ from: "/a", to: "a", ara: "notes" }] }, /archive\.sources\[0\]\.ara is not a known option \(did you mean "area"\?\)/],
    [{ sources: [{ from: "/a", to: "a" }], maxFilesize: "5MB" }, /did you mean "maxFileSize"/],
    [{ sources: [{ from: "/a", to: "a" }], whatever: true }, /archive\.whatever is not a known option$/],
  ];
  for (const [raw, message] of cases) {
    assert.throws(() => parse(raw), (err: Error) => err instanceof ConfigError && message.test(err.message), JSON.stringify(raw));
  }
});

test("rejects overlapping targets", () => {
  assert.throws(
    () => parse({ sources: [{ from: "/a", to: "notes" }, { from: "/b", to: "notes/sub" }] }),
    /overlap/,
  );
  // a shared name prefix is not an overlap
  parse({ sources: [{ from: "/a", to: "notes" }, { from: "/b", to: "notes-old" }] });
});

test("parseConfig keeps room for other commands", () => {
  const cfg = parseConfig({ lint: { anything: true } }, path.join(BASE, "vefkit.config.json"), HOME);
  assert.equal(cfg.archive, undefined);
  assert.throws(() => parseConfig([], "x.json"), ConfigError);
});

test("loads vefkit.config.json and .mjs from disk", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vefkit-config-"));
  assert.throws(() => findConfigFile(dir), /vefkit init/);
  assert.throws(() => findConfigFile(dir, "nope.json"), /not found/);

  writeFileSync(path.join(dir, "vefkit.config.json"), JSON.stringify({ archive: { sources: [{ from: "in", to: "out" }] } }));
  const cfg = await loadConfig(dir);
  assert.equal(cfg.archive?.repo, dir);
  assert.equal(cfg.archive?.sources[0]?.from, path.join(dir, "in"));

  const mjs = path.join(dir, "custom.mjs");
  writeFileSync(mjs, `export default { archive: { sources: [{ from: "a", to: "b" }], mirror: false } };`);
  assert.equal((await loadConfig(dir, "custom.mjs")).archive?.mirror, false);

  writeFileSync(path.join(dir, "broken.json"), "{ nope");
  await assert.rejects(loadConfig(dir, "broken.json"), /not valid JSON/);
});
