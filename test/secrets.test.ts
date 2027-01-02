import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { SECRET_RULES, isBinary, maskSecrets, scanBuffer, scanFile, redactText, scanText } from "../src/archive/secrets.js";
import { unpack } from "../src/archive/unpack.js";
import { checkClaudeSettings } from "../src/archive/claude-settings.js";
import { RULE_SAMPLES, samples } from "./helpers/secret-samples.js";

const rep = (chars: string, n: number) => chars.repeat(Math.ceil(n / chars.length)).slice(0, n);
const MIXED = "aB3dE5gH7jK9mN1pQ";

test("every built-in rule has enforced true-positive and false-positive samples", () => {
  for (const rule of SECRET_RULES) {
    const entry = RULE_SAMPLES[rule.id];
    assert.ok(entry, `rule ${rule.id} has no sample entry`);
    assert.ok(entry.match.length > 0, `rule ${rule.id} has no match sample`);
    assert.ok(entry.noMatch.length >= 2, `rule ${rule.id} has fewer than two noMatch samples`);

    for (const secret of entry.match) {
      const findings = scanText(`first line\nconfig: ${secret}\nlast line`);
      assert.equal(findings.length, 1, `${rule.id}: expected one finding for ${JSON.stringify(secret)}, got ${JSON.stringify(findings)}`);
      assert.equal(findings[0]!.rule, rule.id, `${rule.id}: match sample reported as ${findings[0]!.rule}`);
      assert.equal(findings[0]!.line, 2, `${rule.id}: match sample reported on the wrong line`);
    }
    for (const clean of entry.noMatch) {
      const findings = scanText(clean).filter((f) => f.rule === rule.id);
      assert.deepEqual(findings, [], `${rule.id}: noMatch sample produced a finding for ${JSON.stringify(clean)}`);
    }
  }
});

test("a value on the line below its name: a property list of an Apple app and a Postman collection", () => {
  const value = rep(MIXED, 24);
  const found = [
    `<dict>\n\t<key>ClientSecret</key>\n\t<string>${value}</string>\n</dict>`,
    `<dict>\n  <key>ServerAPIKey</key>\n  <string>${value}</string>\n</dict>`,
    `"bearer": [{\n  "key": "token",\n  "value": "${value}",\n  "type": "string"\n}]`,
  ];
  for (const text of found) assert.deepEqual(scanText(text).map((f) => [f.rule, f.line]), [["named-secret", 3]], text);
  const harmless = [
    `<dict>\n  <key>CFBundleName</key>\n  <string>${value}</string>\n</dict>`,
    `<dict>\n  <key>ApiKey</key>\n  <string>$(API_KEY_2026)</string>\n</dict>`,
    `<dict>\n  <key>ApiKey</key>\n  <true/>\n  <string>${value}</string>\n</dict>`,
    `<input\n  name="token"\n  value="${value}">`,
  ];
  for (const text of harmless) assert.deepEqual(scanText(text), [], text);
});

test("detects a newer GitLab token, including the part after the dot", () => {
  const secret = "glp" + "at-" + rep(MIXED + "_-", 27) + "." + rep("0a1b2c3d4", 9);
  const findings = scanText(`token is ${secret}.`);
  assert.deepEqual(findings.map((f) => f.rule), ["gitlab-token"]);
  assert.ok(findings[0]!.preview.endsWith(`(${secret.length} chars)`), findings[0]!.preview);
});

test("reports the key of an Azure Storage connection string, not the account name", () => {
  const key = rep(MIXED + "+/", 86) + "==";
  const text = "first line\n" + "DefaultEndpointsProtocol=https;AccountName=myaccount;" + "Account" + "Key=" + key + ";EndpointSuffix=core.windows.net";
  const findings = scanText(text);
  assert.equal(findings.length, 1, JSON.stringify(findings));
  assert.equal(findings[0]!.rule, "azure-storage-key");
  assert.equal(findings[0]!.line, 2);
  assert.equal(findings[0]!.preview, `${"*".repeat(8)} (${key.length} chars)`);
  assert.ok(!findings[0]!.preview.includes("myaccount"));
  assert.match(findings[0]!.rotate ?? "", /^https:\/\/learn\.microsoft\.com\//);
});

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
    `We moved the account to SG. Billing stays in the EU.`,
    `release SG.1.2 and SG.10.24.3`,
    `SG.${rep(MIXED, 22)}.${rep(MIXED, 20)}`,
    `const r8_config = load(r8_model_version);`,
    `r8_${rep(MIXED, 29)}`,
    `r8_${rep(MIXED, 38)}`,
    `keys start with sk-or-v1- and are shown once`,
    `sk-or-v1-${rep("0a1b2c3d", 31)}`,
    `sk-or-v1-${rep("0A1B2C3D4E5F6789", 64)}`,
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
  for (const id of ["private-key", "jwt", "url-credentials", "generic-secret", "age-secret-key"]) {
    const rule = SECRET_RULES.find((r) => r.id === id);
    assert.ok(rule);
    assert.equal(rule.rotate, undefined, `${id} should not define a rotate URL`);
  }
  const [ghFinding] = scanText(samples["github-token"]!);
  assert.equal(ghFinding?.rotate, "https://github.com/settings/tokens");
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

const scan2 = (buf: Buffer) => scanFile(buf, 1 << 20).findings[0]?.line;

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
  const inputs = [
    rep("ab-", 60000),
    rep("secret-", 30000),
    rep("a", 180000),
    rep("x://", 30000),
    rep("curl -u ", 30000),
    rep("curl a:", 30000),
    rep("Authorization: Bearer ", 10000),
    rep("secret_access_key=", 10000),
  ];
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
  assert.deepEqual(scanFile(gzipSync("plain text"), 1 << 20), { findings: [], suppressed: 0, unscanned: null });
  assert.equal(scanFile(gzipSync(Buffer.alloc(10000, "a")), 1000).unscanned?.startsWith("gzip file"), true);
  assert.equal(scanFile(Buffer.from([0x1f, 0x8b, 0x08, 0, 0, 0]), 1 << 20).unscanned?.startsWith("gzip file"), true);
  assert.deepEqual(scanFile(Buffer.from([0x89, 0x50, 0x00, 0x01]), 1 << 20), { findings: [], suppressed: 0, unscanned: "binary" });
});

