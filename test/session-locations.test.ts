import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { doctorCommand } from "../src/commands/doctor.js";
import { sessionLocations } from "../src/session-locations.js";

function fixture(t: TestContext) {
  const home = mkdtempSync(path.join(tmpdir(), "vefkit home ü-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const file = (rel: string) => {
    const abs = path.join(home, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, "private contents");
    return abs;
  };
  const found = (env: NodeJS.ProcessEnv = {}) =>
    sessionLocations(home, env).filter((s) => s.status === "found").map((s) => s.name);
  return { home, file, found };
}

test("session locations: distinguish Antigravity clients and check only the documented file names", (t) => {
  const { file, found } = fixture(t);
  file(".gemini/antigravity-cli/brain/id/.system_generated/logs/transcript_full.jsonl");
  file(".local/share/muse/session-index.db");
  file(".local/share/muse/sessions/other/01/01/id/session.jsonl");
  file(".local/share/opencode/opencode.db-wal");
  assert.deepEqual(found(), []);

  for (const client of ["antigravity-cli", "antigravity", "antigravity-ide"]) {
    file(`.gemini/${client}/brain/id/.system_generated/logs/transcript.jsonl`);
  }
  file(".local/share/muse/sessions/2026/12/21/id/session.jsonl");
  file(".local/share/opencode/opencode.db");
  assert.deepEqual(found(), ["Antigravity CLI (agy)", "Antigravity app", "Antigravity IDE", "OpenCode", "Muse Code"]);
});

test("session locations: XDG data, relative and absolute OpenCode paths and in-memory mode", (t) => {
  const { home, file, found } = fixture(t);
  const data = path.join(home, "custom data");
  file("custom data/muse/sessions/2026/12/21/id/session.jsonl");
  const db = file("custom data/opencode/preview.db");
  file(".local/share/opencode/opencode.db");
  assert.deepEqual(found({ XDG_DATA_HOME: data }), ["Muse Code"]);
  assert.deepEqual(found({ XDG_DATA_HOME: data, OPENCODE_DB: "preview.db" }), ["OpenCode", "Muse Code"]);
  assert.deepEqual(found({ OPENCODE_DB: db }), ["OpenCode"]);
  assert.deepEqual(found({ OPENCODE_DB: ":memory:" }), []);
  assert.deepEqual(found({ OPENCODE_DB: "*.db" }), []);
  assert.deepEqual(found({ OPENCODE_DB: "" }), []);
  assert.deepEqual(found({ XDG_DATA_HOME: "" }), ["OpenCode"]);
});

test("session locations: custom agent homes, compressed rollouts and separate archived sessions", (t) => {
  const { home, file, found } = fixture(t);
  file("custom/projects/project/id.jsonl");
  file("custom/sessions/2026/01/02/rollout-id.jsonl.zst");
  file("custom/archived_sessions/rollout-id.jsonl");
  file("custom/.gemini/tmp/project/chats/session-id.jsonl");
  file(".cursor/projects/project/agent-transcripts/id/id.jsonl");
  assert.deepEqual(found(), ["Cursor"]);
  const custom = path.join(home, "custom");
  assert.deepEqual(found({ CLAUDE_CONFIG_DIR: "~/custom", CODEX_HOME: custom, GEMINI_CLI_HOME: custom }),
    ["Claude Code", "Codex", "Codex archived", "Cursor", "Gemini CLI"]);
});

test("doctor --sessions: a mounted home needs no config and reveals no project names or text", async (t) => {
  const { home, file } = fixture(t);
  file("backup/.claude/projects/private-project/private-session.jsonl");
  file("vefkit.config.json");
  const lines: string[] = [];
  const run = (...argv: string[]) => doctorCommand.run({ argv, cwd: home, log: (l) => lines.push(l) });
  assert.equal(await run("--sessions", "--home", "backup"), 0);
  assert.ok(lines.some((s) => s.startsWith("✓ Claude Code") && s.includes(path.join(home, "backup", ".claude"))));
  assert.doesNotMatch(lines.join("\n"), /private|archive --dry-run/);
  await assert.rejects(run("--sessions", "--home", "missing"), /existing directory/);
  await assert.rejects(run("--home", "backup"), /requires --sessions/);
  await assert.rejects(run("--sessions", "--config", "other.json"), /cannot be used with --config/);
});

test("doctor --sessions --home never reports the live database as part of a backup", (t) => {
  const { home, file } = fixture(t);
  const db = file("live/preview.db");
  file("backup/.local/share/muse/sessions/2026/12/21/id/session.jsonl");
  const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
  const output = execFileSync(process.execPath, [cli, "doctor", "--sessions", "--home", "backup"], {
    cwd: home,
    env: { ...process.env, OPENCODE_DB: db, XDG_DATA_HOME: path.join(home, "live") },
    encoding: "utf8",
  });
  assert.match(output, /✓ Muse Code/);
  assert.match(output, /! OpenCode.*no match/);
  assert.ok(output.indexOf("✓ Muse Code") < output.indexOf("! "), "what was found comes first");
  assert.doesNotMatch(output, /preview\.db/);
});

test("session locations: skip linked directories inside a backup", (t) => {
  const { home, file, found } = fixture(t);
  file("live/share/opencode/opencode.db");
  symlinkSync(path.join(home, "live"), path.join(home, ".local"), "junction");
  assert.deepEqual(found(), []);
});
