import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";
import { main } from "../src/cli.js";
import { scanCommand } from "../src/commands/scan.js";
import { GitError, pullRebase, push, stagedBytes } from "../src/archive/git.js";
import { runArchive } from "../src/archive/run.js";
import { redactText, SECRET_RULES, scanText, setRedactionRules, type SecretRule, type SecretsConfig } from "../src/archive/secrets.js";
import { ConfigError, findConfigFile, parseConfig, type ArchiveConfig } from "../src/config.js";
import { archiveReport } from "../src/output.js";
import { archiveSarif } from "../src/sarif.js";
import { assertNoSecretInOutput } from "./helpers/no-secret-output.js";

afterEach(() => setRedactionRules());

// All fixtures are assembled from pieces at runtime so no token-shaped string
// sits in this repository (see CONTRIBUTING.md).
const rep = (chars: string, n: number) => chars.repeat(Math.ceil(n / chars.length)).slice(0, n);
const MIXED = "aB3dE5gH7jK9mN1pQ";

interface RuleSample {
  /** one line of text that holds the secret exactly once */
  line: string;
  /** the value the scanner captures (the match, or the captured group) */
  secret: string;
}

function buildSamples(): Record<string, RuleSample> {
  const whole = (line: string): RuleSample => ({ line, secret: line });
  const urlPassword = rep(MIXED, 16);
  const genericValue = rep(MIXED, 24);
  const azureKey = rep(MIXED + "+/", 86) + "==";
  const discordToken = rep(MIXED + "_-", 68);
  const awsSecret = rep("wJalrXUtnFEMI/K7MDENG+bPxRfiCY", 40);
  const curlPassword = rep(MIXED, 18);
  const bearerToken = rep(MIXED + "._~", 40);
  const basicValue = Buffer.from("admin:" + rep(MIXED, 18)).toString("base64");
  const slackWebhook =
    "https://" + "hooks.slack.com" + "/services/" + "T" + rep(MIXED, 12) + "/B" + rep(MIXED, 12) + "/" + rep(MIXED, 24);
  return {
    "private-key": whole(`-----BEGIN ${"RSA"} PRIVATE KEY-----`),
    "aws-access-key": whole("AKIA" + rep("Q7ZX2M4N", 16)),
    "aws-secret-key": { line: `aws_secret_access_key = "${awsSecret}"`, secret: awsSecret },
    "github-token": whole("ghp" + "_" + rep(MIXED, 36)),
    "gitlab-token": whole("glpat-" + rep(MIXED + "_-", 32)),
    "huggingface-token": whole("hf_" + rep(MIXED, 34)),
    "anthropic-key": whole("sk-" + "ant-" + "api03-" + rep(MIXED, 40)),
    "openai-key": whole("sk-" + "proj-" + rep(MIXED, 40)),
    "google-api-key": whole("AIza" + rep(MIXED, 35)),
    "slack-token": whole("xox" + "b-" + "1234567890-" + rep(MIXED, 20)),
    "slack-webhook": { line: slackWebhook, secret: slackWebhook },
    "discord-webhook": {
      line: "https://" + "discord.com" + "/api/webhooks/" + "123456789012345678/" + discordToken,
      secret: discordToken,
    },
    "stripe-key": whole("sk_" + "live_" + rep(MIXED, 24)),
    "webhook-secret": whole("whs" + "ec_" + rep(MIXED, 32)),
    "cloudflare-token": whole("cfut_" + rep(MIXED, 40)),
    "npm-token": whole("npm" + "_" + rep(MIXED, 36)),
    "notion-token": whole("ntn" + "_" + rep("0123456789", 11) + rep(MIXED, 35)),
    "vault-token": whole("hv" + "s." + rep(MIXED, 24)),
    "tailscale-key": whole("tskey-" + "auth-" + rep("k123456CNTRL", 12) + "-" + rep(MIXED, 20)),
    "supabase-secret-key": whole("sb_" + "secret_" + rep(MIXED + "_-", 24)),
    "shopify-token": whole("shp" + "at_" + rep(MIXED, 24)),
    "crates-io-token": whole("ci" + "o" + rep(MIXED, 32)),
    "pypi-token": whole("pypi" + "-" + rep(MIXED, 85)),
    "azure-storage-key": { line: "AccountName=myaccount;" + "Account" + "Key=" + azureKey, secret: azureKey },
    "age-secret-key": whole("AGE-" + "SECRET-KEY-1" + rep("QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L", 58)),
    "twilio-key": whole("S" + "K" + rep("a1b2c3d4e5f6", 32)),
    "telegram-bot-token": whole("123456789" + ":" + rep(MIXED + "_-", 35)),
    jwt: whole("eyJ" + rep(MIXED, 20) + "." + "eyJ" + rep(MIXED, 30) + "." + rep(MIXED, 30)),
    "openrouter-key": whole("sk-" + "or-v1-" + rep("0a1b2c3d4e5f6789", 64)),
    "replicate-token": whole("r8" + "_" + rep(MIXED, 37)),
    "sendgrid-key": whole("SG" + "." + rep(MIXED + "_-", 22) + "." + rep(MIXED + "_-", 43)),
    "groq-key": whole("gsk" + "_" + rep(MIXED, 52)),
    "grafana-token": whole("glsa" + "_" + rep(MIXED, 32) + "_" + "0a1b2c3d"),
    "rubygems-key": whole("rubygems" + "_" + rep("0a1b2c3d4e5f6789", 48)),
    "doppler-token": whole("dp" + ".pt." + rep(MIXED, 40)),
    "digitalocean-token": whole("dop_v1_" + rep("0a1b2c3d4e5f6789", 64)),
    "sentry-token": whole("sntry" + "u_" + rep("0a1b2c3d4e5f6789", 64)),
    "curl-user-password": {
      line: "curl -u " + "admin:" + curlPassword + " https://api.internal/v1/jobs",
      secret: curlPassword,
    },
    "bearer-token": {
      line: "Authorization: " + "Bearer " + bearerToken,
      secret: bearerToken,
    },
    "basic-auth-header": { line: "Authorization: " + "Basic " + basicValue, secret: basicValue },
    "url-query-secret": { line: "https://api.internal/v1/jobs?api_key=" + bearerToken, secret: bearerToken },
    "api-key-header": { line: "X-API-Key: " + bearerToken, secret: bearerToken },
    "command-password": { line: "sshpass -p " + curlPassword + " ssh deploy@host", secret: curlPassword },
    "url-credentials": {
      line: "DATABASE_URL=" + "postgres://" + "admin:" + urlPassword + "@" + "db.internal:5432/app",
      secret: urlPassword,
    },
    "generic-secret": { line: `const apiKey = "${genericValue}";`, secret: genericValue },
    "named-secret": { line: `<add key="DbPassword" value="${genericValue}" />`, secret: genericValue },
    "code-secret": { line: `$db = new PDO($dsn, $user, '${genericValue}');`, secret: genericValue },
    "connection-password": { line: `Server=db;User Id=sa;Password=${genericValue};`, secret: genericValue },
    "config-secret": { line: `password: ${genericValue}`, secret: genericValue },
    "env-secret": { line: `APP_TOKEN=${genericValue}`, secret: genericValue },
  };
}