test("in a binary file, filler between two words keeps them apart, and UTF-16 and UTF-32 text stays readable", () => {
  const token = samples["github-token"]!;
  const rulesIn = (buf: Uint8Array) => scanFile(buf, 1 << 20).findings.map((f) => f.rule);
  assert.deepEqual(rulesIn(Buffer.from(`name00${"\0".repeat(12)}${token}${"\0".repeat(4)}next`)), ["github-token"]);
  assert.deepEqual(rulesIn(Buffer.from(` ${token} `, "utf16le")), ["github-token"]);
  assert.deepEqual(rulesIn(Buffer.from([...` ${token} `].join("\0\0\0") + "\0\0\0")), ["github-token"]);
});

test("megabytes of zeros, as in a disk image, do not end the scan, and a token next to them is found", () => {
  const token = samples["github-token"]!;
  const image = Buffer.concat([Buffer.from(`${token} `), Buffer.alloc(12_000_000), Buffer.from(` ${token}`)]);
  const { findings, unscanned } = scanFile(image, image.length);
  assert.deepEqual([findings.map((f) => f.rule), unscanned], [["github-token"], "binary"]);
});

test("one unbroken run of ten million characters does not end the scan", () => {
  const github = samples["github-token"]!;
  const run = MIXED.repeat(560_000);
  for (const [start, rule] of [
    ["eyJ" + "hbGciOi.eyJ", "jwt"],
    ["A_TOKEN=", "env-secret"],
  ] as const) {
    const scan = scanFile(Buffer.from(`${github}\n${start}${run} ${rep("zY9xW8vU7", 30)}\n${github}\n`), 1 << 25);
    assert.deepEqual(scan.findings.filter((f) => f.rule === "github-token").map((f) => f.line), [1, 3], rule);
    assert.equal(scan.unscanned, "a line too long to read in one piece");
    if (rule !== "jwt") assert.deepEqual(scan.findings.filter((f) => f.line === 2).map((f) => f.rule), [rule]);
  }
  assert.ok(!redactText(`A_TOKEN=${run} ${github}`).includes(github));
});

test("the first part of a gzip that is over the limit, cut off or damaged is scanned", () => {
  const token = samples["github-token"]!;
  const filler = Array.from({ length: 20_000 }, (_, i) => `line ${i} ${(i * 7919) % 10007}`).join("\n");
  const whole = gzipSync(`${token}\n${filler}\n${token}\n`);
  const half = Math.floor(whole.length / 2);
  const lines = (buf: Uint8Array, limit = 1 << 20) => {
    const scan = scanFile(buf, limit);
    assert.match(scan.unscanned!, /^gzip file not fully checked: /);
    return scan.findings.map((f) => f.line);
  };
  assert.deepEqual(scanFile(whole, 1 << 20).findings.map((f) => f.line), [1, 20_002]);
  assert.deepEqual(lines(whole, 100_000), [1]);
  assert.deepEqual(lines(whole.subarray(0, half)), [1]);
  const damaged = Buffer.from(whole);
  damaged.fill(0xff, half, half + 50);
  assert.equal(lines(damaged)[0], 1); // zlib may also find its way back after the damage
  // a wrong checksum at the end costs nothing but the last word
  const sum = Buffer.from(whole);
  sum[sum.length - 6]! ^= 1;
  assert.deepEqual(lines(sum), [1, 20_002]);
});

test("a token cut in two by the limit is not reported as a shorter one", () => {
  const slack = "xoxb" + "-" + "123456789012-123456789012-" + "aBcDeFgHiJkLmNoPqRsTuVwX";
  const text = `${"word ".repeat(400)}${slack} ${"word ".repeat(400)}`;
  const at = text.indexOf(slack);
  for (const limit of [at + 10, at + 30, at + 40, at + slack.length - 1]) {
    assert.deepEqual(scanFile(gzipSync(text, { level: 0 }), limit).findings, [], `limit ${limit}`);
  }
  assert.equal(scanFile(gzipSync(text), 1 << 20).findings.length, 1);
});

test("a gzip that would unpack to a gigabyte is stopped at the limit", () => {
  const part = gzipSync(Buffer.alloc(64 << 20, "a\n"));
  const bomb = Buffer.concat(Array.from({ length: 16 }, () => part)); // members one after the other
  const started = performance.now();
  const { data, problem } = unpack("gzip", bomb, 1 << 20);
  assert.ok(performance.now() - started < 1500);
  assert.equal(problem, "too large");
  assert.ok(data.length > 0 && data.length <= 1 << 20);
});

test("a NUL byte or UTF-16 without a BOM does not hide a token from scanFile", () => {
  const token = samples["github-token"]!;
  const cases: Buffer[] = [
    Buffer.concat([Buffer.from([0]), Buffer.from(`note\nkey ${token}\n`)]),
    Buffer.from(`note\nkey ${token}\n`, "utf16le"),
    Buffer.from(`note\nkey ${token}\n`, "utf16le").swap16(),
    Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0xff, 0xfe, 0x0a]), Buffer.from(`\n${token}\n`), Buffer.from([0, 0xff])]),
  ];
  for (const [i, buf] of cases.entries()) {
    const scan = scanFile(buf, 1 << 20);
    assert.equal(scan.unscanned, "binary", String(i));
    assert.deepEqual(scan.findings.map((f) => f.rule), ["github-token"], String(i));
    assert.ok(!JSON.stringify(scan).includes(token));
  }
  assert.equal(scan2(cases[0]!), 2);
  assert.deepEqual(scanFile(Buffer.alloc(4096, 0), 1 << 20), { findings: [], suppressed: 0, unscanned: "binary" });
});

