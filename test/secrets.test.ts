import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { SECRET_RULES, isBinary, isJsonPath, scanBuffer, scanFile, scanText } from "../src/archive/secrets.js";

// Fixtures are assembled at runtime so this file never contains a string that
// looks like a real credential to GitHub's own push protection.
const rep = (chars: string, n: number) => chars.repeat(Math.ceil(n / chars.length)).slice(0, n);
const MIXED = "aB3dE5gH7jK9mN1pQ";

const samples: Record<string, string> = {
  "private-key": `-----BEGIN ${"RSA"} PRIVATE KEY-----`,
  "aws-access-key": "AKIA" + rep("Q7ZX2M4N", 16),
  "github-token": "ghp" + "_" + rep(MIXED, 36),
  "anthropic-key": "sk-" + "ant-" + "api03-" + rep(MIXED, 40),
  "openai-key": "sk-" + "proj-" + rep(MIXED, 40),
  "google-api-key": "AIza" + rep(MIXED, 35),
  "slack-token": "xox" + "b-" + "1234567890-" + rep(MIXED, 20),
  "stripe-key": "sk_" + "live_" + rep(MIXED, 24),
  "npm-token": "npm" + "_" + rep(MIXED, 36),
  "twilio-key": "S" + "K" + rep("a1b2c3d4e5f6", 32),
  "telegram-bot-token": "123456789" + ":" + rep(MIXED + "_-", 35),
  "discord-webhook":
    "https://" + "discord.com" + "/api/webhooks/" + "123456789012345678/" + rep(MIXED + "_-", 68),
  jwt: "eyJ" + rep(MIXED, 20) + "." + "eyJ" + rep(MIXED, 30) + "." + rep(MIXED, 30),
};

for (const [rule, secret] of Object.entries(samples)) {
  test(`detects ${rule}`, () => {
    const findings = scanText(`first line\nconfig: ${secret}\nlast line`);
    assert.equal(findings.length, 1, JSON.stringify(findings));
    assert.equal(findings[0]!.rule, rule);
    assert.equal(findings[0]!.line, 2);
  });
}

test("detects a password inside a URL", () => {
  const findings = scanText(`DATABASE_URL=postgres://admin:${rep(MIXED, 12)}@db.internal:5432/app`);
  assert.deepEqual(findings.map((f) => f.rule), ["url-credentials"]);
});

test("detects a hard-coded secret assignment", () => {
  for (const line of [
    `const apiKey = "${rep(MIXED, 32)}";`,
    `"client_secret": "${rep(MIXED, 24)}"`,
    `DB_PASSWORD='${rep(MIXED, 20)}'`,
  ]) {
    const findings = scanText(line);
    assert.deepEqual(findings.map((f) => f.rule), ["generic-secret"], line);
  }
});

test("ignores placeholders and prose", () => {
  const clean = [
    `apiKey = "your_api_key_goes_here"`,
    `token: "<paste-your-token-here>"`,
    `password = "xxxxxxxxxxxxxxxxxxxx"`,
    `secret = "\${SECRET_FROM_VAULT_NAME}"`,
    `api_key = "example-key-for-the-docs"`,
    `const token = process.env.GITHUB_TOKEN;`,
    `The token budget for this session was 200k, and the secret is patience.`,
    `Visit https://example.com/path?x=1 for details`,
    `git clone git@github.com:VefkHQ/vefkit.git`,
    `commit aSK${rep("a1b2c3d4e5f6", 37)}`,
    `The SKELETON crew shipped it`,
    `note S${"K"}${rep("ghij", 32)} is not a key`,
    `standup at 12:34:56 sharp`,
    `connect to localhost:8080 for the dev server`,
    `order 123456789:${rep(MIXED, 20)} shipped`,
    `https://discord.com/api/webhooks/`,
    `https://discord.com/api/webhooks/123456789012345678/`,
    `https://discord.com/api/webhooks/<id>/<token>`,
  ].join("\n");
  assert.deepEqual(scanText(clean), []);
});

