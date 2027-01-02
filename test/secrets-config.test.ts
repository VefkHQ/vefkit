import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { buildSecretRules, disabledRulesNotice, scanText, SECRET_RULES } from "../src/archive/secrets.js";
import { main } from "../src/cli.js";
import { archiveCommand } from "../src/commands/archive.js";
import { indexCommand } from "../src/commands/catalog.js";
import { scanCommand } from "../src/commands/scan.js";
import type { Command } from "../src/commands/types.js";
import { ConfigError, parseConfig, parseSecretsConfig } from "../src/config.js";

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
const ACME_KEY = "acme" + "_" + "k3".repeat(16);
const ACME_RULE = { id: "acme-key", description: "ACME internal key", pattern: "\\bacme_[a-z0-9]{32}\\b" };

function write(file: string, content: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function archive(secrets: unknown, files: Record<string, string>): { repo: string; notes: string } {
  const root = mkdtempSync(path.join(tmpdir(), "vefkit-secrets-config-"));
  const repo = path.join(root, "archive");
  const notes = path.join(root, "notes");
  mkdirSync(repo);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  for (const [rel, content] of Object.entries(files)) write(path.join(notes, rel), content);
  write(path.join(repo, "vefkit.config.json"), JSON.stringify({ archive: { sources: [{ from: "../notes", to: "notes" }] }, secrets }));
  return { repo, notes };
}

async function run(command: Command, cwd: string, argv: string[] = []): Promise<{ code: number; out: string }> {
  const lines: string[] = [];
  const code = await command.run({ argv, cwd, log: (line) => lines.push(line) });
  return { code, out: lines.join("\n") };
}

test("parseSecretsConfig reads disabled and custom rules", () => {
  assert.deepEqual(parseSecretsConfig({}), { disabledRules: [], rules: [] });
  assert.deepEqual(parseSecretsConfig({ disabledRules: ["jwt", "jwt"], rules: [{ ...ACME_RULE, flags: "i" }] }), {
    disabledRules: ["jwt"],
    rules: [{ ...ACME_RULE, flags: "i" }],
  });
  assert.deepEqual(parseConfig({ secrets: { disabledRules: ["jwt"] } }, "/x/vefkit.config.json").secrets, {
    disabledRules: ["jwt"],
    rules: [],
  });
});

test("every invalid secrets config is a ConfigError that names the field", () => {
  const rule = (over: object) => ({ rules: [{ ...ACME_RULE, ...over }] });
  for (const [raw, message] of [
    [[], /"secrets" must be an object/],
    [{ disabled: [] }, /secrets\.disabled is not a known option/],
    [{ disabledRules: "jwt" }, /secrets\.disabledRules must be an array/],
    [{ disabledRules: ["jwtt"] }, /"jwtt" is not a built-in rule \(did you mean "jwt"\?\)\n {2}"vefkit rules" lists them/],
    [{ rules: {} }, /secrets\.rules must be an array/],
    [{ rules: ["x"] }, /secrets\.rules\[0\] must be an object/],
    [rule({ id: undefined }), /secrets\.rules\[0\]\.id is required/],
    [rule({ description: " " }), /secrets\.rules\[0\]\.description is required/],
    [rule({ pattern: 5 }), /secrets\.rules\[0\]\.pattern is required/],
    [rule({ id: "Acme_Key" }), /must be kebab-case/],
    [rule({ id: "github-token" }), /is the id of a built-in rule/],
    [{ rules: [ACME_RULE, ACME_RULE] }, /secrets\.rules\[1\]\.id "acme-key" is used twice/],
    [rule({ pattern: "acme_(" }), /secrets\.rules\[0\]\.pattern \(rule "acme-key"\) is not a valid regular expression/],
    [rule({ pattern: "(acme_)?" }), /\(rule "acme-key"\) matches the empty string/],
    [rule({ pattern: "x*" }), /matches the empty string/],
    [rule({ flags: "g" }), /flags \(rule "acme-key"\) can only be "i"/],
    [rule({ group: 1 }), /secrets\.rules\[0\]\.group is not a known option/],
  ] as const) {
    assert.throws(() => parseSecretsConfig(raw), (err: Error) => err instanceof ConfigError && message.test(err.message), JSON.stringify(raw));
  }
});

test("buildSecretRules drops disabled rules and appends custom ones", () => {
  assert.equal(buildSecretRules(), SECRET_RULES);
  assert.equal(buildSecretRules({ disabledRules: [], rules: [] }), SECRET_RULES);
  const rules = buildSecretRules({ disabledRules: ["github-token"], rules: [{ ...ACME_RULE, flags: "i" }] });
  assert.equal(rules.length, SECRET_RULES.length);
  assert.ok(!rules.some((rule) => rule.id === "github-token"));
  assert.deepEqual(scanText(`a ${FAKE_TOKEN} b`, rules), []);
  // the custom finding has the same shape as a built-in one, and the "i" flag applies
  assert.deepEqual(scanText(`key ${ACME_KEY.toUpperCase()}`, rules).map(({ digest, ...finding }) => finding), [
    { rule: "acme-key", description: "ACME internal key", line: 1, preview: "******** (37 chars)" },
  ]);
  assert.equal(disabledRulesNotice({ disabledRules: ["jwt", "github-token"], rules: [] }), "secret rules disabled: jwt, github-token");
  assert.equal(disabledRulesNotice({ disabledRules: [], rules: [] }), null);
});

test("archive: a custom rule blocks the commit, a disabled rule does not, and the run says what is disabled", async () => {
  const secrets = { disabledRules: ["github-token"], rules: [ACME_RULE] };
  const { repo, notes } = archive(secrets, { "a.md": `token ${FAKE_TOKEN}\n`, "b.md": `key ${ACME_KEY}\n` });
  const blocked = await run(archiveCommand, repo, ["--dry-run"]);
  assert.equal(blocked.code, 1);
  assert.match(blocked.out, /^! secret rules disabled: github-token$/m);
  assert.match(blocked.out, /Secret scan blocked the commit: 1 finding in 1 file\./);
  assert.match(blocked.out, /line 1: ACME internal key \[acme-key\] {2}\*{8} \(37 chars\)/);
  assert.ok(!blocked.out.includes(ACME_KEY) && !blocked.out.includes("GitHub token"));

  const json = await run(archiveCommand, repo, ["--dry-run", "--format", "json"]);
  const doc = JSON.parse(json.out) as { disabledRules: string[]; secrets: { rule: string }[] };
  assert.deepEqual([doc.disabledRules, doc.secrets.map((s) => s.rule)], [["github-token"], ["acme-key"]]);

  // without the custom key the run commits, although a.md holds a token the disabled rule would catch
  writeFileSync(path.join(notes, "b.md"), "clean\n");
  const committed = await run(archiveCommand, repo, []);
  assert.equal(committed.code, 0);
  assert.match(committed.out, /^! secret rules disabled: github-token$/m);
  assert.match(execFileSync("git", ["show", "--stat", "--format=%s"], { cwd: repo, encoding: "utf8" }), /notes\/a\.md/);
});

test("archive: a custom rule also checks file names and the index page", async () => {
  const { repo } = archive({ rules: [ACME_RULE] }, { [`${ACME_KEY}.md`]: "x\n" });
  const named = await run(archiveCommand, repo, ["--dry-run"]);
  assert.equal(named.code, 1);
  assert.match(named.out, /secret in the file or folder name/);
  assert.ok(!named.out.includes(ACME_KEY));

  const titled = archive({ rules: [ACME_RULE] }, { "a.md": "# fine\n" });
  assert.equal((await run(archiveCommand, titled.repo, [])).code, 0);
  write(path.join(titled.repo, "notes", "b.md"), `# ${ACME_KEY}\n`);
  execFileSync("git", ["add", "."], { cwd: titled.repo });
  execFileSync("git", ["commit", "-q", "-m", "by hand"], { cwd: titled.repo });
  const index = await run(indexCommand, titled.repo, ["--dry-run"]);
  assert.equal(index.code, 1);
  assert.match(index.out, /Secret scan blocked INDEX\.md/);
});

test("scan reads the secrets section only when --config names the file", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vefkit-secrets-scan-"));
  write(path.join(dir, "notes/a.md"), `token ${FAKE_TOKEN}\nkey ${ACME_KEY}\n`);
  write(path.join(dir, "vefkit.config.json"), JSON.stringify({ secrets: { disabledRules: ["github-token"], rules: [ACME_RULE] } }));

  const plain = await run(scanCommand, dir, ["notes"]);
  assert.equal(plain.code, 1);
  assert.match(plain.out, /\[github-token\]/);
  assert.ok(!plain.out.includes("acme-key") && !plain.out.includes("disabled"));

  const configured = await run(scanCommand, dir, ["notes", "--config", "vefkit.config.json"]);
  assert.equal(configured.code, 1);
  assert.match(configured.out, /^! secret rules disabled: github-token$/m);
  assert.match(configured.out, /line 2: ACME internal key \[acme-key\]/);
  assert.ok(!configured.out.includes("[github-token]") && !configured.out.includes(ACME_KEY));

  const json = JSON.parse((await run(scanCommand, dir, ["notes", "-c", "vefkit.config.json", "--format", "json"])).out) as {
    disabledRules: string[];
    secrets: { rule: string }[];
  };
  assert.deepEqual([json.disabledRules, json.secrets.map((s) => s.rule)], [["github-token"], ["acme-key"]]);
});

