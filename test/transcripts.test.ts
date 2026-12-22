import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { runArchive } from "../src/archive/run.js";
import { SessionSkip } from "../src/archive/session-page.js";
import { MAX_EXPORT_BYTES, readExport, renderAntigravity, renderMuse, renderOpenCode } from "../src/archive/transcripts.js";
import { parseArchiveConfig } from "../src/config.js";

const prompt = "Which trees grow here?";
const answer = "Two birches.";
const hidden = "omitted data";
const instant = "2026-01-02T03:04:05.000Z";
const time = Date.parse(instant);
const max = 4096;

function agyRequest(text = prompt, tail = `<ADDITIONAL_METADATA>${hidden}</ADDITIONAL_METADATA>`) {
  return {
    type: "USER_INPUT", source: "USER_EXPLICIT", status: "DONE", created_at: instant,
    content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>\n${tail}`,
  };
}

function agy(text = prompt) {
  const user = agyRequest(text);
  const reply = { type: "PLANNER_RESPONSE", source: "MODEL", status: "DONE", content: answer, thinking: hidden };
  return [
    { ...reply, content: hidden }, user,
    { ...user, source: "SYSTEM", content: hidden },
    { ...reply, status: "RUNNING", content: hidden },
    { ...reply, type: "RUN_COMMAND", content: hidden },
    { ...reply, tool_calls: [hidden] },
  ].map(row => JSON.stringify(row));
}

function opencode(text = prompt) {
  return {
    info: { id: "ses_example", title: hidden },
    messages: [
      { type: "synthetic", text: hidden }, { type: "user", time: { created: time }, text, files: [hidden] },
      { type: "assistant", content: [
        { type: "reasoning", text: hidden }, { type: "tool", state: hidden }, { type: "text", text: answer },
      ] },
      { type: "compaction", summary: hidden },
    ],
  };
}

function muse(text = prompt) {
  const record = (payload_type: string, payload: object, id = "root") => ({
    kind: "record", envelope: { stream: { kind: "session", id }, recorded_at: time * 1000, payload_type, payload },
  });
  const intent = {
    surface: "main", semantic_kind: { kind: "chat" }, source_session_id: "root",
    refill_blocks: [{ kind: "text", text }, { kind: "image", text: hidden }], model_messages: [hidden],
  };
  const reply = { kind: "assistant_message_committed", text: answer };
  const run = (event: object, id?: string) => record("runtime.session", { kind: "run", event }, id);
  return {
    export_schema_version: 1,
    sessions: [{ session_id: "child", root_session_id: "root" }, { session_id: "root", root_session_id: "root" }],
    events: [
      record("runtime.user_intent.accepted", intent),
      record("runtime.user_intent.materialized", intent),
      run({ kind: "reasoning_committed", encrypted_content: hidden, text: hidden }),
      run({ ...reply, text: hidden }, "child"),
      run({ ...reply, text: hidden, phase: "commentary" }),
      run(reply),
    ],
  };
}

test("each reader selects only conversation text, in order, with UTC dates", () => {
  for (const page of [
    renderAntigravity(agy(), max), renderOpenCode(opencode(), max), renderMuse(muse(), max),
  ]) {
    assert.ok(page.toString().endsWith(`${instant}\n\n## User\n\n    ${prompt}\n\n## Assistant\n\n    ${answer}\n`));
    assert.ok(!page.includes(hidden));
  }
});

test("Antigravity marks shortened replies and omits tagged replies without losing other turns", () => {
  const response = { type: "PLANNER_RESPONSE", source: "MODEL", status: "DONE", content: answer };
  const short = JSON.stringify({ ...response, truncated_fields: ["content"] });
  assert.match(renderAntigravity([...agy(), short], max).toString(), /shortened this response/);
  for (const content of ["The tag is <ADDITIONAL_METADATA>.", "<ADDITIONAL_METADATA>" + hidden]) {
    const reply = JSON.stringify({ ...response, content });
    const page = renderAntigravity([...agy(), reply, ...agy("What about shrubs?").slice(1)], max).toString();
    assert.ok(page.includes(prompt));
    assert.ok(page.includes(answer));
    assert.match(page, /Response omitted/);
    assert.ok(page.includes("What about shrubs?"));
    assert.ok(!page.includes(hidden));
    assert.ok(!page.includes("<ADDITIONAL_METADATA>"));
  }
});

test("Antigravity leaves a note for ambiguous requests and keeps the next exchange", () => {
  const pasted = agyRequest("Pasted <ADDITIONAL_METADATA>" + hidden);
  const other = agyRequest("Unexpected suffix", "<OTHER>" + hidden + "</OTHER>");
  const nested = agyRequest("Unexpected suffix</USER_REQUEST><OTHER>" + hidden);
  for (const request of [pasted, other, nested]) {
    const turns = [...agy(), JSON.stringify(request), ...agy("Next question").slice(1)];
    const page = renderAntigravity(turns, max).toString();
    assert.ok(page.includes(prompt));
    assert.ok(page.indexOf(prompt) < page.indexOf("Request omitted"));
    assert.ok(page.indexOf("Request omitted") < page.indexOf("Next question"));
    assert.ok(page.endsWith(answer + "\n"));
    assert.doesNotMatch(page, /Pasted|Unexpected suffix|ADDITIONAL_METADATA|OTHER/);
    assert.ok(!page.includes(hidden));
  }
});