test("never prints the secret itself", () => {
  const secret = samples["github-token"]!;
  const [finding] = scanText(secret);
  assert.ok(finding);
  assert.ok(!finding.preview.includes(secret.slice(8)));
  assert.match(finding.preview, /\*{8} \(\d+ chars\)/);
});

test("reports one finding per secret, by the most specific rule", () => {
  const findings = scanText(`ANTHROPIC_API_KEY="${samples["anthropic-key"]}"`);
  assert.deepEqual(findings.map((f) => f.rule), ["anthropic-key"]);
});

test("finds several secrets in one file with correct line numbers", () => {
  const text = [`a: ${samples["aws-access-key"]}`, "nothing here", `b: ${samples["stripe-key"]}`].join("\r\n");
  assert.deepEqual(
    scanText(text).map((f) => [f.rule, f.line]),
    [
      ["aws-access-key", 1],
      ["stripe-key", 3],
    ],
  );
});

test("vefkit-allow on the line accepts a false positive", () => {
  assert.deepEqual(scanText(`key: ${samples["google-api-key"]}  # vefkit-allow (public maps key)`), []);
});

test("vefkit-allow-next-line suppresses only the following line", () => {
  const text = [
    `# vefkit-allow-next-line: public demo key`,
    `key: ${samples["google-api-key"]}`,
    `other: ${samples["stripe-key"]}`,
  ].join("\n");
  assert.deepEqual(
    scanText(text).map((f) => [f.rule, f.line]),
    [["stripe-key", 3]],
  );
});

test("vefkit-allow-next-line does not allow its own line", () => {
  const text = [
    `key: ${samples["google-api-key"]}  # vefkit-allow-next-line`,
    `other: ${samples["stripe-key"]}`,
  ].join("\n");
  assert.deepEqual(
    scanText(text).map((f) => [f.rule, f.line]),
    [["google-api-key", 1]],
  );
});

