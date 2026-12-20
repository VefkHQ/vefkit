import assert from "node:assert/strict";
import { test } from "node:test";
import { isBinary, scanBuffer, scanText } from "../src/archive/secrets.js";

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

test("detects unquoted secrets in env-style assignments", () => {
  const text = [
    `export STRIPE_WEBHOOK_SECRET=whsec_${rep(MIXED, 20)}`,
    `DB_PASSWORD=${rep(MIXED, 12)}&xyz`,
  ].join("\n");
  assert.deepEqual(
    scanText(text).map((f) => [f.rule, f.line]),
    [
      ["env-secret", 1],
      ["env-secret", 2],
    ],
  );
});

test("ignores env-style assignments that are not secrets", () => {
  const clean = [
    `TOKEN=$GITHUB_TOKEN`,
    `PASSWORD=\${DB_PASSWORD}`,
    `API_KEY=<your-api-key>`,
    `SECRET_FILE=/run/secrets/db`,
    `TOKEN_PATH=~/.config/vefkit/token`,
    `API_KEY_URL=https://example.com/api-key`,
    `TOKEN_LIMIT=200000`,
    `PASSWORD=your_password_here`,
    `SECRET_DIR=secrets/openai.key`,
    `TOKENIZER_MODEL=cl100k_base`,
    `export GITHUB_TOKEN=process.env.GITHUB_TOKEN`,
    `const token = getToken();`,
    `sort_key=created_at_desc`,
    `cache_key=user_profile_v2`,
    `password=getPassword()`,
    `cache_key=user.profile.name`,
    `TOKENIZER_MODEL=baseModelV123`,
  ].join("\n");
  assert.deepEqual(scanText(clean), []);
});

test("reports an env secret once, by the most specific rule", () => {
  const github = samples["github-token"]!;
  assert.deepEqual(scanText(`export GITHUB_TOKEN=${github}`).map((f) => f.rule), ["github-token"]);
  assert.deepEqual(scanText(`PASSWORD="${rep(MIXED, 24)}"`).map((f) => f.rule), ["generic-secret"]);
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
