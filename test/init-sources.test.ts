import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { CONFIG_SCHEMA_URL, initCommand, sourcesFromArgs, STARTER_CONFIG } from "../src/commands/init.js";
import { ConfigError, loadConfig } from "../src/config.js";

const freshDir = () => mkdtempSync(path.join(tmpdir(), "vefkit-init-sources-"));
const configFile = (dir: string) => path.join(dir, "vefkit.config.json");

async function runInit(cwd: string, argv: string[]): Promise<string[]> {
  const lines: string[] = [];
  assert.equal(await initCommand.run({ argv, cwd, log: (line) => lines.push(line) }), 0);
  return lines;
}

test("init <a> <b> writes exactly those sources, and the config loads", async () => {
  const root = freshDir();
  const repo = path.join(root, "archive");
  const exports = path.join(root, "Claude Exports");
  const notes = path.join(root, "notes");
  for (const dir of [repo, exports, notes]) mkdirSync(dir);

  const lines = await runInit(repo, [exports, notes]);
  const written = JSON.parse(readFileSync(configFile(repo), "utf8"));
  assert.deepEqual(written.archive.sources, [
    { from: exports, to: "claude-exports" },
    { from: notes, to: "notes" },
  ]);
  assert.equal(written.archive.mirror, STARTER_CONFIG.archive.mirror);

  const loaded = await loadConfig(repo);
  assert.deepEqual(
    loaded.archive?.sources.map((s) => [s.from, s.to, s.area]),
    [
      [exports, "claude-exports", "claude-exports"],
      [notes, "notes", "notes"],
    ],
  );
  assert.ok(lines.some((l) => l.includes(`${exports} → claude-exports/`)));
  assert.ok(lines.some((l) => l.includes("vefkit archive --dry-run")));
});

test("init without arguments still writes the starter config", async () => {
  const repo = freshDir();
  const lines = await runInit(repo, []);
  const { $schema, ...rest } = JSON.parse(readFileSync(configFile(repo), "utf8"));
  assert.deepEqual(rest, STARTER_CONFIG);
  assert.equal($schema, CONFIG_SCHEMA_URL);
  assert.ok(lines.some((l) => l.includes('edit "archive.sources"')));
});

test("a relative folder is kept as typed and resolves from the config folder", async () => {
  const root = freshDir();
  const repo = path.join(root, "archive");
  mkdirSync(repo);
  mkdirSync(path.join(root, "notes"));
  await runInit(repo, ["../notes"]);
  const written = JSON.parse(readFileSync(configFile(repo), "utf8"));
  assert.deepEqual(written.archive.sources, [{ from: "../notes", to: "notes" }]);
  assert.equal((await loadConfig(repo)).archive?.sources[0]?.from, path.join(root, "notes"));
});

test("folders inside the home directory are written with ~ so the config is portable", () => {
  const home = freshDir();
  mkdirSync(path.join(home, "Documents", "x"), { recursive: true });
  assert.deepEqual(sourcesFromArgs([path.join(home, "Documents", "x")], home, home), [
    { from: "~/Documents/x", to: "x" },
  ]);
  assert.deepEqual(sourcesFromArgs(["~/Documents/x"], freshDir(), home), [{ from: "~/Documents/x", to: "x" }]);
});

test("a missing folder, a file, a name clash and a dot folder are config errors and write nothing", async () => {
  const root = freshDir();
  const repo = path.join(root, "archive");
  mkdirSync(repo);
  mkdirSync(path.join(root, "a", "notes"), { recursive: true });
  mkdirSync(path.join(root, "b", "Notes"), { recursive: true });
  mkdirSync(path.join(root, ".hidden"));
  writeFileSync(path.join(root, "file.md"), "x\n");

  const cases: [string[], RegExp][] = [
    [[path.join(root, "nope")], /does not exist/],
    [[path.join(root, "file.md")], /not a folder/],
    [[path.join(root, "a", "notes"), path.join(root, "b", "Notes")], /would both be archived into "notes\/"/],
    [[path.join(root, ".hidden")], /cannot derive an archive folder name/],
  ];
  for (const [argv, message] of cases) {
    await assert.rejects(
      initCommand.run({ argv, cwd: repo, log: () => {} }),
      (err: Error) => err instanceof ConfigError && message.test(err.message),
    );
    assert.equal(existsSync(configFile(repo)), false);
  }
});

test(
  "a symlink to a folder is refused, because archive would treat it as a missing source",
  { skip: process.platform === "win32" ? "creating symlinks needs extra rights on Windows" : false },
  async () => {
    const root = freshDir();
    const repo = path.join(root, "archive");
    mkdirSync(repo);
    mkdirSync(path.join(root, "real-notes"));
    symlinkSync(path.join(root, "real-notes"), path.join(root, "notes-link"), "dir");

    await assert.rejects(
      initCommand.run({ argv: [path.join(root, "notes-link")], cwd: repo, log: () => {} }),
      (err: Error) => err instanceof ConfigError && /is a symlink; pass the real folder, not a symlink/.test(err.message),
    );
    assert.equal(existsSync(configFile(repo)), false);

    // the real folder works
    assert.equal(await initCommand.run({ argv: [path.join(root, "real-notes")], cwd: repo, log: () => {} }), 0);
  },
);
