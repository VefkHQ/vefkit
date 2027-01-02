import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import * as zlib from "node:zlib";
import { runArchive } from "../src/archive/run.js";
import { scanFile } from "../src/archive/secrets.js";
import { SessionSkip } from "../src/archive/session-page.js";
import { renderCodex } from "../src/archive/transcripts.js";
import { parseArchiveConfig } from "../src/config.js";

Object.assign(process.env, {
  GIT_AUTHOR_NAME: "vefkit test", GIT_AUTHOR_EMAIL: "test@vefkit.invalid",
  GIT_COMMITTER_NAME: "vefkit test", GIT_COMMITTER_EMAIL: "test@vefkit.invalid",
  GIT_CONFIG_GLOBAL: path.join(tmpdir(), "vefkit-no-global-gitconfig"), GIT_CONFIG_NOSYSTEM: "1",
});

// Hand-written from the Codex source definitions linked in renderCodex (openai/codex at
// 77ddaaf1): a `{ timestamp, type, payload }` line, with `response_item` payloads from
// `ResponseItem`. No real session text.
const max = 65536;
const at = "2026-12-01T10:00:00.000Z";
const line = (type: string, payload: object, timestamp = at) => JSON.stringify({ timestamp, type, payload });
const message = (role: string, kind: string, text: string) =>
  line("response_item", { type: "message", role, content: [{ type: kind, text }] });

function rollout(prompt = "Rename the logo file"): string[] {
  return [
    line("session_meta", { id: "00000000-0000-4000-8000-000000000000", cwd: "/work/demo" }),
    message("developer", "input_text", "hidden developer rules"),
    message("user", "input_text", "<environment_context>\n  <cwd>/work/demo</cwd>\n</environment_context>"),
    message("user", "input_text", "<user_instructions>hidden project rules</user_instructions>"),
    message("user", "input_text", "# AGENTS.md instructions for /work/demo\n\n<INSTRUCTIONS>\nhidden agents text\n</INSTRUCTIONS>"),
    message("user", "input_text", "<user_shell_command>\n<command>\nhidden\n</command>\n</user_shell_command>"),
    message("user", "input_text", "<turn_aborted>hidden</turn_aborted>"),
    message("user", "input_text", "<skills_instructions>hidden"),
    line("response_item", { type: "message", role: "user", content: [
      { type: "input_text", text: "<environment_context>hidden</environment_context>" },
      { type: "input_text", text: "Second part of the prompt" },
    ] }),
    line("response_item", { type: "custom_tool_call", name: "apply_patch", input: "hidden patch", call_id: "c2" }),
    line("response_item", { type: "tool_search_call", execution: "client", arguments: { query: "hidden" } }),
    message("user", "input_text", "<task>keep my own tags</task>"),
    line("turn_context", { cwd: "/work/demo", model: "example" }),
    message("user", "input_text", prompt),
    line("response_item", { type: "reasoning", summary: [{ type: "summary_text", text: "hidden reasoning" }], encrypted_content: "x" }),
    message("assistant", "output_text", "Renamed it."),
    line("response_item", { type: "function_call", name: "shell", arguments: "{\"command\":[\"hidden-argument\"]}", call_id: "c1" }),
    line("response_item", { type: "function_call_output", call_id: "c1", output: "hidden output" }),
    line("response_item", { type: "local_shell_call", status: "completed", action: { type: "exec", command: ["hidden"] } }),
    line("event_msg", { type: "token_count", info: null }),
    line("future_kind", { anything: "hidden future payload" }),
    line("response_item", { type: "future_item", text: "hidden future item" }),
  ];
}

test("the Codex reader keeps prompts, replies and one line per tool call, and skips everything else", () => {
  const page = renderCodex(rollout(), max).toString("utf8");
  assert.equal(page, [
    "<!-- vefkit:codex-session -->", "# Codex session", "", at, "",
    "## User", "", "    Second part of the prompt", "",
    "## Tool", "", "    apply_patch", "",
    "## Tool", "", "    tool_search_call", "",
    "## User", "", "    <task>keep my own tags</task>", "",
    "## User", "", "    Rename the logo file", "",
    "## Assistant", "", "    Renamed it.", "",
    "## Tool", "", "    shell", "",
    "## Tool", "", "    local_shell_call", "",
  ].join("\n"));
  assert.ok(!page.includes("hidden"));
});

