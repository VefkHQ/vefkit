import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { doctorCommand, MIN_NODE_MAJOR, runDoctor } from "../src/commands/doctor.js";
import { commands } from "../src/commands/index.js";

interface Setup {
  root: string;
  repo: string;
  notes: string;
}

/** A git repo with a config that has one existing source folder. */
function setup(sources?: { from: string; to: string }[], gitInit = true): Setup {
  const root = mkdtempSync(path.join(tmpdir(), "vefkit-doctor-"));
  const repo = path.join(root, "archive");
  const notes = path.join(root, "notes");
  mkdirSync(repo);
  mkdirSync(notes);
  if (gitInit) execFileSync("git", ["init", "-q"], { cwd: repo });
  writeFileSync(
    path.join(repo, "vefkit.config.json"),
    JSON.stringify({ archive: { sources: sources ?? [{ from: notes, to: "notes" }] } }),
  );
  return { root, repo, notes };
}

async function runCommand(cwd: string, argv: string[] = []): Promise<{ code: number; lines: string[] }> {
  const lines: string[] = [];
  const code = await doctorCommand.run({ argv, cwd, log: (line) => lines.push(line) });
  return { code, lines };
}

test("doctor: a working setup passes, with a note about the missing remote", async () => {
  const { repo, notes } = setup();
  const checks = await runDoctor({ cwd: repo });
  assert.deepEqual(
    checks.filter((c) => c.status === "fail"),
    [],
  );
  assert.ok(checks.some((c) => c.status === "ok" && c.label === `source ${notes}`));
  assert.ok(checks.some((c) => c.status === "ok" && c.label.startsWith("git ")));
  assert.ok(checks.some((c) => c.status === "note" && /no remote/.test(c.label)));

  const { code, lines } = await runCommand(repo);
  assert.equal(code, 0);
  assert.ok(lines.some((l) => l.startsWith("✓ Node ")));
  assert.ok(lines.some((l) => l.startsWith("! ")));
  assert.ok(lines.some((l) => l.includes("All good")));
});

test("doctor: no remote note once a remote exists", async () => {
  const { repo } = setup();
  execFileSync("git", ["remote", "add", "origin", "https://example.invalid/archive.git"], { cwd: repo });
  const checks = await runDoctor({ cwd: repo });
  assert.equal(checks.filter((c) => c.status !== "ok").length, 0);
});

test("doctor: reports a missing source, a file and a symlink as sources, and exits 1", async () => {
  const { root, repo, notes } = setup();
  const file = path.join(root, "a-file.md");
  const link = path.join(root, "notes-link");
  writeFileSync(file, "x");
  symlinkSync(notes, link);
  writeFileSync(
    path.join(repo, "vefkit.config.json"),
    JSON.stringify({
      archive: {
        sources: [
          { from: notes, to: "a" },
          { from: path.join(root, "missing"), to: "b" },
          { from: file, to: "c" },
          { from: link, to: "d" },
        ],
      },
    }),
  );
  const checks = await runDoctor({ cwd: repo });
  const failed = checks.filter((c) => c.status === "fail");
  assert.equal(failed.length, 3);
  assert.match(failed[0]!.label, /missing does not exist/);
  assert.match(failed[1]!.label, /is not a folder/);
  assert.match(failed[2]!.label, /is a symlink/);
  for (const check of failed) assert.ok(check.hint);

  const { code, lines } = await runCommand(repo);
  assert.equal(code, 1);
  assert.ok(lines.includes("3 problems found."));
});

test("doctor: no config file fails with the hint to run init, and still shows Node and git", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vefkit-doctor-empty-"));
  const checks = await runDoctor({ cwd: dir });
  assert.equal(checks.length, 3);
  assert.equal(checks[2]!.status, "fail");
  assert.match(checks[2]!.label, /no vefkit\.config\.json/);
  assert.match(checks[2]!.hint ?? "", /vefkit init/);
});

test("doctor: invalid JSON and a config without archive fail", async () => {
  const { repo } = setup();
  writeFileSync(path.join(repo, "vefkit.config.json"), "{ not json");
  assert.match((await runDoctor({ cwd: repo })).at(-1)!.label, /is not valid JSON/);
  writeFileSync(path.join(repo, "vefkit.config.json"), "{}");
  assert.match((await runDoctor({ cwd: repo })).at(-1)!.label, /has no "archive" section/);
});

test("doctor: the archive repo must be a git repository", async () => {
  const { repo } = setup(undefined, false);
  const checks = await runDoctor({ cwd: repo });
  const failed = checks.filter((c) => c.status === "fail");
  assert.equal(failed.length, 1);
  assert.match(failed[0]!.label, /is not a git repository/);
  assert.match(failed[0]!.hint ?? "", /git init/);
});

test("doctor: old Node and missing git are reported; the repo check is skipped without git", async () => {
  const { repo } = setup();
  const checks = await runDoctor({ cwd: repo, nodeVersion: "18.20.4", gitVersion: () => null });
  assert.match(checks[0]!.label, /Node 18\.20\.4 is too old/);
  assert.match(checks[1]!.label, /git is not installed/);
  assert.ok(!checks.some((c) => /archive repo/.test(c.label)));
  assert.equal(checks.filter((c) => c.status === "fail").length, 2);
});

test("doctor: --config points at another file", async () => {
  const { root, repo } = setup();
  const elsewhere = mkdtempSync(path.join(tmpdir(), "vefkit-doctor-cwd-"));
  const { code, lines } = await runCommand(elsewhere, ["--config", path.join(repo, "vefkit.config.json")]);
  assert.equal(code, 0);
  assert.ok(lines.some((l) => l.includes(path.join(root, "notes"))));
});

test("doctor: is registered, has help, and MIN_NODE_MAJOR matches package.json engines", async () => {
  assert.ok(commands.includes(doctorCommand));
  const { code, lines } = await runCommand(process.cwd(), ["--help"]);
  assert.equal(code, 0);
  assert.match(lines.join("\n"), /Usage: vefkit doctor/);
  const pkg = JSON.parse(readFileSync(path.join(process.cwd(), "package.json"), "utf8")) as { engines: { node: string } };
  assert.equal(pkg.engines.node, `>=${MIN_NODE_MAJOR}`);
});
