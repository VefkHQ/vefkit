import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { SECRET_RULES } from "../src/archive/secrets.js";
import { archiveCommand } from "../src/commands/archive.js";
import { lintCommand } from "../src/commands/lint.js";
import { scanCommand } from "../src/commands/scan.js";
import type { Command } from "../src/commands/types.js";
import { LINT_RULES } from "../src/lint/rules/index.js";
import { artifactUri, fingerprint, SARIF_SCHEMA } from "../src/sarif.js";
import { validateSchema, type JsonSchema } from "./helpers/json-schema.js";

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
const schema = JSON.parse(readFileSync(path.join("test", "fixtures", "sarif", "sarif-schema-2.1.0.json"), "utf8")) as JsonSchema;

function write(file: string, content: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

interface Sarif {
  $schema: string;
  version: string;
  runs: {
    invocations?: { executionSuccessful: boolean; toolExecutionNotifications: unknown[] }[];
    tool: { driver: { name: string; version: string; rules: { id: string; helpUri?: string; fullDescription: { text: string }; help: { text: string; markdown: string }; properties: Record<string, unknown> }[] } };
    results: {
      ruleId: string;
      ruleIndex: number;
      level: string;
      message: { text: string };
      locations: { physicalLocation: { artifactLocation: { uri: string; uriBaseId?: string }; region?: { startLine: number; startColumn?: number } } }[];
      partialFingerprints: Record<string, string>;
    }[];
  }[];
}

/** Runs a command with `--format sarif`, checks the output against the SARIF schema, and returns it. */
async function sarif(command: Command, cwd: string, argv: string[]): Promise<{ code: number; doc: Sarif; raw: string }> {
  const lines: string[] = [];
  const code = await command.run({ argv: [...argv, "--format", "sarif"], cwd, log: (line) => lines.push(line) });
  assert.equal(lines.length, 1, "exactly one document and nothing else");
  const doc = JSON.parse(lines[0]!) as Sarif;
  assert.deepEqual(validateSchema(doc, schema), []);
  // GitHub code scanning requires these texts, each of at most 1024 characters
  for (const rule of doc.runs[0]!.tool.driver.rules) {
    for (const text of [rule.fullDescription.text, rule.help.text, rule.help.markdown]) assert.ok(text && text.length <= 1024, rule.id);
  }
  assert.ok(!lines[0]!.includes(FAKE_TOKEN), "the secret value is in the SARIF output");
  return { code, doc, raw: lines[0]! };
}

test("the schema validator rejects a document that is not SARIF", () => {
  assert.deepEqual(validateSchema({ version: "2.1.0", runs: [] }, schema), []);
  assert.ok(validateSchema({ version: "2.0.0", runs: [] }, schema).length > 0);
  assert.ok(validateSchema({ version: "2.1.0" }, schema).some((p) => p.includes('missing "runs"')));
  const badLine = { version: "2.1.0", runs: [{ tool: { driver: { name: "x" } }, results: [{ message: { text: "m" }, locations: [{ physicalLocation: { region: { startLine: 0 } } }] }] }] };
  assert.ok(validateSchema(badLine, schema).some((p) => p.includes("startLine")));
  assert.ok(validateSchema({ version: "2.1.0", runs: [{ tool: { driver: {} } }] }, schema).some((p) => p.includes('missing "name"')));
});

test("scan --format sarif: valid SARIF with rules, one result per finding and stable fingerprints", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vefkit-sarif-"));
  write(path.join(dir, "notes/a b.md"), `one\ntoken ${FAKE_TOKEN}\n`);
  write(path.join(dir, "clean.md"), "nothing\n");
  const { code, doc } = await sarif(scanCommand, dir, []);
  assert.equal(code, 1);
  assert.deepEqual([doc.$schema, doc.version, doc.runs.length], [SARIF_SCHEMA, "2.1.0", 1]);
  const run = doc.runs[0]!;
  assert.equal(run.tool.driver.name, "vefkit");
  assert.match(run.tool.driver.version, /^\d+\.\d+\.\d+/);
  assert.deepEqual(run.tool.driver.rules.map((rule) => rule.id), SECRET_RULES.map((rule) => rule.id));
  assert.equal(run.results.length, 1);
  const result = run.results[0]!;
  assert.equal(result.ruleId, "github-token");
  assert.equal(run.tool.driver.rules[result.ruleIndex]!.id, "github-token");
  assert.equal(result.level, "error");
  assert.match(result.message.text, /^GitHub token: ghp_\*{8} \(40 chars\)\./);
  assert.deepEqual(result.locations[0]!.physicalLocation, {
    artifactLocation: { uri: "notes/a%20b.md", uriBaseId: "%SRCROOT%" },
    region: { startLine: 2 },
  });
  assert.deepEqual(result.partialFingerprints, { "vefkitSecret/v1": fingerprint("github-token", "notes/a b.md", 2) });
  // a second run gives the same fingerprint; another line gives another one
  assert.deepEqual((await sarif(scanCommand, dir, [])).doc.runs[0]!.results[0]!.partialFingerprints, result.partialFingerprints);
  assert.notEqual(fingerprint("github-token", "notes/a b.md", 3), fingerprint("github-token", "notes/a b.md", 2));
  assert.equal(fingerprint("r", "a\\b.md", 1), fingerprint("r", "a/b.md", 1));

  const clean = await sarif(scanCommand, dir, ["clean.md"]);
  assert.deepEqual([clean.code, clean.doc.runs[0]!.results], [0, []]);
});

