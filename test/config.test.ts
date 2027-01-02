import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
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
    allowSecrets: ["vendor-docs/**"],
    maxFileSize: "5MB",
    mirror: false,
  });
  assert.equal(cfg.repo, path.join(HOME, "archive"));
  assert.deepEqual(cfg.sources, [
    { from: path.join(HOME, "Documents/claude-exports"), to: "claude-sessions", area: "claude" },
    { from: path.resolve(BASE, "../notes"), to: "projects/notes", area: "projects" },
  ]);
  assert.deepEqual(cfg.exclude, ["*.log"]);
  assert.deepEqual(cfg.allowSecrets, ["vendor-docs/**"]);
  assert.equal(cfg.maxFileSize, 5 * 1024 * 1024);
  assert.equal(cfg.mirror, false);
});

test("applies defaults: repo is the config folder, 10 MB, mirror on", () => {
  const cfg = parse({ sources: [{ from: "/data/in", to: "in" }] });
  assert.equal(cfg.repo, BASE);
  assert.equal(cfg.maxFileSize, 10 * 1024 * 1024);
  assert.equal(cfg.mirror, true);
  assert.deepEqual(cfg.exclude, []);
  assert.deepEqual(cfg.allowSecrets, []);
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
    [{ sources: [{ from: "/a", to: "a" }], allowSecrets: [1] }, /archive\.allowSecrets/],
    [{ sources: [{ from: "/a", to: "a" }], maxFileSize: "huge" }, /archive\.maxFileSize/],
    [{ sources: [{ from: "/a", to: "a" }], mirror: "yes" }, /archive\.mirror/],
    [{ sources: [{ from: "/a", to: "a" }], repo: 42 }, /archive\.repo/],
  ];
  for (const [raw, message] of bad) {
    assert.throws(() => parse(raw), (err: Error) => err instanceof ConfigError && message.test(err.message), JSON.stringify(raw));
  }
});

test("rejects any exclude pattern that re-includes a protected file", () => {
  const attempts = [
    "!.git",
    "!.ssh",
    "!deep/.git",
    "!deep/.ssh",
    "!.ssh.", // Windows trailing-dot variant
    "!.env",
    "!.env.*",
    "!*.pem",
    "!*.key",
    "!*.p12",
    "!*.pfx",
    "!*.keystore",
    "!id_rsa*",
    "!id_ed25519*",
    "!.npmrc",
    "!.netrc",
    "!nested/.npmrc", // path-qualified re-include
    "!certs/*.pem", // path-qualified re-include
    "!.git/", // folder-targeted re-include
    "!.git.", // Windows trailing-dot variant
    "!*", // re-include everything
  ];
  for (const pattern of attempts) {
    assert.throws(
      () => parse({ sources: [{ from: "/a", to: "a" }], exclude: [pattern] }),
      (err: Error) =>
        err instanceof ConfigError &&
        err.message.startsWith(`archive.exclude: "${pattern}" cannot re-include a protected file`) &&
        err.message.includes("docs/configuration.md#protected-files"),
      pattern,
    );
  }
});

test("refuses a source whose path contains a .git or .ssh folder", () => {
  const expected = `archive.sources[0].from must not contain a .git or .ssh folder`;
  for (const name of [".git", ".ssh", ".GIT", ".SSH", ".git.", ".git ", ".ssh.", ".ssh "]) {
    assert.throws(
      () => parse({ sources: [{ from: path.join("/work/proj", name), to: "a" }] }),
      (err: Error) => err instanceof ConfigError && err.message.startsWith(expected),
      name,
    );
  }
  // any component counts, not just the root's own name (the review's examples)
  for (const from of ["/home/tester/.ssh/keys", "/work/proj/.git/hooks", "~/proj/.git/hooks"]) {
    assert.throws(
      () => parse({ sources: [{ from, to: "a" }] }),
      (err: Error) => err instanceof ConfigError && err.message.startsWith(expected),
      from,
    );
  }
  // similarly named, ordinary folders are still allowed as sources
  for (const name of [".github", ".ssh-keys", "project/.git-notes", "git"]) {
    const from = path.resolve("/work/proj", name); // with the drive letter on Windows
    assert.equal(parse({ sources: [{ from, to: "a" }] }).sources[0]?.from, from);
  }
});

test("allows ! patterns that do not touch a protected name", () => {
  const cfg = parse({ sources: [{ from: "/a", to: "a" }], exclude: ["!*.jsonl", "!.env.example"] });
  assert.deepEqual(cfg.exclude, ["!*.jsonl", "!.env.example"]);
});

