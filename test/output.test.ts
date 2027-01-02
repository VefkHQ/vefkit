import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { portable } from "../src/printable.js";
import { archiveCommand } from "../src/commands/archive.js";
import { scanCommand } from "../src/commands/scan.js";
import type { Command } from "../src/commands/types.js";
import { parseFormat } from "../src/output.js";

// git needs an identity to commit; keep the tests independent of the machine's config
Object.assign(process.env, {
  GIT_AUTHOR_NAME: "vefkit test",
  GIT_AUTHOR_EMAIL: "test@vefkit.invalid",
  GIT_COMMITTER_NAME: "vefkit test",
  GIT_COMMITTER_EMAIL: "test@vefkit.invalid",
  GIT_CONFIG_GLOBAL: path.join(tmpdir(), "vefkit-no-global-gitconfig"),
  GIT_CONFIG_NOSYSTEM: "1",
});

// assembled at runtime so no token-shaped string sits in the repository
const FAKE_TOKEN = "ghp" + "_" + "aB3dE6gH9".repeat(4);

function write(file: string, content: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

/** An archive repo with one source folder `notes` (two clean files) and one source that does not exist. */
function archive(): { repo: string; notes: string } {
  const root = mkdtempSync(path.join(tmpdir(), "vefkit-output-"));
  const repo = path.join(root, "archive");
  const notes = path.join(root, "notes");
  mkdirSync(repo);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  write(path.join(notes, "a.md"), "a\n");
  write(path.join(notes, "b.md"), "b\n");
  write(path.join(notes, "node_modules/x.js"), "x\n");
  write(
    path.join(repo, "vefkit.config.json"),
    JSON.stringify({ archive: { sources: [{ from: "../notes", to: "notes" }, { from: "../gone", to: "gone" }] } }),
  );
  return { repo, notes };
}

/** Runs a command with `--format json` and returns the exit code and the parsed document. */
async function json(command: Command, cwd: string, argv: string[]): Promise<{ code: number; doc: any; raw: string }> {
  const lines: string[] = [];
  const code = await command.run({ argv: [...argv, "--format", "json"], cwd, log: (line) => lines.push(line) });
  // exactly one document and nothing else: the whole output must parse
  assert.equal(lines.length, 1, lines.join("\n"));
  return { code, doc: JSON.parse(lines[0]!), raw: lines[0]! };
}

test("archive --format json: a dry run, a commit, a clean run and a blocked run are one JSON document each", async () => {
  const { repo, notes } = archive();
  const source = (over: object) => ({
    from: portable(notes), to: "notes", missing: false, added: 0, modified: 0, removed: 0, unchanged: 0, excluded: 1, ...over,
  });
  const gone = {
    from: portable(path.join(path.dirname(notes), "gone")), to: "gone", missing: true,
    added: 0, modified: 0, removed: 0, unchanged: 0, excluded: 0,
  };

  const dry = await json(archiveCommand, repo, ["--dry-run"]);
  assert.equal(dry.code, 0);
  assert.deepEqual(dry.doc, {
    status: "dry-run",
    sources: [source({ added: 2 }), gone],
    secrets: [],
    allowed: [],
    unscanned: [],
    disabledRules: [],
    suppressed: 0,
    commit: null,
    pushed: false,
  });

  const committed = await json(archiveCommand, repo, []);
  assert.equal(committed.code, 0);
  assert.equal(committed.doc.status, "committed");
  assert.match(committed.doc.commit.hash, /^[0-9a-f]{7,40}$/);
  assert.equal(committed.doc.commit.message, "notes: sync 2 files (+2 ~0 -0)");
  assert.equal(committed.doc.pushed, false);

  const clean = await json(archiveCommand, repo, []);
  assert.deepEqual([clean.code, clean.doc.status, clean.doc.commit], [0, "no-changes", null]);
  assert.deepEqual(clean.doc.sources[0], source({ unchanged: 2 }));

  write(path.join(notes, "a.md"), `a\ntoken ${FAKE_TOKEN}\n`);
  for (const argv of [["--dry-run"], []]) {
    const blocked = await json(archiveCommand, repo, argv);
    assert.equal(blocked.code, 1);
    assert.equal(blocked.doc.status, "blocked");
    assert.deepEqual(blocked.doc.secrets, [
      {
        file: portable(path.join(notes, "a.md")),
        line: 2,
        rule: "github-token",
        description: "GitHub token",
        preview: "ghp_******** (40 chars)",
        archivePath: "notes/a.md",
      },
    ]);
    assert.equal(blocked.doc.commit, null);
    assert.ok(!blocked.raw.includes(FAKE_TOKEN));
  }
});

test("archive --format json: a secret in a file name is reported on line 0 with the name masked", async () => {
  const { repo, notes } = archive();
  write(path.join(notes, `${FAKE_TOKEN}.md`), "x\n");
  const blocked = await json(archiveCommand, repo, ["--dry-run"]);
  assert.equal(blocked.code, 1);
  assert.deepEqual(
    blocked.doc.secrets.map((s: { file: string; line: number; archivePath: string }) => [s.file, s.line, s.archivePath]),
    [["notes/********.md", 0, "notes/********.md"]],
  );
  assert.ok(!blocked.raw.includes(FAKE_TOKEN));
});

test("scan --format json: clean, findings and unchecked runs are one JSON document each", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vefkit-output-scan-"));
  write(path.join(dir, "notes/a.md"), "a\n");
  write(path.join(dir, "node_modules/x.js"), "x\n");
  const clean = await json(scanCommand, dir, []);
  assert.equal(clean.code, 0);
  assert.deepEqual(clean.doc, { status: "clean", scanned: 1, skipped: 1, secrets: [], unscanned: [], notices: [], disabledRules: [], suppressed: 0 });

  write(path.join(dir, "notes/b.md"), `one\ntwo ${FAKE_TOKEN}\n`);
  const found = await json(scanCommand, dir, []);
  assert.equal(found.code, 1);
  assert.equal(found.doc.status, "findings");
  assert.deepEqual(found.doc.secrets, [
    { file: "notes/b.md", line: 2, rule: "github-token", description: "GitHub token", preview: "ghp_******** (40 chars)" },
  ]);
  assert.ok(!found.raw.includes(FAKE_TOKEN));

  const gz = mkdtempSync(path.join(tmpdir(), "vefkit-output-gz-"));
  writeFileSync(path.join(gz, "broken.gz"), Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0xff, 0xff]));
  const unchecked = await json(scanCommand, gz, []);
  assert.equal(unchecked.code, 0);
  assert.equal(unchecked.doc.status, "unchecked");
  assert.equal(unchecked.doc.unscanned.length, 1);
  assert.equal(unchecked.doc.unscanned[0].file, "broken.gz");
});