const samples = buildSamples();
const allowedPrefix = (rule: SecretRule, secret: string): string =>
  rule.previewPrefix && secret.startsWith(rule.previewPrefix) ? rule.previewPrefix : "";

function setup(sample: RuleSample): { repo: string; notes: string; configFile: string } {
  const root = mkdtempSync(path.join(tmpdir(), "vefkit-redaction-"));
  const repo = path.join(root, "archive");
  const notes = path.join(root, "notes");
  mkdirSync(repo);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  mkdirSync(notes);
  writeFileSync(path.join(notes, "note.md"), `first line\n${sample.line}\nlast line\n`);
  const configFile = path.join(repo, "vefkit.config.json");
  writeFileSync(configFile, JSON.stringify({ archive: { sources: [{ from: notes, to: "notes" }] } }));
  return { repo, notes, configFile };
}

test("every built-in rule has a redaction sample", () => {
  assert.deepEqual(Object.keys(samples).sort(), SECRET_RULES.map((r) => r.id).sort());
  for (const rule of SECRET_RULES) {
    const sample = samples[rule.id]!;
    const findings = scanText(sample.line);
    assert.equal(findings.length, 1, `${rule.id}: ${JSON.stringify(findings)}`);
    assert.equal(findings[0]!.rule, rule.id);
    const prefix = allowedPrefix(rule, sample.secret);
    assert.equal(findings[0]!.preview, `${prefix}${"*".repeat(8)} (${sample.secret.length} chars)`, rule.id);
    assertNoSecretInOutput([findings[0]!.preview], sample.secret, prefix);
  }
  for (const id of [
    "generic-secret",
    "config-secret",
    "named-secret",
    "connection-password",
    "code-secret",
    "env-secret",
    "url-credentials",
    "private-key",
    "discord-webhook",
    "telegram-bot-token",
    "aws-secret-key",
    "curl-user-password",
    "bearer-token",
    "basic-auth-header",
    "api-key-header",
    "url-query-secret",
    "command-password",
  ]) {
    const rule = SECRET_RULES.find((r) => r.id === id);
    assert.ok(rule, id);
    assert.equal(rule.previewPrefix, undefined, `${id} must not reveal a prefix`);
  }
});