test("generic-secret skips paths, URLs, variable references and variable names, and still finds a real value", () => {
  // the keys of an ordinary agent settings file: none of these values is a secret
  const references = [
    `"apiKeyHelper": "/usr/local/bin/fetch-anthropic-key.sh",`,
    `"env": { "TOKENIZER_PATH": "/opt/models/tokenizer.json" },`,
    `"token_endpoint": "https://login.microsoftonline.com/common/oauth2/v2.0/token",`,
    `"private_key_path": "~/.ssh/id_ed25519_deploy",`,
    `"api_key_env": "ANTHROPIC_API_KEY_PRODUCTION",`,
    `"tokenUrl": "\${AUTH_BASE}/oauth/token/refresh"`,
    `secret_file = "./config/secrets.production.yaml"`,
    `password_file: "../shared/db-password.txt"`,
    `"secretKeyPath": "C:\\Users\\dev\\keys\\deploy.pem"`,
    `token_cache = "$HOME/.cache/tool/token.json"`,
  ];
  assert.deepEqual(scanText(references.join("\n")), []);

  // the same keys with a realistic fake value are still reported, one per line
  const fake = "q7Rw2Zx9Lm4Tb6Yc1Vn8Kd3Hs5Jf0Pg";
  const real = references.map((line) => line.replace(/"[^"]*"(,?| \},)$/, `"${fake}"`));
  const findings = scanText(real.join("\n"));
  assert.deepEqual(findings.map((f) => [f.rule, f.line]), real.map((_, i) => ["generic-secret", i + 1]));

  // a URL with a password in it is still found, by the more specific rule
  const withPassword = scanText(`"token_endpoint": "https://deploy:${fake}@login.example.com/token"`);
  assert.deepEqual(withPassword.map((f) => f.rule), ["url-credentials"]);
});

test("generic-secret skips a digest or an id under a secret-like name, and still finds a key", () => {
  const hex = (n: number) => rep("0a1b2c3d4e5f6789", n);
  const uuid = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
  const skipped = [
    `secret_hash = "${hex(40)}"`,
    `token_sha256: "${hex(64)}"`,
    `client_secret_id = "${uuid}"`,
    `"tokenSha1": "${hex(40).toUpperCase()}"`,
    `password_md5 = "${hex(32)}"`,
    `"secretDigest": "${hex(128)}"`,
    `api_key_checksum = "${hex(64)}"`,
    `token_fingerprint: "${hex(40)}"`,
    `"clientSecretId": "${uuid.toUpperCase()}"`,
  ];
  for (const line of skipped) {
    const result = scanFile(Buffer.from(line), 1 << 20);
    assert.deepEqual([result.findings, result.suppressed], [[], 0], line);
  }

  // both the name and the value must fit
  const reported = [
    `secret_hash = "${rep(MIXED, 32)}"`,
    `api_key = "${hex(40)}"`,
    `secret_hash = "${hex(48)}"`,
    `token_sha256: "${hex(63)}"`,
    `client_secret_id = "${rep(MIXED, 32)}"`,
    `client_secret = "${uuid}"`,
    `secret_hash = "${hex(20)}${hex(20).toUpperCase()}"`,
    // the digest word does not end the name: these are keys
    `HASH_SECRET = "${hex(32)}"`,
    `hmac_sha256_secret = "${hex(64)}"`,
    `"md5SecretKey": "${hex(32)}"`,
    `hashicorp_token = "${hex(40)}"`,
  ];
  const findings = scanText(reported.join("\n"));
  assert.deepEqual(findings.map((f) => [f.rule, f.line]), reported.map((_, i) => ["generic-secret", i + 1]));

  // a value that another rule matches by its own format is still reported
  const token = samples["github-token"]!;
  assert.deepEqual(scanText(`token_hash = "${token}"`).map((f) => f.rule), ["github-token"]);
});

test("encodings and line endings: the same findings for every decodable file, and Latin-1 is counted as not text", () => {
  const token = samples["github-token"]!;
  const text = `first line: caf\u00e9\nkey: ${token}\nlast line`;
  const utf16 = (bom: number[], bigEndian: boolean) => {
    const body = Buffer.from(text, "utf16le");
    if (bigEndian) body.swap16();
    return Buffer.concat([Buffer.from(bom), body]);
  };
  const fixtures: Record<string, Buffer> = {
    "utf-8": Buffer.from(text),
    "utf-8 with BOM": Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text)]),
    "utf-16 LE with BOM": utf16([0xff, 0xfe], false),
    "utf-16 BE with BOM": utf16([0xfe, 0xff], true),
    "CRLF": Buffer.from(text.replaceAll("\n", "\r\n")),
    "lone CR": Buffer.from(text.replaceAll("\n", "\r")),
  };
  for (const [name, buf] of Object.entries(fixtures)) {
    const scan = scanFile(buf, 1 << 20);
    assert.deepEqual(scan.findings.map((f) => [f.rule, f.line]), [["github-token", 2]], name);
    assert.equal(scan.unscanned, null, name);
  }
  // Latin-1: "é" is the single byte 0xE9, which is not valid UTF-8
  const latin1 = scanFile(Buffer.from(text, "latin1"), 1 << 20);
  assert.equal(latin1.unscanned, "not text");
  assert.deepEqual(latin1.findings.map((f) => [f.rule, f.line]), [["github-token", 2]], "the token is still found");
  assert.deepEqual(scanFile(Buffer.from("r\u00e9sum\u00e9 notes\n", "latin1"), 1 << 20), { findings: [], suppressed: 0, unscanned: "not text" });
  // gzip of Latin-1 text is opened first and judged the same way
  assert.equal(scanFile(gzipSync(Buffer.from("caf\u00e9\n", "latin1")), 1 << 20).unscanned, "not text");
});

test("generic-secret: a key name may have 64 characters on each side of the keyword, not 65", () => {
  const value = "q7Rw2Zx9Lm4Tb6Yc1Vn8Kd3Hs5Jf0Pg";
  const rules = (before: number, after: number, prefix = "") =>
    scanText(`${prefix}${"a".repeat(before)}token${"b".repeat(after)} = "${value}"`).map((f) => f.rule);
  assert.deepEqual(rules(64, 64), ["generic-secret"]);
  assert.deepEqual(rules(64, 0), ["generic-secret"]);
  assert.deepEqual(rules(0, 64), ["generic-secret"]);
  // one more character on either side and the name is no longer matched
  assert.deepEqual(rules(65, 0), []);
  assert.deepEqual(rules(0, 65), []);
  assert.deepEqual(rules(65, 65), []);
  // a "." or "-" starts a new word, so a long dotted name is still matched from its last part
  assert.deepEqual(rules(64, 0, `${"c".repeat(80)}.`), ["generic-secret"]);
  assert.deepEqual(rules(64, 0, `${"c".repeat(80)}-`), ["generic-secret"]);
});