test("an unknown --format value is a usage error for archive, scan and the helper", async () => {
  const { repo } = archive();
  const usage = (err: Error & { code?: string }) =>
    err.code === "ERR_PARSE_ARGS_INVALID_OPTION_VALUE" && /--format must be "text", "json" or "sarif" \(got "yaml"\)/.test(err.message);
  await assert.rejects(archiveCommand.run({ argv: ["--format", "yaml"], cwd: repo, log: () => {} }), usage);
  await assert.rejects(scanCommand.run({ argv: ["--format", "yaml"], cwd: repo, log: () => {} }), usage);
  assert.equal(parseFormat(undefined, ["text", "json"]), "text");
  assert.equal(parseFormat("json", ["text", "json"]), "json");
  assert.throws(() => parseFormat("x", ["text", "json", "sarif"]), /must be "text", "json" or "sarif"/);
});

test("docs/output-formats.md documents every key of both JSON documents", async () => {
  const { repo } = archive();
  const readme = readFileSync("docs/output-formats.md", "utf8");
  const keys = (value: unknown, out = new Set<string>()): Set<string> => {
    if (Array.isArray(value)) value.forEach((item) => keys(item, out));
    else if (value && typeof value === "object") {
      for (const [key, child] of Object.entries(value)) keys(child, out.add(key));
    }
    return out;
  };
  const dir = mkdtempSync(path.join(tmpdir(), "vefkit-output-doc-"));
  write(path.join(dir, "a.md"), `${FAKE_TOKEN}\n`);
  writeFileSync(path.join(dir, "broken.gz"), Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0xff, 0xff]));
  const docs = [(await json(archiveCommand, repo, [])).doc, (await json(scanCommand, dir, [])).doc];
  for (const key of [...keys(docs[0]), ...keys(docs[1])]) {
    assert.ok(readme.includes(`"${key}"`), `docs/output-formats.md does not document "${key}"`);
  }
});

test("archive reports coverage counts in JSON and keeps rewrite warnings in quiet previews", async () => {
  const { repo, notes } = archive();
  const sources = [
    { from: "../notes", to: "chat", sessions: "markdown", sessionFormat: "opencode" },
    { from: "../gone", to: "gone" },
  ];
  write(path.join(repo, "vefkit.config.json"), JSON.stringify({ archive: { sources } }));
  const session = (prompt: string) => JSON.stringify({
    info: { id: "ses_example" }, messages: [{ type: "user", text: prompt }],
  });
  const file = path.join(notes, "one.json");
  write(file, session("First prompt"));
  write(path.join(notes, "bad.json"), "{");
  const args = ["--only", "chat"];
  const first = await json(archiveCommand, repo, args);
  assert.equal(first.doc.sources.length, 1);
  const source = first.doc.sources[0];
  assert.deepEqual(source.coverage, {
    candidates: 2, withReplies: 0, promptOnly: 1, withoutPrompt: 0,
    skipped: 1, skipReasons: { "invalid or incomplete session export JSON": 1 },
    retained: 0, partial: 0, rewritten: 0,
  });
  assert.equal(source.excluded, 3);
  write(file, session("Different prompt"));
  const argv = [...args, "--dry-run", "--quiet"];
  const preview = await json(archiveCommand, repo, argv);
  assert.equal(preview.doc.sources[0].coverage.rewritten, 1);
  assert.doesNotMatch(preview.raw, /First prompt|Different prompt|one\.session\.md/);
  const lines: string[] = [];
  assert.equal(await archiveCommand.run({ cwd: repo, argv, log: line => lines.push(line) }), 0);
  assert.equal(lines.length, 2);
  assert.match(lines[0]!, /^! Earlier messages changed or disappeared in 1 OpenCode session/);
  assert.equal(lines[1], "    ! chat/one.session.md");
});

test("a permissions.allow finding carries its entry key path in JSON", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vefkit-output-entry-"));
  const token = "Zq8Kp3Wx9Lm2Vb7Nc4Td5Yh6";
  write(
    path.join(dir, ".claude/settings.local.json"),
    JSON.stringify({ permissions: { allow: [`Bash(curl -H "Authorization: Basic ${token}" https://example.invalid)`] } }),
  );
  const { code, doc } = await json(scanCommand, dir, []);
  assert.equal(code, 1);
  assert.equal(doc.secrets.length, 1);
  assert.equal(doc.secrets[0].line, 0);
  assert.equal(doc.secrets[0].rule, "claude-permission-allow");
  assert.equal(doc.secrets[0].entry, "permissions.allow[0]");
  assert.ok(!JSON.stringify(doc).includes(token));
});