test("every rule in every runArchive mode shows at most its public prefix", () => {
  const modes = [{ verbose: true }, { dryRun: true }, {}] as const;
  for (const rule of SECRET_RULES) {
    const sample = samples[rule.id]!;
    const prefix = allowedPrefix(rule, sample.secret);
    const { configFile } = setup(sample);
    const config = parseConfig(JSON.parse(readFileSync(configFile, "utf8")), configFile).archive as ArchiveConfig;
    for (const options of modes) {
      const lines: string[] = [];
      const result = runArchive(config, options, (line) => lines.push(line));
      assert.equal(result.status, "blocked", `${rule.id} ${JSON.stringify(options)}: ${result.status}`);
      assert.ok(lines.some((line) => line.includes(`[${rule.id}]`)), `${rule.id} ${JSON.stringify(options)}: no finding printed`);
      assertNoSecretInOutput(lines, sample.secret, prefix);
      // JSON and SARIF reuse the same assertion helper.
      assertNoSecretInOutput([JSON.stringify(archiveReport(result))], sample.secret, prefix);
      assertNoSecretInOutput([archiveSarif(result, SECRET_RULES)], sample.secret, prefix);
    }
  }
});

test("a secret inside a Windows path is masked: path.join turns the slashes of a URL", () => {
  for (const rule of SECRET_RULES) {
    const { line, secret } = samples[rule.id]!;
    const file = path.win32.join("C:\\Users\\tester\\notes", line, "a.md");
    const out = redactText(`could not read ${file}`);
    assert.ok(out.startsWith("could not read C:\\Users\\tester\\notes\\"), `${rule.id}: ${out}`);
    assertNoSecretInOutput([out], secret);
    assertNoSecretInOutput([out], path.win32.normalize(secret));
  }
  const plain = "could not read C:\\Users\\tester\\notes\\2026\\a.md";
  assert.equal(redactText(plain), plain);
});