test("aws-secret-key: found next to its name in credentials, env and JSON form, and nowhere else", () => {
  const value = rep("wJalrXUtnFEMI/K7MDENG+bPxRfiCY", 40);
  const found = [
    `aws_secret_access_key = ${value}`,
    `AWS_SECRET_ACCESS_KEY=${value}`,
    `export AWS_SECRET_ACCESS_KEY="${value}"`,
    `"SecretAccessKey": "${value}",`,
    `secret_access_key: '${value}'`,
    // a value may start with "/", which must not be read as a file path
    `aws_secret_access_key = "/${value.slice(1)}"`,
  ];
  for (const line of found) {
    const findings = scanText(line);
    assert.deepEqual(findings.map((f) => f.rule), ["aws-secret-key"], line);
    // no public prefix: only the length is shown
    assert.equal(findings[0]!.preview, "******** (40 chars)", line);
    assert.ok(!findings[0]!.preview.includes("secret"), line);
  }
  const clean = [
    `checksum: ${value}`,
    `commit ${rep("0123456789abcdef", 40)}`,
    `aws_secret_access_key = <your-secret-key>`,
    `aws_secret_access_key = ${"x".repeat(40)}`,
    `AWS_SECRET_ACCESS_KEY=\${AWS_SECRET_ACCESS_KEY}`,
  ];
  for (const line of clean) assert.deepEqual(scanText(line), [], line);

  // twice as long is not an AWS key, whatever else it may be
  assert.ok(!scanText(`aws_secret_access_key = ${value}${value}`).some((f) => f.rule === "aws-secret-key"));

  // a credentials block: both halves are reported, each by its own rule
  const block = ["[default]", `aws_access_key_id = ${samples["aws-access-key"]!}`, `aws_secret_access_key = ${value}`].join("\n");
  assert.deepEqual(scanText(block).map((f) => [f.rule, f.line]), [["aws-access-key", 2], ["aws-secret-key", 3]]);
});

test("curl-user-password and bearer-token: values are found, prompts, variables and placeholders are not", () => {
  const password = rep(MIXED, 18);
  const token = rep(MIXED + "._~", 40);
  const found: [string, string, string][] = [
    [`curl -u admin:${password} https://api.internal/v1/jobs`, "curl-user-password", password],
    [`curl -sS --user "admin:${password}" https://api.internal`, "curl-user-password", password],
    [`curl --user=admin:${password} https://api.internal`, "curl-user-password", password],
    [`{"command":"curl -s -u \\"deploy:${password}\\" https://api.internal"}`, "curl-user-password", password],
    [`curl -H "Authorization: Bearer ${token}" https://api.internal`, "bearer-token", token],
    [`{"type":"tool_use","input":{"command":"curl -H \\"Authorization: Bearer ${token}\\" https://api.internal"}}`, "bearer-token", token],
    [`{"headers": {"Authorization": "Bearer ${token}"}}`, "bearer-token", token],
    [`authorization: bearer ${token}`, "bearer-token", token],
  ];
  for (const [line, rule, secret] of found) {
    const findings = scanText(line);
    assert.deepEqual(findings.map((f) => f.rule), [rule], line);
    assert.equal(findings[0]!.preview, `******** (${secret.length} chars)`, line);
  }
  const clean = [
    `curl -u admin https://api.internal/v1/jobs`,
    `curl -u "$USER:$PASS" https://api.internal`,
    `curl -u \${USER}:\${TOKEN} https://api.internal`,
    `curl -u admin:$PASSWORD https://api.internal`,
    `curl -u admin:<password> https://api.internal`,
    `curl --upload-file notes:${password} https://api.internal`,
    `grep -u admin:${password} file`,
    `curl -H "Authorization: Bearer $TOKEN" https://api.internal`,
    `curl -H "Authorization: Bearer \${API_TOKEN}" https://api.internal`,
    `Authorization: Bearer <token>`,
    `Authorization: Bearer YOUR_TOKEN`,
    `Authorization: Bearer your_api_token_goes_here_please`,
    `The Bearer ${token} scheme is described in RFC 6750`,
    `Authorization: Basic ${rep(MIXED, 30)}`,
  ];
  for (const line of clean) assert.deepEqual(scanText(line), [], line);

  // a token with its own rule is reported once, by that rule
  for (const rule of ["github-token", "jwt", "anthropic-key"]) {
    assert.deepEqual(scanText(`curl -H "Authorization: Bearer ${samples[rule]!}" https://x.test`).map((f) => f.rule), [rule]);
  }
});

test("a value in a template string is a finding, a reference in one is not", () => {
  const assign = (value: string) => "const apiKey = `" + value + "`;";
  assert.deepEqual(scanText(assign(rep(MIXED, 24))).map((f) => f.rule), ["generic-secret"]);
  assert.deepEqual(scanText(assign("${process.env.SERVICE_API_KEY}")), []);
  assert.deepEqual(scanText(assign("${base}/oauth/token/refresh")), []);
  // Markdown puts paths and names between backticks
  assert.deepEqual(scanText("- Token: `src/styles/tokens-v2.css`, `--color-brand-primary`"), []);
  assert.deepEqual(scanText("Tokens: `color-brand-primary-hover`"), []);
  // a quoted value may still contain a backtick
  assert.equal(scanText(`password = "${rep(MIXED, 10)}\`${rep(MIXED, 10)}"`).length, 1);
});

test("a token is found through invisible characters and escapes, once and on its line", () => {
  const token = samples["github-token"]!;
  const at = (i: number, by: string) => token.slice(0, i) + by + token.slice(i);
  const code = token.charCodeAt(0);
  const hex = code.toString(16);
  const forms = {
    "zero-width space": at(12, "\u200b"),
    "bidi control": at(12, "\u202e"),
    "soft hyphen": at(12, "\u00ad"),
    "escaped zero-width space": at(12, "\\u200b"),
    "JSON escape": "\\u00" + hex + token.slice(1),
    "percent escape": token.replace("_", "%5F"),
    "percent-encoded space before it": "q=a%20" + token,
    "decimal entity": `&#${code};` + token.slice(1),
    "hex entity": `&#x${hex};` + token.slice(1),
  };
  for (const [name, form] of Object.entries(forms)) {
    const found = scanText(`first\nvalue ${form} end\nlast`);
    assert.deepEqual(found.map((f) => [f.rule, f.line]), [["github-token", 2]], name);
    assert.ok(!found[0]!.preview.includes(token.slice(4)), name);
  }
});

test("a value that is found as written is not reported again in its decoded form", () => {
  assert.equal(scanText(`password = "${rep(MIXED, 20)}%2F${rep(MIXED, 8)}"`).length, 1);
});

test("a token broken over lines is found on its first line", () => {
  const token = samples["github-token"]!;
  for (const br of ["\n", "\r\n", "\\\n", "\n    "]) {
    const found = scanText(`first\nkey ${token.slice(0, 12)}${br}${token.slice(12)} end`);
    assert.deepEqual(found.map((f) => [f.rule, f.line]), [["github-token", 2]], JSON.stringify(br));
  }
  const jwt = samples["jwt"]!;
  const three = [jwt.slice(0, 30), jwt.slice(30, 60), jwt.slice(60)].join("\n");
  assert.deepEqual(scanText(three).map((f) => [f.rule, f.line]), [["jwt", 1]]);
});