test("an invalid secrets config stops archive and scan with exit code 2", async () => {
  const { repo } = archive({ rules: [{ ...ACME_RULE, pattern: "acme_(" }] }, { "a.md": "x\n" });
  const errors: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => errors.push(args.map(String).join(" "));
  const cwd = process.cwd();
  try {
    process.chdir(repo);
    assert.equal(await main(["archive", "--dry-run"]), 2);
    assert.equal(await main(["scan", ".", "--config", "vefkit.config.json"]), 2);
  } finally {
    process.chdir(cwd);
    console.error = original;
  }
  assert.equal(errors.filter((line) => /secrets\.rules\[0\]\.pattern \(rule "acme-key"\)/.test(line)).length, 2);
});

test("the schema and docs/secret-scan.md describe the secrets section", () => {
  const schema = JSON.parse(readFileSync("schema/vefkit.config.schema.json", "utf8")) as {
    properties: { secrets: { properties: Record<string, { items?: { properties?: object } }> } };
  };
  assert.deepEqual(Object.keys(schema.properties.secrets.properties), ["disabledRules", "allowPatterns", "rules"]);
  assert.deepEqual(Object.keys(schema.properties.secrets.properties.rules!.items!.properties!), ["id", "description", "pattern", "flags"]);
  const readme = readFileSync("docs/secret-scan.md", "utf8");
  const example = /"secrets": \{[\s\S]*?\n  \}/.exec(readme)![0];
  const parsed = parseSecretsConfig((JSON.parse(`{${example}}`) as { secrets: unknown }).secrets);
  assert.deepEqual(parsed.disabledRules, ["jwt"]);
  assert.deepEqual(scanText(ACME_KEY, buildSecretRules(parsed)).map((f) => f.rule), ["acme-key"]);
});