test("built-in rotate links are https URLs on official vendor domains", () => {
  const withRotate = SECRET_RULES.filter((r) => r.rotate !== undefined);
  assert.ok(withRotate.length >= 10);
  for (const rule of withRotate) {
    assert.match(rule.rotate!, /^https:\/\//, `${rule.id}: ${rule.rotate}`);
  }
  for (const id of ["private-key", "jwt", "url-credentials", "generic-secret"]) {
    const rule = SECRET_RULES.find((r) => r.id === id);
    assert.ok(rule);
    assert.equal(rule.rotate, undefined, `${id} should not define a rotate URL`);
  }
  const [ghFinding] = scanText(samples["github-token"]!);
  assert.equal(ghFinding?.rotate, "https://github.com/settings/tokens");
});

test("detects JSON-escaped secret assignments when unescapeJson is enabled", () => {
  const pwd = rep("zY9xW8vU7tS6rQ5p", 20);
  const key = rep(MIXED, 24);
  const line = `{"tool_result": "{\\"password\\": \\"${pwd}\\", \\"api_key\\": \\"${key}\\"}"}`;
  const findings = scanText(line, SECRET_RULES, { unescapeJson: true });
  assert.deepEqual(
    findings.map((f) => [f.rule, f.line]),
    [
      ["generic-secret", 1],
      ["generic-secret", 1],
    ],
  );
});

test("deduplicates secrets found in both raw and unescaped passes", () => {
  const token = samples["github-token"]!;
  const line = `{"note": "seen \\"token\\": \\"${token}\\""}`;
  const findings = scanText(line, SECRET_RULES, { unescapeJson: true });
  assert.equal(findings.length, 1);
  assert.equal(findings[0]!.rule, "github-token");
});

test("does not unescape non-JSON content unless enabled", () => {
  const pwd = rep(MIXED, 20);
  const line = `{\\"password\\": \\"${pwd}\\"}`;
  assert.equal(isJsonPath("notes/session.md"), false);
  assert.equal(isJsonPath("transcript.jsonl"), true);
  assert.equal(isJsonPath("config.json"), true);
  assert.equal(isJsonPath("transcript.jsonl.gz"), true);
  assert.deepEqual(scanText(line), []);
});

test("ignores placeholders inside JSON-escaped assignments", () => {
  const line = `{"tool_result": "{\\"password\\": \\"your_password_here\\", \\"api_key\\": \\"example-key-for-docs\\"}"}`;
  assert.deepEqual(scanText(line, SECRET_RULES, { unescapeJson: true }), []);
});

test("vefkit-allow-next-line on the last line is harmless", () => {
  assert.deepEqual(scanText("clean line\n# vefkit-allow-next-line"), []);
});

test("vefkit-allow-next-line works with CRLF line endings", () => {
  const text = [
    `<!-- vefkit-allow-next-line: demo -->`,
    `| Demo key | ${samples["google-api-key"]} |`,
    `real: ${samples["aws-access-key"]}`,
  ].join("\r\n");
  assert.deepEqual(
    scanText(text).map((f) => [f.rule, f.line]),
    [["aws-access-key", 3]],
  );
});

test("binary files are skipped", () => {
  const buf = Buffer.concat([Buffer.from([0x89, 0x50, 0x00, 0x01]), Buffer.from(samples["github-token"]!)]);
  assert.ok(isBinary(buf));
  assert.deepEqual(scanBuffer(buf), []);
  assert.equal(scanBuffer(Buffer.from(samples["github-token"]!)).length, 1);
});

test("UTF-8 BOM, UTF-16 with a BOM and lone CR give the same findings", () => {
  const text = `first line\nkey: ${samples["github-token"]!}\nlast line`;
  const expected = [["github-token", 2]];
  const findingsOf = (buf: Buffer) => scanBuffer(buf).map((f) => [f.rule, f.line]);
  const utf16 = (bom: number[], bigEndian: boolean) => {
    const body = Buffer.from(text, "utf16le");
    if (bigEndian) body.swap16();
    return Buffer.concat([Buffer.from(bom), body]);
  };

  assert.deepEqual(findingsOf(Buffer.from(text)), expected);
  assert.deepEqual(findingsOf(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text)])), expected);
  assert.deepEqual(findingsOf(utf16([0xff, 0xfe], false)), expected);
  assert.deepEqual(findingsOf(utf16([0xfe, 0xff], true)), expected);
  assert.deepEqual(
    scanText(text.replaceAll("\n", "\r")).map((f) => [f.rule, f.line]),
    expected,
  );
});

test("no rule backtracks badly on long adversarial input", () => {
  const inputs = [rep("ab-", 60000), rep("secret-", 30000), rep("a", 180000), rep("x://", 30000)];
  for (const text of inputs) {
    for (const rule of SECRET_RULES) {
      const start = performance.now();
      scanText(text, [rule]);
      const elapsed = performance.now() - start;
      assert.ok(elapsed < 1000, `${rule.id} took ${elapsed.toFixed(0)} ms`);
    }
  }
});

test("long but realistic key names are still detected", () => {
  const prefix = rep("service_production_database_", 40).slice(0, 60);
  const text = `${prefix}_password = "${rep(MIXED, 20)}"`;
  assert.deepEqual(
    scanText(text).map((f) => f.rule),
    ["generic-secret"],
  );
});

test("scanFile reads gzip, reports binary and oversized gzip as unscanned", () => {
  const token = samples["github-token"]!;
  assert.deepEqual(scanFile(gzipSync(`x\nkey: ${token}\n`), 1 << 20).findings.map((f) => [f.rule, f.line]), [["github-token", 2]]);
  assert.deepEqual(scanFile(gzipSync("plain text"), 1 << 20), { findings: [], unscanned: null });
  assert.equal(scanFile(gzipSync(Buffer.alloc(10000, "a")), 1000).unscanned?.startsWith("gzip file"), true);
  assert.equal(scanFile(Buffer.from([0x1f, 0x8b, 0x08, 0, 0, 0]), 1 << 20).unscanned?.startsWith("gzip file"), true);
  assert.deepEqual(scanFile(Buffer.from([0x89, 0x50, 0x00, 0x01]), 1 << 20), { findings: [], unscanned: "binary" });
});