test("joining lines makes no finding of its own", () => {
  const token = samples["github-token"]!;
  // a whole token at the end of a line is one finding, whatever follows
  assert.equal(scanText(`${token}\n${rep(MIXED, 20)}`).length, 1);
  // a prefix in prose, followed by ordinary words
  assert.deepEqual(scanText("keys start with sk-ant-api03-\ndocumentation-of-the-key-format-and-its-prefix"), []);
  // a marker on either line is respected
  assert.deepEqual(scanText(`${token.slice(0, 12)}\n${token.slice(12)} vefkit-allow`), []);
  assert.deepEqual(scanText(`vefkit-allow-next-line\n${token.slice(0, 12)}\n${token.slice(12)}`), []);
});

test("the allow marker counts only as a whole word", () => {
  const key = samples["google-api-key"]!;
  for (const text of ["vefkit-allowed", "vefkit-allowlist", "not-vefkit-allow", "vefkit-allow-list"]) {
    assert.equal(scanText(`${key} ${text}`).length, 1, text);
  }
  for (const text of ["# vefkit-allow", "<!--vefkit-allow-->", "//vefkit-allow: public", "(vefkit-allow)"]) {
    assert.deepEqual(scanText(`${key} ${text}`), [], text);
  }
  assert.equal(scanText(`vefkit-allow-next-lines\n${key}`).length, 1);
  assert.deepEqual(scanText(`<!--vefkit-allow-next-line-->\n${key}`), []);
});

test("basic-auth-header and the approved-command check report one credential once", () => {
  const value = Buffer.from("deploy:" + rep(MIXED, 18)).toString("base64");
  const settings = JSON.stringify({ permissions: { allow: [`Bash(curl -H 'Authorization: Basic ${value}' https://api.internal)`] } });
  const byLine = scanText(settings);
  assert.deepEqual(byLine.map((f) => [f.rule, f.preview]), [["basic-auth-header", `******** (${value.length} chars)`]]);
  // the entry check sees the digests of the line scan, as archive and scan pass them
  const seen = new Set(byLine.flatMap((f) => (f.digest ? [f.digest] : [])));
  assert.deepEqual(checkClaudeSettings(Buffer.from(settings), { seenDigests: seen }).findings, []);
  // without the line scan the entry check still reports it, so nothing is lost when the rule is disabled
  const alone = checkClaudeSettings(Buffer.from(settings)).findings;
  assert.deepEqual(alone.map((f) => f.rule), ["claude-permission-allow"]);
  // the decoded pair is in no finding
  assert.ok(!JSON.stringify([...byLine, ...alone]).includes("deploy:"));
});

test("env-secret: long values of words, references and names are read in linear time", () => {
  const start = process.hrtime.bigint();
  for (const line of [
    "X_KEY=" + "a-".repeat(200_000) + "1!",
    "X_KEY=" + "${a1}".repeat(100_000),
    "X_KEY=" + MIXED.repeat(20_000) + "(",
    "A_KEY=".repeat(100_000),
    "_KEY_".repeat(100_000) + "=",
  ]) {
    scanText(line);
  }
  const ms = Number(process.hrtime.bigint() - start) / 1e6;
  assert.ok(ms < 5_000, `took ${ms.toFixed(0)} ms`);
});

test("an unquoted environment variable is reported once, by the most specific rule", () => {
  assert.deepEqual(scanText(`export GITHUB_TOKEN=${samples["github-token"]!}`).map((f) => f.rule), ["github-token"]);
  assert.deepEqual(scanText(`DB_PASSWORD="${rep(MIXED, 24)}"`).map((f) => f.rule), ["generic-secret"]);
  assert.deepEqual(scanText(`A_TOKEN=${rep(MIXED, 16)} B_TOKEN=${"0a1b2c3d4e5f6789"}`).map((f) => f.rule), ["env-secret", "env-secret"]);
});

/** The text as a JSON string inside a transcript line, `depth` levels deep. */
const inTranscript = (text: string, depth = 1): string => {
  let out = text;
  for (let i = 0; i < depth; i++) out = JSON.stringify({ type: "tool_result", content: out });
  return out;
};

test("a secret in JSON inside a JSON string is found, at any depth, once and on its line", () => {
  const password = rep("zY9xW8vU7tS6rQ5p", 20);
  const key = rep(MIXED, 24);
  const config = JSON.stringify({ user: "app", password, api_key: key }, null, 2);
  for (const depth of [1, 2, 3]) {
    const findings = scanText(`{"type":"user"}\n${inTranscript(config, depth)}\n`);
    assert.deepEqual(findings.map((f) => [f.rule, f.line, f.preview]), [
      ["generic-secret", 2, "******** (20 chars)"],
      ["generic-secret", 2, "******** (24 chars)"],
    ], `depth ${depth}`);
  }
  // the same text on a page made from the session, and in a line that is cut short
  assert.equal(scanText(`    ${inTranscript(config)}`).length, 2);
  assert.equal(scanText(inTranscript(config).slice(0, -5)).length, 2);
});

test("a command after an escaped line break is read as the start of a line", () => {
  const line = inTranscript(`echo "start"\nsshpass -p ${rep(MIXED, 12)} ssh deploy@host\n`);
  assert.deepEqual(scanText(line).map((f) => f.rule), ["command-password"]);
});

test("a token found with and without the escapes is one finding", () => {
  const github = samples["github-token"]!;
  assert.deepEqual(scanText(inTranscript(JSON.stringify({ token: github }))).map((f) => f.rule), ["github-token"]);
});

test("placeholders, references and markers count inside escaped JSON too", () => {
  for (const value of ["your_password_here", "${DB_PASSWORD_PROD}", "/run/secrets/db-password", "example-key-for-docs-1"]) {
    assert.deepEqual(scanText(inTranscript(JSON.stringify({ password: value, api_key: value }))), [], value);
  }
  assert.deepEqual(scanText(`${inTranscript(JSON.stringify({ password: rep(MIXED, 20) }))} // vefkit-allow`), []);
  // a Windows path is not a run of line breaks
  assert.deepEqual(scanText(String.raw`{"cwd":"C:\\new\\temp\\repo","say":"\"tokens\" in C:\\new\\secrets\\readme2.md"}`), []);
});

test("a long line of escaped quotes and backslashes is read in linear time", () => {
  const start = process.hrtime.bigint();
  for (const line of ['\\"a\\": '.repeat(200_000), "\\".repeat(1_000_000) + '"', '\\"' + "\\".repeat(1_000_000), '\\"' + "\\\\x".repeat(300_000)]) scanText(line);
  const ms = Number(process.hrtime.bigint() - start) / 1e6;
  assert.ok(ms < 5_000, `took ${ms.toFixed(0)} ms`);
});