test("config and git error messages never print a secret in a path or message", () => {
  for (const rule of SECRET_RULES) {
    const sample = samples[rule.id]!;
    const { repo, notes } = setup(sample);
    // The secret appears in its natural form (as in a file or a URL), so the
    // rules can recognize it inside a path or an error message.
    const configErrorCases: (() => unknown)[] = [
      () => findConfigFile(notes, path.join(notes, sample.line, "vefkit.config.json")),
      () =>
        parseConfig(
          { archive: { sources: [{ from: notes, to: `../${sample.line}` }] } },
          path.join(repo, "vefkit.config.json"),
        ),
      () => {
        throw new ConfigError(`could not read ${path.join(repo, sample.line)}`);
      },
    ];
    for (const run of configErrorCases) {
      assert.throws(run, (err: unknown) => {
        assert.ok(err instanceof ConfigError, String(err));
        assertNoSecretInOutput([err.message], sample.secret);
        return true;
      }, rule.id);
    }

    // A local remote whose path holds the secret: git's own stderr echoes it.
    // As a file URL: git for Windows takes "C:\\…\\https:\\…" for an ssh host and echoes nothing.
    const remote = path.join(repo, sample.line).replaceAll("\\", "/");
    execFileSync("git", ["remote", "add", "origin", `file://${remote.startsWith("/") ? "" : "/"}${remote}`], { cwd: repo });
    const gitErrorCases: (() => unknown)[] = [
      () => pullRebase(repo),
      () => stagedBytes(repo, sample.line),
      () => {
        throw new GitError(`git commit failed: fatal: pathspec '${sample.line}' did not match any files`);
      },
    ];
    for (const run of gitErrorCases) {
      assert.throws(run, (err: unknown) => {
        assert.ok(err instanceof GitError, String(err));
        assertNoSecretInOutput([err.message], sample.secret);
        return true;
      }, rule.id);
    }
  }
});

// A custom rule's secret is built from pieces at runtime, like the built-in samples.
const CUSTOM_SECRET = "Q7Z9-" + rep("K3M8P2V6", 24);
const CUSTOM_RULE = { id: "acme-key", description: "ACME internal key", pattern: "Q7Z9-[A-Z0-9]{24}", flags: "" };

function customSetup(): { root: string; repo: string; notes: string; configFile: string } {
  const root = mkdtempSync(path.join(tmpdir(), "vefkit-custom-redaction-"));
  const repo = path.join(root, "archive");
  const notes = path.join(root, "notes");
  mkdirSync(repo);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  mkdirSync(notes);
  const configFile = path.join(repo, "vefkit.config.json");
  writeFileSync(
    configFile,
    JSON.stringify({
      archive: { sources: [{ from: notes, to: "notes" }] },
      secrets: { rules: [CUSTOM_RULE] },
    }),
  );
  return { root, repo, notes, configFile };
}

test("custom rules are masked in config and git errors", () => {
  const { repo, notes, configFile } = customSetup();
  assert.equal(parseConfig(JSON.parse(readFileSync(configFile, "utf8")), configFile).secrets?.rules.length, 1);

  assert.throws(() => findConfigFile(notes, path.join(notes, CUSTOM_SECRET, "vefkit.config.json")), (err: unknown) => {
    assert.ok(err instanceof ConfigError, String(err));
    assertNoSecretInOutput([err.message], CUSTOM_SECRET);
    return true;
  });
  // parseConfig reads secrets first so an error in the archive section is masked with them.
  assert.throws(
    () => parseConfig({ archive: { sources: [{ from: notes, to: `../${CUSTOM_SECRET}` }] }, secrets: { rules: [CUSTOM_RULE] } }, configFile),
    (err: unknown) => {
      assert.ok(err instanceof ConfigError, String(err));
      assertNoSecretInOutput([err.message], CUSTOM_SECRET);
      return true;
    },
  );
  assert.throws(() => {
    throw new ConfigError(`could not read ${path.join(repo, CUSTOM_SECRET)}`);
  }, (err: unknown) => {
    assert.ok(err instanceof ConfigError, String(err));
    assertNoSecretInOutput([err.message], CUSTOM_SECRET);
    return true;
  });

  execFileSync("git", ["remote", "add", "origin", path.join(repo, CUSTOM_SECRET)], { cwd: repo });
  assert.throws(() => pullRebase(repo), (err: unknown) => {
    assert.ok(err instanceof GitError, String(err));
    assertNoSecretInOutput([err.message], CUSTOM_SECRET);
    return true;
  });
  assert.throws(() => stagedBytes(repo, CUSTOM_SECRET), (err: unknown) => {
    assert.ok(err instanceof GitError, String(err));
    assertNoSecretInOutput([err.message], CUSTOM_SECRET);
    return true;
  });
  assert.throws(() => {
    throw new GitError(`git commit failed: fatal: pathspec '${CUSTOM_SECRET}' did not match any files`);
  }, (err: unknown) => {
    assert.ok(err instanceof GitError, String(err));
    assertNoSecretInOutput([err.message], CUSTOM_SECRET);
    return true;
  });
});