test("rejects unknown keys, suggesting the closest known one", () => {
  const cases: [unknown, RegExp][] = [
    [{ sources: [{ from: "/a", to: "a" }], exlude: ["*.log"] }, /archive\.exlude is not a known option \(did you mean "exclude"\?\)/],
    [{ sources: [{ from: "/a", to: "a", ara: "notes" }] }, /archive\.sources\[0\]\.ara is not a known option \(did you mean "area"\?\)/],
    [{ sources: [{ from: "/a", to: "a" }], maxFilesize: "5MB" }, /did you mean "maxFileSize"/],
    [{ sources: [{ from: "/a", to: "a" }], allowSecret: [] }, /did you mean "allowSecrets"/],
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
  // "Notes" and "notes" are one folder on macOS and Windows
  for (const to of ["Notes", "NOTES/sub", "cafe\u0301"]) {
    assert.throws(
      () => parse({ sources: [{ from: "/a", to: to.startsWith("cafe") ? "caf\u00e9" : "notes" }, { from: "/b", to }] }),
      /overlap \(names that differ only in letter case/,
      to,
    );
  }
  // a shared name prefix is not an overlap
  parse({ sources: [{ from: "/a", to: "notes" }, { from: "/b", to: "notes-old" }] });
});

test("parseConfig keeps room for other commands", () => {
  const cfg = parseConfig({ fleet: { anything: true } }, path.join(BASE, "vefkit.config.json"), HOME);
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

  // a UTF-8 BOM (Notepad, PowerShell) is not a syntax error
  writeFileSync(path.join(dir, "bom.json"), "\uFEFF" + JSON.stringify({ archive: { sources: [{ from: "in", to: "bom" }] } }));
  assert.equal((await loadConfig(dir, "bom.json")).archive?.sources[0]?.to, "bom");

  writeFileSync(path.join(dir, "broken.json"), "{ nope");
  await assert.rejects(loadConfig(dir, "broken.json"), /not valid JSON/);
});

test("a JavaScript config that was only discovered is never run; --config runs it", async () => {
  for (const name of ["vefkit.config.mjs", "vefkit.config.js"]) {
    const dir = mkdtempSync(path.join(tmpdir(), "vefkit-jsconfig-"));
    const marker = path.join(dir, "marker.txt");
    // CommonJS-free on purpose: the .js case needs a package.json with "type": "module"
    writeFileSync(path.join(dir, "package.json"), JSON.stringify({ type: "module" }));
    writeFileSync(
      path.join(dir, name),
      `import { writeFileSync } from "node:fs";\n` +
        `writeFileSync(${JSON.stringify(marker)}, "ran");\n` +
        `export default { archive: { sources: [{ from: "a", to: "b" }] } };\n`,
    );

    await assert.rejects(loadConfig(dir), (err: Error) => {
      assert.ok(err instanceof ConfigError);
      assert.match(err.message, /no vefkit\.config\.json/);
      assert.ok(err.message.includes(`found ${name}; it is not loaded automatically`));
      assert.ok(err.message.includes(`--config ${name}`));
      return true;
    });
    assert.equal(existsSync(marker), false);

    const cfg = await loadConfig(dir, name);
    assert.equal(cfg.archive?.sources[0]?.to, "b");
    assert.equal(existsSync(marker), true);
  }
});

test("vefkit.config.json is used and a JavaScript config next to it is ignored", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vefkit-jsconfig-"));
  const marker = path.join(dir, "marker.txt");
  writeFileSync(path.join(dir, "vefkit.config.json"), JSON.stringify({ archive: { sources: [{ from: "in", to: "out" }] } }));
  writeFileSync(
    path.join(dir, "vefkit.config.mjs"),
    `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "ran");\nexport default {};\n`,
  );
  assert.equal((await loadConfig(dir)).archive?.sources[0]?.to, "out");
  assert.equal(existsSync(marker), false);
});

test("a config file that cannot be opened is reported as unreadable, not as invalid JSON", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vefkit-config-unreadable-"));
  // a folder where the file should be fails the same way on every system, with no mode bits needed
  mkdirSync(path.join(dir, "vefkit.config.json"));
  await assert.rejects(loadConfig(dir, "vefkit.config.json"), (err: Error) => {
    assert.ok(err instanceof ConfigError);
    assert.match(err.message, /vefkit\.config\.json cannot be read \(E[A-Z]+\): check the file's permissions$/);
    assert.doesNotMatch(err.message, /not valid JSON/);
    return true;
  });
});

test("a misspelled section or an option outside its section is an error, an unknown section is not", () => {
  const sources = [{ from: "/a", to: "a" }];
  const cases: [unknown, RegExp][] = [
    [{ archive: { sources }, secret: { rules: [] } }, /^"secret" is not a section of the config \(did you mean "secrets"\?\)$/],
    [{ achrive: { sources } }, /did you mean "archive"/],
    [{ Lint: {} }, /did you mean "lint"/],
    [{ archive: { sources }, mirror: false }, /^"mirror" is not a section of the config: it belongs in "archive"$/],
    [{ sources }, /it belongs in "archive"$/],
    [{ archive: { sources }, allowPatterns: ["x"] }, /it belongs in "secrets"$/],
    [{ archive: { sources, onSecret: "redact" } }, /^archive\.onSecret is not a known option here: it belongs in an entry of "archive\.sources"$/],
    [{ archive: { sources: [{ ...sources[0], mirror: false }] } }, /^archive\.sources\[0\]\.mirror is not a known option here: it belongs in "archive"$/],
  ];
  for (const [config, message] of cases) {
    assert.throws(() => parseConfig(config, "/x/vefkit.config.json"), (err: Error) => err instanceof ConfigError && message.test(err.message), JSON.stringify(config));
  }
  for (const name of ["_comment", "fleet", "init", "mytool"]) {
    assert.ok(parseConfig({ archive: { sources }, [name]: {} }, "/x/vefkit.config.json").archive, name);
  }
});

test("--config on a folder or a YAML file is a config error that says why", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vefkit-config-kind-"));
  writeFileSync(path.join(dir, "a.yaml"), "archive:\n");
  const fails = (name: string, message: RegExp) =>
    assert.rejects(loadConfig(dir, name), (err: Error) => err instanceof ConfigError && message.test(err.message));
  await fails(".", /is a folder; --config takes the config file/);
  await fails("a.yaml", /the config is a \.json file, or JavaScript/);
});

test("without a config, the error names the one in a folder above and does not use it", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vefkit-config-above-"));
  const sub = path.join(dir, "notes", "deep");
  mkdirSync(sub, { recursive: true });
  assert.throws(() => findConfigFile(sub), /no vefkit\.config\.json in .*\n {2}run "vefkit init"/);
  writeFileSync(path.join(dir, "vefkit.config.json"), "{}");
  assert.throws(() => findConfigFile(sub), (err: Error) => err instanceof ConfigError && err.message.includes(`there is one in ${dir}: run vefkit there`));
});