// ---- allowPatterns and the built-in sample filter ----

const rep = (part: string, n: number) => part.repeat(n);
// assembled at runtime, like every token-shaped value in the tests
const SAMPLE_AWS = "AKIA" + "IOSFODNN7" + "EXAMPLE";
const REAL_AWS = "AKIA" + rep("Q7ZX2M4N", 2);
// a marker of a team's own tool, which the built-in rules do not know
const ENC_VALUE = "SEALED[" + "v2,data:" + rep("a1B2c3", 6) + "]";

test("allowPatterns: a match drops the finding, no match keeps it, an empty list changes nothing", () => {
  const text = `api_key = "${ENC_VALUE}"\napi_key = "${"Zq8Kp3" + "Wx9Lm2" + "Vb7Nc4" + "Td5Yh6"}"`;
  const rules = buildSecretRules({ disabledRules: [], allowPatterns: ["^SEALED\\["], rules: [] });
  assert.deepEqual(scanText(text, rules).map((f) => f.line), [2]);
  assert.deepEqual(scanText(text, buildSecretRules({ disabledRules: [], allowPatterns: [], rules: [] })).map((f) => f.line), [1, 2]);
  assert.deepEqual(scanText(text).map((f) => f.line), [1, 2]);
  // custom rules honour the list too
  const custom = buildSecretRules({ disabledRules: [], allowPatterns: ["k3k3$"], rules: [{ ...ACME_RULE, flags: "" }] });
  assert.deepEqual(scanText(`${ACME_KEY}\nacme_${rep("z9", 16)}`, custom).map((f) => f.line), [2]);
});