test("text that Codex itself writes as the user stays off the page", () => {
  const page = renderCodex([
    ...[
      "<codex_internal_context source=\"memory\">\nhidden\n</codex_internal_context>",
      "<goal_context>hidden</goal_context>",
      "<hook_prompt hook_run_id=\"run-1\">hidden</hook_prompt>",
      "<external_calendar>hidden\nhidden</external_calendar>",
      "<agent_message_board_notification>hidden</agent_message_board_notification>",
      "<recommended_plugins>hidden</recommended_plugins>",
      "Warning: The maximum number of unified exec processes you can keep open is 60 (hidden)",
      "Warning: apply_patch was requested via shell, hidden. Use the apply_patch tool instead of exec_command.",
      "Warning: Your account was flagged for potentially high-risk cyber activity (hidden)",
    ].map(text => message("user", "input_text", text)),
    line("response_item", { type: "message", role: "user", content: [
      { type: "input_text", text: "<image name=[Image #1] path=\"/home/demo/hidden.png\">" },
      { type: "input_image", image_url: "data:hidden" },
      { type: "input_text", text: "</image>" },
      { type: "input_text", text: "What is wrong in this picture?" },
    ] }),
    line("response_item", { type: "web_search_call", status: "completed", action: { type: "search", query: "hidden" } }),
    line("response_item", { type: "image_generation_call", status: "completed", result: "hidden" }),
    // typed by a person
    message("user", "input_text", "<external_notes>mine</external_notes> and a question"),
    message("user", "input_text", "<image> is the tag to use, right?"),
    message("user", "input_text", "Warning: this is my own note"),
    message("user", "input_text", "<codex_internal_context source=\"user_goal\">ship it</codex_internal_context>"),
  ], max).toString("utf8");
  assert.ok(!page.includes("hidden"), page);
  assert.deepEqual(page.split("\n").filter(l => l.startsWith("    ")).map(l => l.trim()), [
    "What is wrong in this picture?", "[Image]", "web_search_call", "image_generation_call",
    "<external_notes>mine</external_notes> and a question", "<image> is the tag to use, right?",
    "Warning: this is my own note", "<codex_internal_context source=\"user_goal\">ship it</codex_internal_context>",
  ]);
});

test("a broken or half-written line does not stop the file", () => {
  const lines = rollout();
  lines.splice(3, 0, "{not json", "", "[1,2]", "null");
  lines.push("{\"timestamp\":\"" + at + "\",\"type\":\"response_item\",\"payload\":{\"type\":\"mess");
  assert.equal(renderCodex(lines, max).toString("utf8"), renderCodex(rollout(), max).toString("utf8"));
});

test("a rollout without conversation content is skipped", () => {
  assert.throws(() => renderCodex(rollout().slice(0, 2), max), SessionSkip);
  assert.throws(() => renderCodex(["{"], max), SessionSkip);
});