test("archive --format sarif: paths are relative to the archive repo, and a name finding has no region", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "vefkit-sarif-archive-"));
  const repo = path.join(root, "archive");
  mkdirSync(repo);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  write(path.join(root, "notes", "a.md"), `token ${FAKE_TOKEN}\n`);
  write(path.join(repo, "vefkit.config.json"), JSON.stringify({ archive: { sources: [{ from: "../notes", to: "notes" }] } }));
  const blocked = await sarif(archiveCommand, repo, ["--dry-run"]);
  assert.equal(blocked.code, 1);
  assert.deepEqual(blocked.doc.runs[0]!.results.map((r) => r.locations[0]!.physicalLocation), [
    { artifactLocation: { uri: "notes/a.md", uriBaseId: "%SRCROOT%" }, region: { startLine: 1 } },
  ]);

  writeFileSync(path.join(root, "notes", "a.md"), "clean\n");
  write(path.join(root, "notes", `${FAKE_TOKEN}.md`), "x\n");
  const named = await sarif(archiveCommand, repo, ["--dry-run"]);
  assert.equal(named.code, 1);
  const location = named.doc.runs[0]!.results[0]!.locations[0]!.physicalLocation;
  assert.deepEqual(location, { artifactLocation: { uri: "notes/********.md", uriBaseId: "%SRCROOT%" } });
  assert.match(named.doc.runs[0]!.results[0]!.message.text, /in the file or folder name/);
});

test("lint --format sarif: rules carry their default level, results their line and column", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vefkit-sarif-lint-"));
  write(path.join(dir, "CLAUDE.md"), `# A\n\nSee @docs/missing.md.\n\n## T\n\n## T\n\ntoken ${FAKE_TOKEN}\n`);
  // memory/duplicate-heading is advisory, so it runs only when the config gives it a severity
  write(path.join(dir, "vefkit.config.json"), JSON.stringify({ lint: { rules: { "memory/duplicate-heading": "warning" } } }));
  const { code, doc } = await sarif(lintCommand, dir, []);
  assert.equal(code, 1);
  const run = doc.runs[0]!;
  assert.deepEqual(run.tool.driver.rules.map((rule) => rule.id), LINT_RULES.map((rule) => rule.id));
  assert.deepEqual(
    run.results.map((r) => [r.ruleId, r.level, r.locations[0]!.physicalLocation.region]),
    [
      ["memory/broken-reference", "error", { startLine: 3, startColumn: 5 }],
      ["memory/duplicate-heading", "warning", { startLine: 7, startColumn: 1 }],
      ["memory/no-secrets", "error", { startLine: 9, startColumn: 1 }],
    ],
  );
  assert.equal(run.results[0]!.locations[0]!.physicalLocation.artifactLocation.uri, "CLAUDE.md");
  const empty = await sarif(lintCommand, mkdtempSync(path.join(tmpdir(), "vefkit-sarif-empty-")), []);
  assert.deepEqual([empty.code, empty.doc.runs[0]!.results], [0, []]);
});

test("artifactUri encodes segments and turns an absolute path into a file URI", () => {
  assert.deepEqual(artifactUri("a b/c#d.md"), { uri: "a%20b/c%23d.md", uriBaseId: "%SRCROOT%" });
  assert.deepEqual(artifactUri("a\\b.md"), { uri: "a/b.md", uriBaseId: "%SRCROOT%" });
  const absolute = artifactUri(path.resolve("/tmp/x y.md"));
  assert.match(absolute.uri, /^file:\/\/\/.*x%20y\.md$/);
  assert.equal(absolute.uriBaseId, undefined);
});