test("a literal closing tag in a request leaves a note and keeps the reply", () => {
  const lines = agy("see </USER_REQUEST> in docs");
  const page = renderAntigravity(lines, max).toString();
  assert.match(page, /Request omitted/);
  assert.ok(page.endsWith(answer + "\n"));
  assert.doesNotMatch(page, /see |in docs|USER_REQUEST|ADDITIONAL_METADATA/);
  assert.ok(!page.includes(hidden));
});

test("a complete Antigravity request survives truncated metadata", () => {
  const row = { ...agyRequest(prompt, "<ADDITIONAL_METADATA>" + hidden), truncated_fields: ["content"] };
  const page = renderAntigravity([JSON.stringify(row), ...agy().slice(2)], max);
  assert.deepEqual(page, renderAntigravity(agy(), max));
  assert.ok(!page.includes(hidden));
});

test("finished Antigravity input rows without string content are ignored", () => {
  const expected = renderAntigravity(agy(), max);
  for (const content of [undefined, null, { text: hidden }]) {
    const row = JSON.stringify({ ...agyRequest(), content });
    assert.deepEqual(renderAntigravity([...agy(), row], max), expected);
  }
});

test("incomplete, empty, ambiguous and unsupported inputs are skipped", () => {
  assert.throws(() => renderAntigravity([...agy(), "{"], max), SessionSkip);
  assert.throws(() => renderAntigravity(agy().slice(0, 1), max), SessionSkip);
  assert.throws(() => renderAntigravity(agy().map(s => s.replace("</USER_REQUEST>", "")), max), /incomplete/);
  assert.throws(() => renderOpenCode(opencode("[redacted:text:msg_example]"), max), /placeholders/);
  assert.throws(() => renderOpenCode(muse(), max), SessionSkip);
  assert.throws(() => renderMuse({ ...muse(), export_schema_version: 2 }, max), SessionSkip);
  assert.throws(() => renderMuse({ ...muse(), sessions: [] }, max), SessionSkip);
  assert.throws(() => renderMuse({ ...muse(), diagnostics: { unparseable_lines: 2 } }, max), SessionSkip);
  assert.throws(() => renderMuse(muse(), 20), /maxFileSize/);
});

Object.assign(process.env, {
  GIT_AUTHOR_NAME: "vefkit test", GIT_AUTHOR_EMAIL: "test@vefkit.invalid",
  GIT_COMMITTER_NAME: "vefkit test", GIT_COMMITTER_EMAIL: "test@vefkit.invalid",
  GIT_CONFIG_GLOBAL: path.join(tmpdir(), "vefkit-no-global-gitconfig"), GIT_CONFIG_NOSYSTEM: "1",
});

function setup(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), "vefkit-readers-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (rel: string, data: string | Buffer) => {
    const file = path.join(root, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, data);
    return file;
  };
  const repo = path.join(root, "archive");
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  git("init", "-q");
  const config = parseArchiveConfig({
    repo, sources: ["antigravity", "opencode", "muse"].map(sessionFormat => ({
      from: "input/" + sessionFormat, to: sessionFormat, sessions: "markdown", sessionFormat,
    })),
  }, root);
  const lines: string[] = [];
  const run = (dryRun = false) => runArchive(config, { dryRun }, line => lines.push(line));
  return { repo, config, run, git, write, lines };
}

const logs = "input/antigravity/tree/.system_generated/logs/";
const read = (file: string) => readFileSync(file, "utf8");

test("an omitted Antigravity request cannot title the index or replace the last safe page by itself", t => {
  const { repo, run, git, write, lines } = setup(t);
  const file = logs + "transcript.jsonl";
  const pasted = JSON.stringify(agyRequest("<ADDITIONAL_METADATA>" + hidden));
  const session = [pasted, ...agy().slice(1)];
  write(file, session.join("\n"));
  assert.equal(run().status, "committed");
  const page = read(path.join(repo, "antigravity/tree.session.md"));
  const index = read(path.join(repo, "antigravity/INDEX.md"));
  assert.match(page, /Request omitted/);
  assert.ok(index.includes("[" + prompt + "]"));
  assert.ok(!index.includes("omitted"));
  assert.equal(run().status, "no-changes");
  const before = git("rev-parse", "HEAD");
  const cut = JSON.stringify({ ...agyRequest(), content: "<USER_REQUEST>cut" });
  const brokenTag = JSON.stringify(agyRequest(prompt, "<ADDITIONAL_MET"));
  const shortened = JSON.stringify({ ...agyRequest(), content: "<USER_REQUEST>cut", truncated_fields: ["content"] });
  for (const input of [[pasted], [...session, cut], [...session, brokenTag], [...session, shortened], [...session, "{"]]) {
    write(file, input.join("\n"));
    assert.equal(run().status, "no-changes");
    assert.equal(git("rev-parse", "HEAD"), before);
    assert.equal(read(path.join(repo, "antigravity/tree.session.md")), page);
    assert.equal(read(path.join(repo, "antigravity/INDEX.md")), index);
  }
  assert.ok(![page, index, ...lines].some(text => text.includes(hidden)));
});