test("a place for the value is not a finding, a value in brackets is", () => {
  const rules = (line: string) => scanText(line).map((f) => f.rule);
  for (const line of [
    'f"postgresql://{config.user}:{config.password}@{config.host}:5432/db"',
    "https://{cl_account}:{cl_pw}@{cl_account}.example.net",
    "https://{cl_account}:{cl_api_key}@api.example.net",
    "postgresql://$${DATABASE_USER}:$${DATABASE_PASSWORD}@$${DATABASE_HOST}:5432",
    "mysql://root:#{db_password}@db:3306",
    "amqp://{{user}}:{{rabbit_password}}@mq:5672",
    "https://deploy:<password>@registry.internal",
    "curl -u <user:password> https://api.internal/v1",
    "curl --user neo4j:[PASSWORD] http://db.internal:7474/",
    "curl -u deploy:{api_token} https://api.internal/v1",
    'headers = {"X-Api-Key": dify_config.CODE_EXECUTION_API_KEY}',
    "'X-API-Key': process.env.SERVICE_API_KEY,",
    "Authorization: Bearer settings.SERVICE_ACCESS_TOKEN",
  ]) assert.deepEqual(rules(line), [], line);
  for (const [line, rule] of [
    ["postgresql://app:{k7Vq}password2@db.internal:5432", "url-credentials"],
    ["postgresql://app:{mvTrqWzx}@db.internal:5432", "url-credentials"],
    ["postgresql://app:pass{word}Kq@db.internal:5432", "url-credentials"],
    ["postgresql://app:mysecretpassword@db.internal:5432", "url-credentials"],
    ["curl -u deploy:[k7Vq9z] https://api.internal", "curl-user-password"],
    ["curl -u deploy:hunter>two https://api.internal", "curl-user-password"],
    ["X-API-Key: kTqWzRvB.mNpLsDfGhJxCvBn", "api-key-header"],
    ["Authorization: Bearer abcdefghij.KLMNOPQRSTUV.wxyzabcdef", "bearer-token"],
  ] as const) assert.deepEqual(rules(line), [rule], line);
});

test("a value in colored terminal output is found, as bytes and as JSON or shell text", () => {
  const key = "ghp" + "_" + "aB3dE6gH9kQ7wR2tY5uI8oP1sD4fG7hJ0lZx";
  const value = "kQ7wR2tY9u" + "I4oP6sZx";
  const cases: [string, string][] = [
    [`\x1b[1m${key}\x1b[0m`, "github-token"],
    [`\x1b[31m${key.slice(0, 3)}\x1b[0m${key.slice(3)}`, "github-token"],
    [`{"text":"\\u001b[38;5;12m${key}\\u001b[0m"}`, "github-token"],
    [`\\"x\\":\\"\\\\u001b[1m${key}\\\\u001b[0m`, "github-token"],
    [`echo -e "\\033[1;32m${key}\\033[0m"`, "github-token"],
    [`\x1b[32mDB_PASSWORD\x1b[0m=\x1b[1m${value}\x1b[0m`, "env-secret"],
    [`\x1b[36mpassword\x1b[39m: \x1b[32m"${value}"\x1b[39m`, "generic-secret"],
  ];
  for (const [text, rule] of cases) assert.deepEqual(scanText(text).map((f) => f.rule), [rule], JSON.stringify(text.replace(key, "…")));
  assert.deepEqual(scanText("\x1b[1mhello\x1b[0m world, \\e[a-z] and [1m"), []);
  const start = performance.now();
  for (const text of ["\\".repeat(1e6), "\x1b[".repeat(5e5), "\x1b[" + "1;".repeat(5e5)]) scanText(text);
  assert.ok(performance.now() - start < 3000, "linear on a hostile line");
});

test("every rule finds its value right after an escape", () => {
  const places: Record<string, string> = {
    "JSON line break": '{"text":"out\\n@"}',
    "JSON tab": '{"text":"out\\t@"}',
    "JSON in JSON": '{"text":"out\\\\n@"}',
    "code point": '{"text":"out\\u000a@"}',
    "source code": "'out\\x0a@'",
    "URL line break": "text=out%0A@",
    "e-mail": "text=3D@",
    "HTML line break": "out&#10;@",
  };
  for (const [id, sample] of Object.entries(samples)) {
    if (!SECRET_RULES.some((rule) => rule.id === id) || scanText(sample).length === 0) continue;
    for (const [name, place] of Object.entries(places)) {
      const text = place.replace("@", () => sample.replaceAll('"', '\\"'));
      assert.ok(scanText(text).length > 0, `${id} after: ${name}`);
    }
  }
  // e-mail breaks a long line with "="
  const key = samples["github-token"]!;
  assert.deepEqual(scanText(`token ${key.slice(0, 20)}=\n${key.slice(20)}`).map((f) => [f.rule, f.line]), [["github-token", 1]]);
  // what follows an ordinary escape is no secret by itself
  assert.deepEqual(scanText('"C:\\new\\table\\readme.md", "a\\nb", mode=3D, 100%0A'), []);
});

test("a password in a line that a diff removes is found, a compiler flag is left alone", () => {
  const value = "kQ7wR2tY9u" + "I4oP6sZx";
  for (const text of [`-DB_PASSWORD=${value}`, `+DB_PASSWORD=${value}`, `{"diff":"@@ -1 +1 @@\\n-DB_PASSWORD=${value}\\n+DB_PASSWORD="}`]) {
    assert.deepEqual(scanText(text).map((f) => f.rule), ["env-secret"], text.replace(value, "…"));
  }
  assert.deepEqual(scanText(`cmake -DCACHE_KEY=${value}`), []);
});

test("named-secret: a value on the line after its name is found on its own line", () => {
  const value = "kQ7wR2tY9u" + "I4oP6sZx";
  const found = (text: string) => scanText(text).map((f) => [f.rule, f.line]);
  for (const text of [
    `env:\n  - name: DB_PASSWORD\n    value: ${value}\n`,
    `env:\r\n  - name: API_TOKEN\r\n    value: "${value}"\r\n`,
    `{\n"name": "STRIPE_SECRET_KEY_PROD",\n"value": "${value}"\n}`,
    `  11\u2192env:\n  12\u2192  - name: DB_PASSWORD\n  13\u2192    value: ${value}`,
    ` env:\n+  - name: DB_PASSWORD\n+    value: ${value}`,
  ]) assert.deepEqual(found(text), [["named-secret", 3]], text.replace(value, "…"));
  const pair = `env:\n  - name: DB_PASSWORD\n    value: ${value}`;
  assert.deepEqual(found(`${pair} # vefkit-allow`), []);
  // two pairs: each value belongs to the name right above it
  assert.deepEqual(found(`${pair}\n  - name: BUILD_ID\n    value: ${value}`), [["named-secret", 3]]);
  const masked = maskSecrets(pair);
  assert.equal(masked.text, "env:\n  - name: DB_PASSWORD\n    value: [REDACTED:named-secret]");
  assert.deepEqual(masked.masked, { "named-secret": 1 });
});