test("archive turns a CODEX_HOME folder into one page per session and names a damaged compressed file", t => {
  const root = mkdtempSync(path.join(tmpdir(), "vefkit-codex-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const sessions = path.join(root, "codex-home", "sessions", "2026", "12", "01");
  mkdirSync(sessions, { recursive: true });
  writeFileSync(path.join(sessions, "rollout-2026-12-01T10-00-00-aaaa.jsonl"), rollout().join("\n") + "\n");
  writeFileSync(path.join(sessions, "rollout-2026-12-01T11-00-00-bbbb.jsonl.zst"), "not zstd");
  writeFileSync(path.join(root, "codex-home", "sessions", "notes.jsonl"), rollout().join("\n"));
  const repo = path.join(root, "archive");
  mkdirSync(repo);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  const env = { CODEX_HOME: path.join(root, "codex-home") };
  const config = parseArchiveConfig({ sources: [{ preset: "codex", to: "codex" }] }, repo, home, env);
  const lines: string[] = [];
  const result = runArchive(config, { dryRun: true, verbose: true }, l => lines.push(l));
  const out = lines.join("\n");
  assert.ok(out.includes(`${path.join(root, "codex-home", "sessions").replaceAll("\\", "/")} (codex preset, CODEX_HOME) → codex/`), out);
  assert.ok(out.includes("2026/12/01/rollout-2026-12-01T10-00-00-aaaa.session.md"), out);
  assert.ok(out.includes("Codex: 2 candidates, 1 with replies"), out);
  assert.ok(out.includes("rollout-2026-12-01T11-00-00-bbbb.jsonl.zst") && /damaged \.zst session|needs Node 22\.15/.test(out), out);
  assert.ok(out.includes("not a Codex session"), out);
  assert.equal(result.status, "dry-run");

  assert.equal(runArchive(config, {}, () => {}).status, "committed");
  const page = readFileSync(path.join(repo, "codex/2026/12/01/rollout-2026-12-01T10-00-00-aaaa.session.md"), "utf8");
  assert.ok(page.includes("Rename the logo file"));
  assert.ok(readFileSync(path.join(repo, "codex/2026/12/01/INDEX.md"), "utf8").includes("Second part of the prompt"));
  assert.equal(execFileSync("git", ["status", "--porcelain"], { cwd: repo, encoding: "utf8" }), "");
});

test("a secret in a Codex prompt blocks the archive", t => {
  const root = mkdtempSync(path.join(tmpdir(), "vefkit-codex-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sessions = path.join(root, "home", ".codex", "sessions", "2026", "12", "01");
  mkdirSync(sessions, { recursive: true });
  const token = "ghp" + "_" + "b9HgK8am3vx2".repeat(3);
  writeFileSync(path.join(sessions, "rollout-2026-12-01T10-00-00-aaaa.jsonl"), rollout("use " + token).join("\n"));
  const repo = path.join(root, "archive");
  mkdirSync(repo);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  const config = parseArchiveConfig({ sources: [{ preset: "codex", to: "codex" }] }, repo, path.join(root, "home"), {});
  const lines: string[] = [];
  const result = runArchive(config, {}, l => lines.push(l));
  assert.equal(result.status, "blocked");
  assert.ok(!lines.join("\n").includes(token));
});

test("a session that Codex compressed gives the same page and keeps its place with mirror on", { skip: !zlib.zstdCompressSync && "needs zstd in Node" }, t => {
  const root = mkdtempSync(path.join(tmpdir(), "vefkit-codex-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sessions = path.join(root, "home", ".codex", "sessions", "2026", "12", "01");
  mkdirSync(sessions, { recursive: true });
  const plain = path.join(sessions, "rollout-2026-12-01T10-00-00-aaaa.jsonl");
  const text = rollout().join("\n") + "\n";
  writeFileSync(plain, text);
  const repo = path.join(root, "archive");
  mkdirSync(repo);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  const config = parseArchiveConfig({ mirror: true, sources: [{ preset: "codex", to: "codex" }] }, repo, path.join(root, "home"), {});
  const run = () => {
    const out: string[] = [];
    return { status: runArchive(config, { verbose: true }, l => out.push(l)).status, out: out.join("\n") };
  };
  assert.equal(run().status, "committed");
  const page = path.join(repo, "codex/2026/12/01/rollout-2026-12-01T10-00-00-aaaa.session.md");
  const before = readFileSync(page, "utf8");

  // two frames, as an appended file has
  const packed = Buffer.concat([zlib.zstdCompressSync(Buffer.from(text.slice(0, 300))), zlib.zstdCompressSync(Buffer.from(text.slice(300)))]);
  writeFileSync(plain + ".zst", packed);
  const both = run();
  assert.equal(both.status, "no-changes");
  assert.match(both.out, /compressed copy of the \.jsonl session/);

  rmSync(plain);
  assert.equal(run().status, "no-changes");
  assert.equal(readFileSync(page, "utf8"), before);

  // one that cannot be read does not remove the page either
  writeFileSync(plain + ".zst", packed.subarray(0, packed.length - 20));
  const cut = run();
  assert.equal(cut.status, "no-changes");
  assert.match(cut.out, /incomplete or damaged \.zst session/);
  assert.equal(readFileSync(page, "utf8"), before);
});

test("scan looks inside a zstd file", { skip: !zlib.zstdCompressSync && "needs zstd in Node" }, () => {
  const token = "ghp" + "_" + "b9HgK8am3vx2".repeat(3);
  const packed = zlib.zstdCompressSync(Buffer.from(`line\nkey ${token}\n`));
  const scan = scanFile(packed, 1e6);
  assert.deepEqual([scan.findings.map(f => [f.rule, f.line]), scan.unscanned], [[["github-token", 2]], null]);
  const long = zlib.zstdCompressSync(Buffer.from(`key ${token}\n${"some text\n".repeat(50_000)}`));
  for (const part of [scanFile(long, 300_000), scanFile(long.subarray(0, long.length - 4), 1e6)]) {
    assert.equal(part.findings.length, 1);
    assert.match(part.unscanned!, /^zstd file not fully checked: (?:corrupt|larger than the size limit once unpacked)$/);
  }
  // bytes after the last frame are not silently left out
  assert.notEqual(scanFile(Buffer.concat([packed, Buffer.from(`\nkey ${token}`)]), 1e6).unscanned, null);
});