test("three sources produce only Markdown and separate indexes, with no churn on rerun", t => {
  const { repo, config, run, git, write } = setup(t);
  const original = agy().join("\r\n");
  const file = write(logs + "transcript.jsonl", original);
  write(logs + "transcript_full.jsonl", original);
  write(logs + "subagents/other/transcript.jsonl", original);
  write("input/antigravity/notes.md", hidden);
  write("input/opencode/opencode.db", hidden);
  write("input/opencode/park/tree.json", JSON.stringify(opencode()));
  write("input/opencode/park/skip.json", JSON.stringify(opencode()));
  write("input/muse/tree.json", JSON.stringify(muse()));
  write("input/muse/tree.jsonl", hidden);
  config.exclude = ["park/skip.json"];
  assert.equal(run(true).status, "dry-run");
  assert.ok(!existsSync(path.join(repo, "muse")));
  assert.equal(run().status, "committed");
  assert.equal(read(file), original);
  const targets = ["antigravity", "muse", "opencode/park"];
  assert.deepEqual(git("ls-files").split("\n"), targets.flatMap(d => [d + "/INDEX.md", d + "/tree.session.md"]));
  for (const dir of targets) {
    const index = read(path.join(repo, dir, "INDEX.md"));
    assert.ok(index.includes(`| ${instant} | [${prompt}](./tree.session.md)`));
  }
  assert.equal(run().status, "no-changes");
  assert.equal(git("rev-list", "--count", "HEAD"), "1");
});

test("invalid replacements keep prior pages, including in mirror mode", t => {
  const { repo, run, git, write } = setup(t);
  const file = write("input/muse/tree.json", JSON.stringify(muse()));
  write(logs + "transcript.jsonl", agy().join("\n"));
  write("input/opencode/tree.json", JSON.stringify(opencode()));
  run();
  const before = git("rev-parse", "HEAD");
  const size = statSync(file).size;
  assert.throws(() => readExport(file, size - 1), /changed/);
  assert.throws(() => readExport(file, MAX_EXPORT_BYTES + 1), /32 MiB/);
  write("input/muse/tree.json", Buffer.from([0xff]));
  write("input/opencode/tree.json", "{");
  write(logs + "transcript.jsonl", agy().map(s => s.replace("</USER_REQUEST>", "")).join("\n"));
  assert.equal(run().status, "no-changes");
  assert.equal(git("rev-parse", "HEAD"), before);
  assert.ok(read(path.join(repo, "muse/INDEX.md")).includes(prompt));
  rmSync(file);
  assert.equal(run().status, "committed");
  assert.ok(!existsSync(path.join(repo, "muse/tree.session.md")));
});

test("changing readers cannot remove or overwrite another reader's pages", t => {
  const { repo, config, run, git, write } = setup(t);
  const name = "input/opencode/tree.json";
  const file = write(name, JSON.stringify(opencode()));
  assert.equal(run().status, "committed");
  const before = git("rev-parse", "HEAD");
  config.sources[1]!.sessionFormat = "muse";
  rmSync(file);
  assert.equal(run().status, "no-changes");
  write(name, JSON.stringify(muse("New conversation")));
  assert.throws(() => run(), /Refusing to overwrite/);
  assert.ok(read(path.join(repo, "opencode/tree.session.md")).includes(prompt));
  assert.ok(read(path.join(repo, "opencode/INDEX.md")).includes(prompt));
  assert.equal(git("rev-parse", "HEAD"), before);
});

test("a finding in an exported message blocks the entire archive even with allowSecrets", t => {
  const { repo, run, config, write, lines, git } = setup(t);
  const token = "ghp" + "_" + "b9HgK8am3vx2".repeat(3);
  config.allowSecrets = ["*.md"];
  write(logs + "transcript.jsonl", agy().join("\n"));
  write("input/opencode/tree.json", JSON.stringify(opencode(token)));
  write("input/muse/tree.json", JSON.stringify(muse(token)));
  for (const dry of [true, false]) {
    const result = run(dry);
    assert.equal(result.status, "blocked");
    assert.equal(result.secrets.length, 4);
  }
  assert.ok(!lines.join("\n").includes(token));
  assert.ok(!existsSync(path.join(repo, "antigravity")));
  assert.equal(git("ls-files"), "");
});
