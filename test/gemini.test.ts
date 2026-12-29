import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { renderGemini } from "../src/archive/gemini.js";
import { runArchive } from "../src/archive/run.js";
import { SessionSkip } from "../src/archive/session-page.js";
import { parseArchiveConfig } from "../src/config.js";

Object.assign(process.env, {
  GIT_AUTHOR_NAME: "vefkit test", GIT_AUTHOR_EMAIL: "test@vefkit.invalid",
  GIT_COMMITTER_NAME: "vefkit test", GIT_COMMITTER_EMAIL: "test@vefkit.invalid",
  GIT_CONFIG_GLOBAL: path.join(tmpdir(), "vefkit-no-global-gitconfig"), GIT_CONFIG_NOSYSTEM: "1",
});

// Hand-written from the Gemini CLI source linked in gemini.ts. No real session text.
const max = 65536;
const at = "2026-12-01T10:00:00.000Z";
const meta = { sessionId: "00000000-0000-4000-8000-000000000000", projectHash: "demo", startTime: at, lastUpdated: at, kind: "main" };
const user = (id: string, text: string, extra: object = {}) =>
  ({ id, timestamp: at, type: "user", content: [{ text }], ...extra });
const model = (id: string, text: string, extra: object = {}) =>
  ({ id, timestamp: at, type: "gemini", content: text, model: "example", ...extra });

const session = (prompt = "Rename the logo file"): object[] => [
  meta,
  user("c", "<session_context>\nhidden setup\n</session_context>"),
  { id: "i", timestamp: at, type: "info", content: "hidden notice" },
  user("u1", prompt),
  model("g1", "", {
    thoughts: [{ subject: "hidden", description: "hidden", timestamp: at }],
    tokens: { input: 1, output: 1, cached: 0, total: 2 },
    toolCalls: [{ id: "t1", name: "hidden_tool", args: { path: "hidden" }, status: "success", timestamp: at }],
  }),
  user("r1", "", { content: [{ functionResponse: { id: "t1", name: "hidden_tool", response: { output: "hidden" } } }] }),
  { $set: { lastUpdated: at, summary: "hidden summary" } },
  model("g2", "Renamed it."),
  { $future: { anything: "hidden" } },
];

