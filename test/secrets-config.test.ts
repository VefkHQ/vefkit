import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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
    [{ disabledRules: ["jwtt"] }, /"jwtt" is not a built-in rule \(did you mean "jwt"\?\)\n {2}rules: .*github-token/],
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
    { rule: "acme-key", description: "ACME internal key", line: 1, preview: "ACME******** (37 chars)" },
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
  assert.match(blocked.out, /line 1: ACME internal key \[acme-key\] {2}acme\*{8} \(37 chars\)/);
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

test("the schema and the README describe the secrets section", () => {
  const schema = JSON.parse(readFileSync("schema/vefkit.config.schema.json", "utf8")) as {
    properties: { secrets: { properties: Record<string, { items?: { properties?: object } }> } };
  };
  assert.deepEqual(Object.keys(schema.properties.secrets.properties), ["disabledRules", "rules"]);
  assert.deepEqual(Object.keys(schema.properties.secrets.properties.rules!.items!.properties!), ["id", "description", "pattern", "flags"]);
  const readme = readFileSync("README.md", "utf8");
  const example = /"secrets": \{[\s\S]*?\n  \}/.exec(readme)![0];
  const parsed = parseSecretsConfig((JSON.parse(`{${example}}`) as { secrets: unknown }).secrets);
  assert.deepEqual(parsed.disabledRules, ["jwt"]);
  assert.deepEqual(scanText(ACME_KEY, buildSecretRules(parsed)).map((f) => f.rule), ["acme-key"]);
});