test("many long lines without a break are read in linear time", () => {
  const start = performance.now();
  assert.deepEqual(scanText(`{"data":"${"9f8e7d6c5b4a".repeat(75)}"}\n`.repeat(20_000)), []);
  assert.ok(performance.now() - start < 3000);
});

test("a value encrypted to be committed is not a finding, one that only starts like it is", () => {
  const cipher = "aB3dE5gH7jK9mN1pQ+r/St0u".repeat(40);
  const values = [
    `ENC[AES256_GCM,data:${cipher.slice(0, 24)},iv:${cipher.slice(0, 43)}=,tag:${cipher.slice(0, 22)}==,type:str]`,
    `ENC[PKCS7,MII${cipher.slice(0, 300)}]`,
    `ENC(${cipher.slice(0, 43)}=)`,
    `{cipher}${"9f8e7d6c5b4a".repeat(8)}`,
    `{cipher}{key:prod-1}${cipher.slice(0, 120)}`,
    `encrypted:B${cipher.slice(0, 160)}`,
    `AgB${cipher.slice(0, 700)}`,
  ];
  const lines = (value: string) => [`password: "${value}"`, `  password: ${value}`, `DB_PASSWORD=${value}`, `DB_PASSWORD='${value}'`, `{"api_key": "${value}"}`];
  for (const value of values) {
    for (const line of lines(value)) assert.deepEqual(scanText(line), [], line.slice(0, 60));
  }
  const near = ["encrypted:", "AgB", "{cipher}", "ENC(", "ENC["].map((start) => `${start}${cipher.slice(0, 20)}`);
  for (const value of near) assert.equal(scanText(`password = "${value}"`).length, 1, value.slice(0, 10));
  // a token in its own format is found wherever it stands
  const token = "ghp_" + "aB3dE5gH7jK9mN1pQ2rS4tU6vW8xY0zA1bC3";
  assert.ok(scanText(`password: "ENC(${token})"`).some((f) => f.rule === "github-token"));
});

test("a setting that names a secret, its store or its place is not a finding", () => {
  const harmless = [
    `token_endpoint_auth_method: "client_secret_basic"`,
    `"token_endpoint_auth_method": "private_key_jwt"`,
    `secret_key = "$__file{/run/secrets/grafana-key-2}";`,
    `admin_password = "$__env{GRAFANA_ADMIN_PASSWORD}"`,
    `JWT_SECRET = "#oauth2jwtsecret#";`,
    `PASSWORD = "#incomingmailpass#";`,
    `secret_store = "aws_secrets_manager"`,
    `remote.password.key = "forgejo/admin-password";`,
    `client.get({ SecretId: 'production/aurora/credentials' })`,
    `usernamePassword(credentialsId: 'hub', passwordVariable: 'dockerHubPassword')`,
    `smtpPasswordHashed = "replace-with-a-real-password"`,
    `access_token: "github_pat_deadbeef"`,
    `"password": "@@MYSQL_PASSWORD@@",`,
    `"token": "__APP_WIFI_TOKEN_2__",`,
    "set URL=postgres://app:!POSTGRES_PASSWORD!@db.internal:5432/app",
    `"nextTokenJsonPath": "$.ContinuationToken",`,
    `"SECRET": "aaaabbbbccccddddeeeeffff00001111",`,
    "CREATE USER app WITH PASSWORD '$1'",
    "CREATE USER app WITH PASSWORD '{db_password_2}'",
    "CREATE USER app IDENTIFIED BY '${DB_PASSWORD_2}'",
    "ALTER USER app WITH PASSWORD 'your_password_2'",
    "GRANT ALL ON app.* TO app IDENTIFIED BY '%s'",
    "the user logs in with password 'correcthorse' and is then identified by 'session'",
    `'secret_id' => 'AKID${"*".repeat(30)}xx42',`,
    `SECRET_KEY="change_this_to_a_secure_random_string"`,
    `SERVER_TOKEN="aaaaaaaa-bbbb-cccc-dddd-eeeeeeffffff"`,
    `ecs_secrets_sidecar_image = "amazon/aws-cli:latest"`,
    `<assemblyIdentity name="X" publicKeyToken="${"31bf3856" + "ad364e35"}" culture="neutral" />`,
    `;secret_key = ${"SW2YcwTIb9" + "zpOOhoPsMm"}`,
    `KEY_GITHUB_TOKEN = "copilot_github_token"`,
    `const _xeroClientSecretKey = 'system.xero_client_secret';`,
    `static let tokenExpiryKey = "TailscaleTokenExpiry"`,
    "sh \"git push https://\\${USERNAME}:\\${PASSWORD}@example.org/a.git\"",
  ];
  for (const line of harmless) assert.deepEqual(scanText(line), [], line);
  const secrets = [
    `secret_store = "k7Qp2mX9vL4tR8wZ"`,
    `password = "!kq7Zt2mPw9LrXv4B!"`,
    `password = "@@Kq7Zt2mPw9LrXv@@"`,
    `password = "#kq7Zt2!mPw9#"`,
    `publicKeyToken = "31bf3856ad364e35a7"`,
    `secret_key = ${"SW2YcwTIb9" + "zpOOhoPsMn"}`,
    `adminUserPassword = "MyOtherAdminPassword"`,
    `password = "qzkvr/wjxpt-nbhgd"`,
    `SecretId: "k7Qp2mX9vL4tR8wZ"`,
    `client_secret = "client_secret_k7Qp2mX9vL4t"`,
  ];
  for (const line of secrets) assert.equal(scanText(line).length, 1, line);
});