test("a finding path with a secret in its name is masked in text, JSON and SARIF scan output", async () => {
  const { notes, configFile } = customSetup();
  const githubSecret = samples["github-token"]!.secret;
  // scan checks file content; the name carrying a token appears in the finding path.
  writeFileSync(path.join(notes, `${githubSecret}.md`), `token ${githubSecret}\n`);
  mkdirSync(path.join(notes, `${CUSTOM_SECRET}.dir`));
  writeFileSync(path.join(notes, `${CUSTOM_SECRET}.dir`, "a.md"), `key ${CUSTOM_SECRET}\n`);

  for (const format of ["text", "json", "sarif"] as const) {
    const lines: string[] = [];
    const code = await scanCommand.run({
      argv: [notes, "--no-baseline", "--config", configFile, "--format", format, "--verbose"],
      cwd: notes,
      log: (line) => lines.push(line),
    });
    assert.equal(code, 1, format);
    const output = lines.join("\n");
    assert.ok(output.includes("github-token") && output.includes("acme-key"), format);
    assertNoSecretInOutput(lines, githubSecret, "ghp_");
    assertNoSecretInOutput(lines, CUSTOM_SECRET);
    // The path itself (not just the preview) is masked, in every format.
    assert.ok(output.includes("********.md") && output.includes("********.dir"), format);
  }
});

test("the leak check ignores the random end of a temp folder and nothing else", () => {
  const secret = "aB3dE5gH7jK9mN1pQ";
  assertNoSecretInOutput("in /tmp/vefkit-custom-redaction-xjK9my/notes", secret);
  for (const line of ["/tmp/vefkit-custom-redaction-xjK9my/jK9m.md", "/tmp/vefkit-custom-redaction-xjK9mN1y/notes", "vefkit: jK9m"]) {
    assert.throws(() => assertNoSecretInOutput(line, secret), /leaked/);
  }
});

test("mirror removal lines mask a secret in the removed file name", () => {
  const cases: [string, SecretsConfig | undefined][] = [
    [samples["github-token"]!.secret, undefined],
    [CUSTOM_SECRET, { disabledRules: [], rules: [CUSTOM_RULE] }],
  ];
  for (const [secret, secrets] of cases) {
    const { repo, notes, configFile } = customSetup();
    const archived = path.join(repo, "notes", `${secret}.md`);
    mkdirSync(path.dirname(archived), { recursive: true });
    writeFileSync(archived, "gone from the source\n");
    writeFileSync(path.join(notes, "other.md"), "the source is not empty\n");
    execFileSync("git", ["add", "-A"], { cwd: repo });
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "seed"], { cwd: repo });

    const config = parseConfig(JSON.parse(readFileSync(configFile, "utf8")), configFile).archive as ArchiveConfig;
    const lines: string[] = [];
    const result = runArchive(config, { dryRun: true, verbose: true, secrets }, (line) => lines.push(line));
    assert.equal(result.status, "dry-run");
    assert.ok(lines.some((line) => line.startsWith("    - ") && line.includes("********")), "removal line was masked");
    assertNoSecretInOutput(lines, secret);
  }
});