test("allowPatterns: invalid, too long, empty and non-string entries are config errors that name the entry", () => {
  const bad: [unknown, RegExp][] = [
    [["ok", "a("], /secrets\.allowPatterns\[1\] is not a valid regular expression/],
    [["x".repeat(201)], /secrets\.allowPatterns\[0\] is longer than 200/],
    [[".*"], /secrets\.allowPatterns\[0\] matches the empty string/],
    [[""], /secrets\.allowPatterns\[0\] must be a non-empty string/],
    [[5], /secrets\.allowPatterns\[0\] must be a non-empty string/],
    ["^ENC", /secrets\.allowPatterns must be an array/],
  ];
  for (const [allowPatterns, message] of bad) assert.throws(() => parseSecretsConfig({ allowPatterns }), (err) => err instanceof ConfigError && message.test(err.message));
  assert.deepEqual(parseSecretsConfig({ allowPatterns: [] }).allowPatterns, []);
});

test("sample filter: a documented sample is let through, a lookalike is still a finding", () => {
  const cases: [string, string, boolean][] = [
    // [name, token, suppressed]
    ["EXAMPLE", SAMPLE_AWS, true],
    ["one character changed at the end", SAMPLE_AWS.slice(0, -1) + "F", false],
    ["lower case example", "AKIA" + "iosfodnn7example".toUpperCase().replace("EXAMPLE", "EXAMPLF"), false],
    ["eight X", "AKIA" + rep("X", 16), true],
    ["seven X", "AKIA" + rep("X", 7) + "Q7ZX2M4N9", false],
    ["PLACEHOLDER in a GitHub token", "ghp" + "_" + "PLACEHOLDER" + rep("aB3dE6gH9", 3), true],
    ["the same token without it", "ghp" + "_" + rep("aB3dE6gH9", 4), false],
    ["YOUR_ in an OpenAI key", "sk-" + "proj-" + "YOUR_" + rep("aB3dE6gH9", 5), true],
  ];
  for (const [name, token, suppressed] of cases) {
    assert.equal(scanText(`key ${token}`).length, suppressed ? 0 : 1, name);
  }
  assert.equal(scanText(`key ${REAL_AWS}`).length, 1);
  // the private key header has no value to be a sample
  assert.equal(scanText("-----BEGIN " + "PRIVATE KEY-----").length, 1);
});