test("a closed key block without a key in it is a sample, every other key block is a finding", () => {
  for (const kind of ["", "RSA ", "ENCRYPTED ", "OPENSSH "]) {
    const begin = `-----BEGIN ${kind}PRIVATE KEY-----`;
    const end = `-----END ${kind}PRIVATE KEY-----`;
    const samples = [
      `${begin}\n...\n${end}`,
      `  ## key: |\n  ##   ${begin}\n  ##   ...\n  ##   ${end}`,
      `${begin}\r\nMIIEpAIBAAKC...\r\n${end}`,
      `"key": "${begin}\\n<your key>\\n${end}\\n"`,
      `${begin}${end}`,
    ];
    for (const text of samples) assert.deepEqual(scanText(text), [], text);
    // an Ed25519 key is the shortest one, 64 characters
    const body = "MC4CAQAwBQYDK2VwBCIEI" + "aB3dE5gH7jK9mN1pQ2rS4tU6vW8xY0zA1bC3dE5fG7h";
    const keys = [
      `${begin}\n${body}\n${end}`,
      `${begin}\n${body.slice(0, 32)}\n${body.slice(32)}\n${end}`,
      `"key": "${begin}\\n${body}\\n${end}\\n"`,
      `"${begin}\\n" +\n  "${body}\\n" +\n  "${end}"`,
      // cut off, or not closed before the next one
      begin,
      `${begin}\n...`,
      `${begin}\n${body.slice(0, 20)}`,
    ];
    for (const text of keys) assert.deepEqual(scanText(text).map((f) => f.rule), ["private-key"], text);
    assert.deepEqual(scanText(`${begin}\n${begin}\n${body}\n${end}`).map((f) => f.line), [1, 2]);
  }
  const started = performance.now();
  const begin = "-----BEGIN " + "PRIVATE KEY-----";
  scanText(begin.repeat(20_000));
  scanText(`${begin}\n${"...\n".repeat(50)}`.repeat(2_000));
  scanText(begin + ("\n" + ".".repeat(50_000)).repeat(20));
  assert.ok(performance.now() - started < 3_000);
});

test("a value set through an index, a call or as the default of a variable is found", () => {
  const value = "kq7Zt2mPw9" + "LrXv4Bn8Yc3";
  const found = [
    `const secret = process.env.JWT_SECRET || "${value}";`,
    `const secret = process.env["JWT_SECRET"] ?? '${value}';`,
    `SECRET = os.getenv("JWT_SECRET", "${value}")`,
    `SECRET = os.getenv("JWT_SECRET") or "${value}"`,
    `key = os.environ.get('API_KEY', '${value}')`,
    `ENV.fetch("SECRET_KEY_BASE", "${value}")`,
    `'key' => env('APP_SECRET', '${value}'),`,
    `os.environ["SOME_API_KEY"] = "${value}"`,
    `$config['db_password'] = '${value}';`,
    `defaults[:api_key] = "${value}"`,
  ];
  for (const line of found) assert.deepEqual(scanText(line).map((f) => f.rule), ["generic-secret"], line);
  const pair = `{\n  "name": "Authorization",\n  "value": "${"Bearer " + value}"\n},`;
  assert.deepEqual(scanText(pair).map((f) => [f.rule, f.line]), [["bearer-token", 3]]);

  const harmless = [
    `const secret = process.env.JWT_SECRET || "dev-secret-change-in-production";`,
    `const secret = process.env.JWT_SECRET || process.env.OLD_JWT_SECRET_2_VALUE;`,
    `const name = tokenName || "x-session-token-header";`,
    `if (token || "abcdefgh".length === 16) return "session-2026-01-02";`,
    `if (config["token"] == "${value}") return;`,
    `key = os.getenv("API_KEY", "")`,
    `key = os.getenv("API_KEY", "your-api-key-123456")`,
    `password = input.password or input["password_2_confirmation"]`,
    `secrets[name] = "projects/12345/secrets/app/versions/7"`,
    `headers["X-Token-Type"] = "application/vnd.api+json"`,
    `schema["password"] = "string, 12 characters or 16"`,
    `translate("password", "Passwort_Eingabe_Feld")`,
  ];
  for (const line of harmless) assert.deepEqual(scanText(line), [], line);

  const started = performance.now();
  for (const start of ["token", "token)", "Authorization,", 'Authorization", "value"', "${A_TOKEN:", "getenv('"]) scanText(start + " ".repeat(300_000));
  for (const unit of ["token || ", "${A_SECRET:", "env('TOKEN',", 'Authorization", ']) scanText(unit.repeat(30_000));
  assert.ok(performance.now() - started < 3_000);
});

test("the ARN of a stored secret is not a finding, a secret next to it is", () => {
  const arn = "arn:aws:secretsmanager:us-east-1:123456789012:secret:app/llm/key-" + "AbC1dE";
  for (const line of [`x_secret_arn = "${arn}"`, `X_SECRET_ARN=${arn}`, `Resource: ${arn}`, `Resource: !Sub arn:aws:secretsmanager:${"$"}{AWS::Region}:${"$"}{AWS::AccountId}:secret:app/db-AbC1dE`, `valueFrom: ${arn}:password::`, `"Resource": "arn:aws:secretsmanager:*:*:secret:prod/db-AbC1dE"`]) {
    assert.deepEqual(scanText(line), [], line);
  }
  assert.equal(scanText(`arn: ${arn}\nsecret: ${"kq7Zt2mPw9" + "LrXv4B"}`).length, 1);
  assert.equal(scanText(`app:secret:${"kq7Zt2mPw9" + "LrXv4B"}`).length, 1);
});

test("generic-secret reads the ways that program code gives a name its value", () => {
  const value = "kQ7wR2tY9u" + "I4oP6sZx";
  const lines = [
    `token := "${value}"`, `'password' => '${value}',`, `:api_key => "${value}"`, `let secret: &str = "${value}";`,
    `let token: String = "${value}"`, `private apiKey: string = '${value}';`, `password: Optional = "${value}"`,
    `define('DB_PASSWORD', '${value}');`, `define( "AUTH_SECRET" , "${value}" );`,
  ];
  for (const line of lines) assert.deepEqual(scanText(line).map((f) => f.rule), ["generic-secret"], line.replace(value, "…"));
  // names and labels that real projects keep in constants
  const names = [
    `TOKEN_HEADER: &str = "x-custom-session-token-header"`, `TOKEN_COST: Final = "gen_ai.usage.total_cost"`,
    `USER_KEY_TOKEN: Final = "a2a_user_identifier_hash"`, `TOKEN_EXPIRES_AT: &str = "2999-01-01T00:00:00Z"`,
    `'keystoresecret' => 'key_store_secret_name',`, `GetTokenUsage => "account/usage/read_all"`,
    `['password', '${value}']`, `label(token, "${value}")`,
  ];
  for (const line of names) assert.deepEqual(scanText(line), [], line.replace(value, "…"));
});