test("CLI usage, filesystem errors and VEFKIT_DEBUG stacks are masked", async () => {
  const { notes } = customSetup();
  const secret = samples["github-token"]!.secret;
  const originalError = console.error;
  const errors: string[] = [];
  console.error = (...args: unknown[]) => errors.push(args.map(String).join(" "));
  const debug = process.env.VEFKIT_DEBUG;
  try {
    assert.equal(await main([secret]), 2);
    assertNoSecretInOutput(errors, secret);

    errors.length = 0;
    assert.equal(await main(["scan", `--${secret}`]), 2);
    assertNoSecretInOutput(errors, secret);

    // A path through a regular file raises ENOTDIR with the path in the message.
    const regular = path.join(notes, `${secret}.md`);
    writeFileSync(regular, "note\n");
    errors.length = 0;
    // Windows reports the same path as missing, which is a usage error.
    assert.equal(await main(["scan", path.join(regular, "child")]), process.platform === "win32" ? 2 : 3);
    assertNoSecretInOutput(errors, secret);

    // A non-ConfigError stack printed with VEFKIT_DEBUG must be masked too.
    const jsConfig = path.join(notes, "vefkit.config.mjs");
    writeFileSync(jsConfig, `throw new Error(${JSON.stringify("boom " + secret)});\n`);
    process.env.VEFKIT_DEBUG = "1";
    errors.length = 0;
    assert.equal(await main(["scan", "--config", jsConfig]), 3);
    assert.ok(errors.some((line) => line.includes("********")), "the stack was masked");
    assertNoSecretInOutput(errors, secret);
  } finally {
    console.error = originalError;
    if (debug === undefined) delete process.env.VEFKIT_DEBUG;
    else process.env.VEFKIT_DEBUG = debug;
  }
});

test("git push output masks a secret in the remote path", () => {
  const { root, repo, configFile } = customSetup();
  const secret = CUSTOM_SECRET;
  const bare = path.join(root, `${secret}.git`);
  execFileSync("git", ["init", "-q", "--bare", bare]);
  writeFileSync(path.join(repo, "a.md"), "note\n");
  execFileSync("git", ["add", "-A"], { cwd: repo });
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "seed"], { cwd: repo });
  execFileSync("git", ["remote", "add", "origin", bare], { cwd: repo });
  execFileSync("git", ["push", "-q", "-u", "origin", "main"], { cwd: repo, stdio: ["ignore", "pipe", "pipe"] });
  assert.ok(parseConfig(JSON.parse(readFileSync(configFile, "utf8")), configFile).secrets);

  const originalLog = console.log;
  const originalError = console.error;
  const printed: string[] = [];
  console.log = (...args: unknown[]) => printed.push(args.map(String).join(" "));
  console.error = (...args: unknown[]) => printed.push(args.map(String).join(" "));
  try {
    // A rejected push makes git print the remote path on stderr.
    const hook = path.join(bare, "hooks", "pre-receive");
    writeFileSync(hook, "#!/bin/sh\nexit 1\n");
    chmodSync(hook, 0o755);
    writeFileSync(path.join(repo, "a.md"), "changed\n");
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-am", "change"], { cwd: repo });
    assert.throws(() => push(repo), GitError);
    assert.ok(printed.some((line) => line.includes("********")), "push stderr was printed and masked");
    assertNoSecretInOutput(printed, secret);

    printed.length = 0;
    unlinkSync(hook);
    execFileSync("git", ["push", "-q"], { cwd: repo, stdio: ["ignore", "pipe", "pipe"] });
    // Make a new commit so the next push prints its progress and remote path.
    writeFileSync(path.join(repo, "a.md"), "changed again\n");
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-am", "change"], { cwd: repo });
    push(repo);
    assert.ok(printed.length > 0, "push output was shown");
    assertNoSecretInOutput(printed, secret);
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }
});

test("redactText stays linear on long dotted text", () => {
  // The unbounded scheme regex took ~1.5 s at 80k and ~25 s at 320k.
  const start = performance.now();
  redactText("a.a.".repeat(20000));
  assert.ok(performance.now() - start < 500, "scheme repair must not backtrack quadratically");
});