test("sample filter and allowPatterns are counted; scan and archive print and report the count", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vefkit-allow-scan-"));
  write(path.join(dir, "notes/a.md"), `aws ${SAMPLE_AWS}\nenc api_key = "${ENC_VALUE}"\nreal ${REAL_AWS}\n`);
  write(path.join(dir, "vefkit.config.json"), JSON.stringify({ secrets: { allowPatterns: ["^SEALED\\["] } }));

  const plain = await run(scanCommand, dir, ["notes"]);
  assert.equal(plain.code, 1);
  assert.match(plain.out, /line 2: /);
  assert.match(plain.out, /^ {2}1 finding let through by the built-in sample filter\.$/m);

  const configured = await run(scanCommand, dir, ["notes", "--config", "vefkit.config.json"]);
  assert.equal(configured.code, 1);
  assert.match(configured.out, /1 finding in 1 file/);
  assert.match(configured.out, /line 3: AWS access key/);
  assert.match(configured.out, /2 findings let through by the built-in sample filter or secrets\.allowPatterns/);
  const json = JSON.parse((await run(scanCommand, dir, ["notes", "-c", "vefkit.config.json", "--format", "json"])).out) as { suppressed: number };
  assert.equal(json.suppressed, 2);

  // a clean fixture: sample and ENC value only
  write(path.join(dir, "clean/a.md"), `aws ${SAMPLE_AWS}\nenc api_key = "${ENC_VALUE}"\n`);
  const clean = await run(scanCommand, dir, ["clean", "--config", "vefkit.config.json"]);
  assert.equal(clean.code, 0);
  assert.match(clean.out, /clean/);

  const { repo } = archive({ allowPatterns: ["^SEALED\\["] }, { "a.md": `aws ${SAMPLE_AWS}\nenc api_key = "${ENC_VALUE}"\n` });
  const archived = await run(archiveCommand, repo);
  assert.equal(archived.code, 0);
  assert.match(archived.out, /2 findings let through by the built-in sample filter or secrets\.allowPatterns/);
});

test("claude-permission-allow can be disabled and honour allowPatterns", async () => {
  const token = "Zq8Kp3Wx9Lm2Vb7Nc4Td5Yh6";
  const settings = JSON.stringify({
    permissions: { allow: [`Bash(curl -H "Authorization: Basic ${token}" https://example.invalid)`] },
  });
  assert.deepEqual(parseSecretsConfig({ disabledRules: ["claude-permission-allow"] }).disabledRules, ["claude-permission-allow"]);

  const dir = mkdtempSync(path.join(tmpdir(), "vefkit-secrets-claude-"));
  write(path.join(dir, ".claude/settings.local.json"), settings);
  write(path.join(dir, "vefkit.config.json"), JSON.stringify({ secrets: { disabledRules: ["claude-permission-allow"] } }));
  assert.equal((await run(scanCommand, dir, [".", "--config", "vefkit.config.json"])).code, 0);

  write(path.join(dir, "vefkit.config.json"), JSON.stringify({ secrets: { allowPatterns: ["^Zq8Kp3"] } }));
  const allowed = await run(scanCommand, dir, [".", "--config", "vefkit.config.json"]);
  assert.equal(allowed.code, 0);
  assert.match(allowed.out, /1 finding let through by the built-in sample filter or secrets\.allowPatterns/);

  write(path.join(dir, "vefkit.config.json"), JSON.stringify({ secrets: { allowPatterns: ["^NO_MATCH"] } }));
  assert.equal((await run(scanCommand, dir, [".", "--config", "vefkit.config.json"])).code, 1);

  const { repo, notes } = archive({ disabledRules: ["claude-permission-allow"] }, { ".claude/settings.local.json": settings });
  assert.equal((await run(archiveCommand, repo, ["--dry-run"])).code, 0);
  assert.ok(existsSync(path.join(notes, ".claude/settings.local.json")));
});

test("sample filter also applies to a custom rule without a capture group", () => {
  const rules = buildSecretRules({ disabledRules: [], rules: [{ ...ACME_RULE, flags: "" }] });
  assert.equal(scanText("acme" + "_" + "EXAMPLE" + rep("k3", 12) + "ab", rules).length, 0);
  assert.equal(scanText(ACME_KEY, rules).length, 1);
});
