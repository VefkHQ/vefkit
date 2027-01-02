import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { doctorCommand, MIN_NODE_MAJOR, runDoctor } from "../src/commands/doctor.js";
import { commands } from "../src/commands/index.js";
import { openSessionFolders } from "../src/session-permissions.js";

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
  // an empty home: the developer's own session folders are not test data
  const home = mkdtempSync(path.join(tmpdir(), "vefkit-doctor-home-"));
  const code = await doctorCommand.run({ argv, cwd, home, log: (line) => lines.push(line) });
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

test("doctor: notes a branch without an upstream, and commits that were not pushed", async () => {
  const { root, repo } = setup();
  const run = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], { cwd: repo, stdio: "pipe" });
  const remote = path.join(root, "remote.git");
  execFileSync("git", ["init", "-q", "--bare", remote]);
  run("remote", "add", "origin", remote);
  run("add", "-A");
  run("commit", "-q", "-m", "first");
  const notes = async () => (await runDoctor({ cwd: repo })).filter((c) => c.status === "note").map((c) => c.label);

  assert.deepEqual(await notes(), ["the current branch has no upstream"]);

  const branch = execFileSync("git", ["branch", "--show-current"], { cwd: repo, encoding: "utf8" }).trim();
  run("push", "-q", "-u", "origin", branch);
  assert.deepEqual(await notes(), []);

  writeFileSync(path.join(repo, "a.txt"), "a\n");
  run("add", "-A");
  run("commit", "-q", "-m", "second");
  assert.deepEqual(await notes(), [`1 commit is not pushed to origin/${branch}`]);

  writeFileSync(path.join(repo, "b.txt"), "b\n");
  run("add", "-A");
  run("commit", "-q", "-m", "third");
  assert.deepEqual(await notes(), [`2 commits are not pushed to origin/${branch}`]);
  // a note is not a failure: the exit code stays 0, but the last line does not say "All good"
  const waiting = await runCommand(repo);
  assert.equal(waiting.code, 0);
  assert.equal(waiting.lines.at(-1), "No errors, 1 note to look at.");
  assert.ok(!waiting.lines.some((l) => l.includes("All good")));

  // on no branch there is nothing to set an upstream for: say so instead
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
  run("checkout", "-q", "--detach", head);
  assert.deepEqual(await notes(), ["HEAD is detached: the archive repo is on no branch"]);
  const detached = await runCommand(repo);
  assert.equal(detached.code, 0);
  assert.ok(detached.lines.some((l) => l.includes("git switch <branch>")));
  assert.ok(!detached.lines.some((l) => l.includes("git push -u")));
  assert.equal(detached.lines.at(-1), "No errors, 1 note to look at.");
});

/** A made-up home with session folders of the three tools, each folder with the given mode. */
function sessionHome(modes: { home?: number; claude?: number; projects?: number; codex?: number; sessions?: number; gemini?: number; tmp?: number }): string {
  const home = mkdtempSync(path.join(tmpdir(), "vefkit-doctor-perm-"));
  const make = (dir: string, mode: number | undefined) => {
    if (mode === undefined) return;
    mkdirSync(dir, { recursive: true });
    chmodSync(dir, mode);
  };
  make(path.join(home, ".claude"), modes.claude);
  make(path.join(home, ".claude", "projects"), modes.projects);
  make(path.join(home, ".codex"), modes.codex);
  make(path.join(home, ".codex", "sessions"), modes.sessions);
  make(path.join(home, ".gemini"), modes.gemini);
  make(path.join(home, ".gemini", "tmp"), modes.tmp);
  chmodSync(home, modes.home ?? 0o755);
  return home;
}