test("scan --format sarif lists the claude-permission-allow rule when it reports a finding", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vefkit-sarif-entry-"));
  const token = "Zq8Kp3Wx9Lm2Vb7Nc4Td5Yh6";
  write(
    path.join(dir, ".claude/settings.local.json"),
    JSON.stringify({ permissions: { allow: [`Bash(curl -H "Authorization: Basic ${token}" https://example.invalid)`] } }),
  );
  const { code, doc, raw } = await sarif(scanCommand, dir, []);
  assert.equal(code, 1);
  assert.deepEqual(validateSchema(doc, schema), []);
  const rules = doc.runs[0]!.tool.driver.rules;
  assert.deepEqual(rules.map((r) => r.id), [...SECRET_RULES.map((r) => r.id), "claude-permission-allow"]);
  const result = doc.runs[0]!.results[0]!;
  assert.equal(result.ruleId, "claude-permission-allow");
  assert.equal(rules[result.ruleIndex]!.id, "claude-permission-allow");
  assert.ok(!raw.includes(token));
});

test("scan --format sarif distinguishes two permissions.allow entries by key path", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vefkit-sarif-two-entries-"));
  const first = "Zq8Kp3Wx9Lm2Vb7Nc4Td5Yh6";
  const second = "M4nP7qR2sT9vW3xZ6bC1dF8g";
  write(
    path.join(dir, ".claude/settings.local.json"),
    JSON.stringify({
      permissions: {
        allow: [
          `Bash(curl -H "Authorization: Basic ${first}" https://example.invalid)`,
          `Bash(curl -H "Authorization: Basic ${second}" https://example.invalid)`,
        ],
      },
    }),
  );
  const { code, doc, raw } = await sarif(scanCommand, dir, []);
  assert.equal(code, 1);
  assert.deepEqual(validateSchema(doc, schema), []);
  const results = doc.runs[0]!.results;
  assert.equal(results.length, 2);
  assert.deepEqual(results.map((r) => r.message.text), [
    `Approved command embeds an inline Authorization Basic credential (permissions.allow[0]): Authorization Basic ******** (${first.length} chars). Remove the entry from the approved commands and rotate the credential.`,
    `Approved command embeds an inline Authorization Basic credential (permissions.allow[1]): Authorization Basic ******** (${second.length} chars). Remove the entry from the approved commands and rotate the credential.`,
  ]);
  assert.deepEqual(
    results.map((r) => r.partialFingerprints["vefkitSecret/v1"]),
    [
      fingerprint("claude-permission-allow", ".claude/settings.local.json", 0, "permissions.allow[0]"),
      fingerprint("claude-permission-allow", ".claude/settings.local.json", 0, "permissions.allow[1]"),
    ],
  );
  assert.notEqual(results[0]!.partialFingerprints["vefkitSecret/v1"], results[1]!.partialFingerprints["vefkitSecret/v1"]);
  assert.ok(!raw.includes(first) && !raw.includes(second));
});

test("docs/output-formats.md shows a workflow that uploads the SARIF file", () => {
  const readme = readFileSync("docs/output-formats.md", "utf8");
  assert.match(readme, /--format sarif > vefkit\.sarif/);
  assert.match(readme, /github\/codeql-action\/upload-sarif@[0-9a-f]{40}/);
  assert.match(readme, /security-events: write/);
});

test("scan --format sarif: secret rules carry what code scanning sorts by, and the help says what to do", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vefkit-sarif-"));
  write(path.join(dir, "a.md"), "nothing\n");
  const { doc } = await sarif(scanCommand, dir, []);
  const rule = (id: string) => doc.runs[0]!.tool.driver.rules.find((r) => r.id === id)!;
  assert.deepEqual(rule("github-token").properties, { tags: ["security", "external/cwe/cwe-798"], precision: "high", "security-severity": "8.0" });
  assert.equal(rule("generic-secret").properties.precision, "medium");
  assert.match(rule("github-token").help.markdown, /^1\. Revoke or rotate .*<https:\/\/github\.com\/settings\/tokens>\n2\. /);
  assert.equal(doc.runs[0]!.invocations, undefined);
});

test("scan --format sarif: a file that could not be checked is a warning of the run", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vefkit-sarif-"));
  write(path.join(dir, "my log.md"), "x\n".repeat(600));
  const { code, doc } = await sarif(scanCommand, dir, ["--max-size", "1KB"]);
  assert.equal(code, 0);
  assert.deepEqual(doc.runs[0]!.results, []);
  const [run] = doc.runs[0]!.invocations!;
  assert.equal(run!.executionSuccessful, true);
  assert.match(JSON.stringify(run!.toolExecutionNotifications), /^\[\{"level":"warning","message":\{"text":"Not checked for secrets: larger than [^"]+"\},"locations":\[\{"physicalLocation":\{"artifactLocation":\{"uri":"my%20log\.md","uriBaseId":"%SRCROOT%"\}\}\}\]\}\]$/);
});