/** The conversation as "User: …" and "Assistant: …" lines. */
function talk(records: Iterable<unknown>): string[] {
  const page = renderGemini(records, max).toString("utf8");
  return [...page.matchAll(/^## (User|Assistant)\n\n((?: {4}.*\n?)+)/gm)]
    .map(([, role, text]) => `${role}: ${text!.replace(/^ {4}/gm, "").trimEnd()}`);
}

test("the Gemini CLI reader keeps prompts and replies and nothing else", () => {
  const page = renderGemini(session(), max).toString("utf8");
  assert.equal(page, [
    "<!-- vefkit:gemini-session -->", "# Gemini CLI session", "", at, "",
    "## User", "", "    Rename the logo file", "",
    "## Assistant", "", "    Renamed it.", "",
  ].join("\n"));
});

test("text that Gemini CLI adds to a prompt stays off the page", () => {
  const files = [{ text: "\n--- Content from referenced files ---" }, { text: "\nContent from @a.md:\n" }, { text: "hidden" }];
  assert.deepEqual(talk([
    meta,
    user("1", "", { content: [{ text: "Read @a.md" }, ...files, { text: "\n--- End of content ---" }] }),
    user("2", "", { content: [{ text: "Now this" }, { text: "<hook_context>hidden</hook_context>" }] }),
    user("3", "hidden expansion", { displayContent: [{ text: "/review" }] }),
    user("4", "Here is the user's editor context as a JSON object. This is for your information only.\n{\"hidden\":1}"),
    user("5", "", { content: [{ text: "Look" }, { inlineData: { mimeType: "image/png", data: "hidden" } }] }),
    user("6", "", { content: "<task>my own tags</task>" }),
    model("7", "", { content: [{ text: "hidden thought", thought: true }, { text: "Done." }, { functionCall: { name: "hidden" } }] }),
  ]), ["User: Read @a.md", "User: Now this", "User: /review", "User: Look", "User: <task>my own tags</task>", "Assistant: Done."]);
});

test("a rewind removes the message and everything after it", () => {
  const start = [meta, user("1", "First"), model("2", "One"), user("3", "Second"), model("4", "Two")];
  assert.deepEqual(talk([...start, { $rewindTo: "3" }, user("5", "Third")]), ["User: First", "Assistant: One", "User: Third"]);
  // Gemini CLI drops everything when it does not know the id
  assert.deepEqual(talk([...start, { $rewindTo: "gone" }, user("5", "Third")]), ["User: Third"]);
});

test("$patch and $set change earlier messages in order", () => {
  const start = [meta, user("1", "First"), model("2", "One"), user("3", "Second"), model("4", "Two")];
  assert.deepEqual(talk([...start, { $patch: { id: "2", content: [{ text: "One, edited" }] } }]),
    ["User: First", "Assistant: One, edited", "User: Second", "Assistant: Two"]);
  assert.deepEqual(talk([...start, { $patch: {
    updates: [{ id: "4", content: [{ text: "Last" }] }, { id: "gone", content: "x" }, null],
    removeIds: ["2", 7], orderIds: ["3", "4", "1", "3", "gone"],
  } }]), ["User: Second", "Assistant: Last", "User: First"]);
  assert.deepEqual(talk([...start, { $set: { messages: [user("9", "Replaced"), "x"] } }, model("10", "Yes")]),
    ["User: Replaced", "Assistant: Yes"]);
  // the same id again is the newer version of the same message
  assert.deepEqual(talk([meta, user("1", "Hi"), model("2", "He"), model("2", "Hello")]), ["User: Hi", "Assistant: Hello"]);
});

/** What `/compress` appends: a summary, the newest messages under new ids, then one patch. */
function compress(old: string[], kept: object[], n: number): object[] {
  const ids = [`c${n}`, `s${n}`, `a${n}`, ...kept.map(m => (m as { id: string }).id)];
  return [
    user(`c${n}`, "<session_context>hidden</session_context>"),
    user(`s${n}`, "<state_snapshot>\nhidden summary\n</state_snapshot>"),
    model(`a${n}`, "", { content: [{ text: "Got it. Thanks for the additional context!" }] }),
    ...kept,
    { $patch: { removeIds: old, orderIds: ids } },
  ];
}

test("/compress does not take the conversation off the page or repeat it", () => {
  const start = [
    meta, user("1", "First"), model("2", "One"),
    user("3", "", { content: [{ text: "Second, expanded" }], displayContent: [{ text: "Second" }] }), model("4", "Two"),
  ];
  const once = [...start, ...compress(["1", "2", "3", "4"], [user("3b", "Second, expanded"), model("4b", "Two")], 1)];
  const all = ["User: First", "Assistant: One", "User: Second", "Assistant: Two"];
  assert.deepEqual(talk(once), all);
  assert.deepEqual(talk([...once, user("5", "Third")]), [...all, "User: Third"]);
  // a later rewind uses the new ids
  assert.deepEqual(talk([...once, user("5", "Third"), { $rewindTo: "3b" }]), all.slice(0, 2));
  const twice = [...once, user("5", "Third"), ...compress(["c1", "s1", "a1", "3b", "4b", "5"], [user("5b", "Third")], 2)];
  assert.deepEqual(talk(twice), [...all, "User: Third"]);
  assert.deepEqual(talk([...start, ...compress(["1", "2", "3", "4"], [], 1)]), all);
  // only the patch that belongs to the summary is special
  assert.deepEqual(talk([...once, user("5", "Third"), { $patch: { removeIds: ["5"] } }]), all);
});

test("anything that is not a complete main session is skipped", () => {
  const skip = (records: unknown[], reason: RegExp) =>
    assert.throws(() => renderGemini(records, max), (err: Error) => err instanceof SessionSkip && reason.test(err.message));
  skip([], /expected a Gemini CLI session/);
  skip([null, [], 1, user("1", "No metadata")], /expected a Gemini CLI session/);
  skip([meta], /no supported session content/);
  skip([{ ...meta, kind: "subagent" }, ...session().slice(1)], /subagent/);
  assert.throws(() => renderGemini(session(), 60), /maxFileSize/);
});

function setup(t: TestContext, from = "home/.gemini/tmp") {
  const root = mkdtempSync(path.join(tmpdir(), "vefkit-gemini-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const chats = path.join(root, "home/.gemini/tmp/demo/chats");
  const write = (rel: string, records: object[], tail = "") => {
    const file = path.join(chats, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, records.map(r => JSON.stringify(r)).join("\n") + "\n" + tail);
  };
  const repo = path.join(root, "archive");
  mkdirSync(repo);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  const config = parseArchiveConfig({
    sources: [{ from: path.join(root, from), to: "gemini", sessions: "markdown", sessionFormat: "gemini" }],
  }, repo);
  const lines: string[] = [];
  const run = (dryRun = false) => runArchive(config, { dryRun, verbose: true }, l => lines.push(l));
  return { repo, write, run, lines, out: () => lines.join("\n") };
}

test("archive turns the Gemini CLI folder into one page per session and an index", t => {
  const { repo, write, run, out } = setup(t);
  write("session-2026-12-01T10-00-aaaaaaaa.jsonl", session());
  write("session-2026-11-01T10-00-bbbbbbbb.json", [{ ...meta, messages: session("Old format").slice(1) }]);
  write("session-2026-10-01T10-00-cccccccc.json", [{ ...meta, messages: session("Before the move").slice(1) }]);
  write("session-2026-10-01T10-00-cccccccc.jsonl", session("After the move"));
  write("00000000-0000-4000-8000-000000000000/sub.jsonl", [{ ...meta, kind: "subagent" }, user("1", "hidden child")]);
  write("../logs.json", [{ hidden: true }]);
  write("../tool-outputs/session-x.json", [{ hidden: true }]);
  assert.equal(run(true).status, "dry-run");
  assert.ok(out().includes("Gemini CLI: 3 candidates, 3 with replies"), out());
  assert.ok(out().includes("older copy of the .jsonl session"), out());
  assert.equal(run().status, "committed");
  const dir = path.join(repo, "gemini/demo/chats");
  const files = execFileSync("git", ["ls-files"], { cwd: repo, encoding: "utf8" }).trim().split("\n");
  assert.deepEqual(files, [
    "INDEX.md", "session-2026-10-01T10-00-cccccccc.session.md",
    "session-2026-11-01T10-00-bbbbbbbb.session.md", "session-2026-12-01T10-00-aaaaaaaa.session.md",
  ].map(name => "gemini/demo/chats/" + name));
  const index = readFileSync(path.join(dir, "INDEX.md"), "utf8");
  for (const title of ["Rename the logo file", "Old format", "After the move"]) assert.ok(index.includes(title), index);
  for (const file of files) assert.ok(!readFileSync(path.join(repo, file), "utf8").includes("hidden"), file);
  assert.equal(run().status, "no-changes");
});

for (const [name, from, target] of [
  ["one project", "home/.gemini/tmp/demo", "gemini/chats"], ["the chats folder", "home/.gemini/tmp/demo/chats", "gemini"],
] as const) {
  test(`the source can also be ${name}`, t => {
    const { repo, write, run } = setup(t, from);
    write("session-a.jsonl", session());
    write("parent/sub.jsonl", [{ ...meta, kind: "subagent" }, user("1", "hidden child")]);
    assert.equal(run().status, "committed");
    assert.ok(existsSync(path.join(repo, target, "session-a.session.md")));
    assert.ok(!existsSync(path.join(repo, target, "parent")));
  });
}

test("a cut-off or broken session never replaces an existing page", t => {
  const { repo, write, run, out } = setup(t);
  write("session-a.jsonl", session());
  write("session-b.json", [{ ...meta, messages: session().slice(1) }]);
  assert.equal(run().status, "committed");
  const page = path.join(repo, "gemini/demo/chats/session-a.session.md");
  const before = readFileSync(page, "utf8");
  write("session-a.jsonl", session("Changed"), "{\"id\":\"x\",\"type\":\"us");
  write("session-b.json", [], "{\"sessionId\":\"x\",\"mess");
  assert.equal(run().status, "no-changes");
  assert.equal(readFileSync(page, "utf8"), before);
  assert.ok(out().includes("invalid or incomplete session JSONL, line 10"), out());
  assert.ok(out().includes("invalid or incomplete session export JSON"), out());
});

test("a secret in a Gemini CLI prompt blocks the archive", t => {
  const { repo, write, run } = setup(t);
  write("session-a.jsonl", session("Use " + "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"));
  assert.equal(run().status, "blocked");
  assert.ok(!existsSync(path.join(repo, "gemini")));
});