test("session folders: who besides the owner can get in is read from the mode bits on the way", { skip: process.platform === "win32" }, () => {
  const open = (modes: Parameters<typeof sessionHome>[0]) => openSessionFolders(sessionHome(modes), {}).map((f) => `${f.name}: ${f.open.join("+")}`);

  assert.deepEqual(open({ claude: 0o755, projects: 0o755, codex: 0o755, sessions: 0o755, gemini: 0o755, tmp: 0o755 }), ["Claude Code: group+others", "Codex: group+others", "Gemini CLI: group+others"]);
  assert.deepEqual(open({ claude: 0o755, projects: 0o750 }), ["Claude Code: group"]);
  assert.deepEqual(open({ claude: 0o755, projects: 0o711 }), ["Claude Code: group+others"]);
  assert.deepEqual(open({ claude: 0o751, projects: 0o755 }), ["Claude Code: group+others"]);
  assert.deepEqual(open({ claude: 0o750, projects: 0o755 }), ["Claude Code: group"]);
  // private somewhere on the way: nothing to say
  assert.deepEqual(open({ claude: 0o755, projects: 0o700, codex: 0o755, sessions: 0o700, gemini: 0o755, tmp: 0o700 }), []);
  assert.deepEqual(open({ claude: 0o700, projects: 0o755, codex: 0o700, sessions: 0o777, gemini: 0o700, tmp: 0o777 }), []);
  assert.deepEqual(open({ home: 0o700, claude: 0o755, projects: 0o755 }), []);
  // no folder, no tool, no note
  assert.deepEqual(open({}), []);
  assert.deepEqual(open({ claude: 0o755, codex: 0o755, gemini: 0o755 }), []);
});

test("session folders: overrides are followed, symlinks and Windows are left alone", { skip: process.platform === "win32" }, () => {
  const home = sessionHome({ claude: 0o755, projects: 0o755 });
  assert.deepEqual(openSessionFolders(home, {}, "win32"), []);

  const elsewhere = mkdtempSync(path.join(tmpdir(), "vefkit-doctor-codex-"));
  mkdirSync(path.join(elsewhere, "sessions"));
  chmodSync(path.join(elsewhere, "sessions"), 0o755);
  const geminiHome = mkdtempSync(path.join(tmpdir(), "vefkit-doctor-gemini-"));
  mkdirSync(path.join(geminiHome, ".gemini", "tmp"), { recursive: true });
  chmodSync(path.join(geminiHome, ".gemini"), 0o755);
  chmodSync(path.join(geminiHome, ".gemini", "tmp"), 0o755);
  const found = openSessionFolders(home, { CODEX_HOME: elsewhere, CLAUDE_CONFIG_DIR: path.join(home, "nowhere"), GEMINI_CLI_HOME: geminiHome });
  assert.deepEqual(found.map((f) => [f.name, f.folder]), [
    ["Codex", path.join(elsewhere, "sessions")],
    ["Gemini CLI", path.join(geminiHome, ".gemini", "tmp")],
  ]);
  assert.deepEqual(openSessionFolders(sessionHome({ gemini: 0o755, tmp: 0o755 }), { GEMINI_CLI_HOME: "" }).map((f) => f.name), ["Gemini CLI"]);
  assert.deepEqual(openSessionFolders(home, { CLAUDE_CONFIG_DIR: "rel", GEMINI_CLI_HOME: "relative/path" }), []);

  const linked = sessionHome({ claude: 0o755 });
  symlinkSync(path.join(home, ".claude", "projects"), path.join(linked, ".claude", "projects"));
  assert.deepEqual(openSessionFolders(linked, {}), []);
});

test("doctor: notes a session folder others can read, says how to close it, and changes nothing", { skip: process.platform === "win32" }, async () => {
  const { repo } = setup();
  const home = sessionHome({ claude: 0o755, projects: 0o755 });
  const projects = path.join(home, ".claude", "projects");
  const lines: string[] = [];
  const code = await doctorCommand.run({ argv: [], cwd: repo, home, log: (line) => lines.push(line) });

  assert.equal(code, 0);
  assert.ok(lines.includes(`! Claude Code sessions in ${projects} can be read by group and others on this machine`), lines.join("\n"));
  assert.ok(lines.some((l) => l.endsWith(`chmod 700 '${projects}'`)));
  // the count is every line marked "!": the open folder and the repo without a remote
  assert.equal(lines.filter((l) => l.startsWith("! ")).length, 2);
  assert.equal(lines.at(-1), "No errors, 2 notes to look at.");
  assert.equal(lstatSync(projects).mode & 0o777, 0o755);
  assert.equal(lstatSync(path.join(home, ".claude")).mode & 0o777, 0o755);

  // without a home the check does not run: a library caller's own folders are never looked at
  const checks = await runDoctor({ cwd: repo });
  assert.ok(!checks.some((c) => /sessions in/.test(c.label)));
  // and a private folder brings back the ordinary last line
  chmodSync(projects, 0o700);
  const again: string[] = [];
  await doctorCommand.run({ argv: [], cwd: repo, home, log: (line) => again.push(line) });
  assert.ok(again.at(-1)!.startsWith("All good"));
});
