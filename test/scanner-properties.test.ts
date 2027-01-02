import assert from "node:assert/strict";
import { test } from "node:test";
import { SECRET_RULES, scanBuffer, scanText } from "../src/archive/secrets.js";
import { makeRng, rngInt, rngPick, runProperty, type Rng } from "./helpers/property.js";

/**
 * Property tests for the secret scanner. Every property runs 500 seeded cases
 * through runProperty, which prints the seed and a shrunken input on failure.
 * Replay one case with VEFKIT_PROPERTY_SEED=<seed> npm test.
 *
 * Fixtures are assembled at runtime so this file never contains a string that
 * looks like a real credential to GitHub's push protection (see CONTRIBUTING).
 */

const CASES = 500;
const MASTER = {
  noCrash: 0x87_0001,
  lineNumbers: 0x87_0002,
  idempotence: 0x87_0003,
  embedding: 0x87_0004,
  redaction: 0x87_0005,
} as const;
const LONG_LINE = 60_000;

const rep = (chars: string, n: number) => chars.repeat(Math.ceil(n / chars.length)).slice(0, n);
const MIXED = "aB3dE5gH7jK9mN1pQ";

interface Sample {
  rule: string;
  /** the value the scanner captures and redacts */
  secret: string;
  /** text that contains the secret exactly once */
  text: string;
}

function buildSamples(): Record<string, Sample> {
  const urlPassword = rep(MIXED, 16);
  const genericValue = rep(MIXED, 24);
  const azureKey = rep(MIXED + "+/", 86) + "==";
  const discordToken = rep(MIXED + "_-", 68);
  const curlPassword = rep(MIXED, 18);
  const bearer = rep(MIXED + "._~", 40);
  const basic = Buffer.from("admin:" + rep(MIXED, 18)).toString("base64");
  const awsSecret = rep("wJalrXUtnFEMI/K7MDENG+bPxRfiCY", 40);
  const raw: Record<string, { text: string; secret?: string }> = {
    "private-key": { text: `-----BEGIN ${"RSA"} PRIVATE KEY-----` },
    "aws-access-key": { text: "AKIA" + rep("Q7ZX2M4N", 16) },
    "github-token": { text: "ghp" + "_" + rep(MIXED, 36) },
    "gitlab-token": { text: "glp" + "at-" + rep(MIXED + "_-", 20) },
    "aws-secret-key": { text: "aws_secret_" + "access_key = " + awsSecret, secret: awsSecret },
    "anthropic-key": { text: "sk-" + "ant-" + "api03-" + rep(MIXED, 40) },
    "openai-key": { text: "sk-" + "proj-" + rep(MIXED, 40) },
    "google-api-key": { text: "AIza" + rep(MIXED, 35) },
    "slack-token": { text: "xox" + "b-" + "1234567890-" + rep(MIXED, 20) },
    "slack-webhook": {
      text:
        "https:" + "//" + "hooks" + ".slack.com" + "/services/" + "T" + rep(MIXED, 12) +
        "/B" + rep(MIXED, 12) + "/" + rep(MIXED, 12),
    },
    "stripe-key": { text: "sk_" + "live_" + rep(MIXED, 24) },
    "webhook-secret": { text: "whs" + "ec_" + rep(MIXED, 32) },
    "cloudflare-token": { text: "cfut_" + rep(MIXED, 40) },
    "npm-token": { text: "npm" + "_" + rep(MIXED, 36) },
    "notion-token": { text: "ntn" + "_" + rep("0123456789", 11) + rep(MIXED, 35) },
    "vault-token": { text: "hv" + "s." + rep(MIXED, 24) },
    "tailscale-key": { text: "tskey-" + "auth-" + rep("k123456CNTRL", 12) + "-" + rep(MIXED, 20) },
    "supabase-secret-key": { text: "sb_" + "secret_" + rep(MIXED + "_-", 24) },
    "shopify-token": { text: "shp" + "at_" + rep(MIXED, 24) },
    "crates-io-token": { text: "ci" + "o" + rep(MIXED, 32) },
    "pypi-token": { text: "pypi" + "-" + rep(MIXED, 85) },
    "azure-storage-key": { text: "AccountName=myaccount;" + "Account" + "Key=" + azureKey, secret: azureKey },
    "age-secret-key": { text: "AGE-" + "SECRET-KEY-1" + rep("QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L", 58) },
    "twilio-key": { text: "S" + "K" + rep("a1b2c3d4e5f6", 32) },
    "telegram-bot-token": { text: "123456789" + ":" + rep(MIXED + "_-", 35) },
    "discord-webhook": {
      text: "https://" + "discord.com" + "/api/webhooks/" + "123456789012345678/" + discordToken,
      secret: discordToken,
    },
    "openrouter-key": { text: "sk-" + "or-v1-" + rep("0a1b2c3d4e5f6789", 64) },
    "replicate-token": { text: "r8" + "_" + rep(MIXED, 37) },
    "huggingface-token": { text: "hf" + "_" + rep(MIXED, 34) },
    "sendgrid-key": { text: "SG" + "." + rep(MIXED + "_-", 22) + "." + rep(MIXED + "_-", 43) },
    "groq-key": { text: "gsk" + "_" + rep(MIXED, 52) },
    "grafana-token": { text: "glsa" + "_" + rep(MIXED, 32) + "_" + "0a1b2c3d" },
    "rubygems-key": { text: "rubygems" + "_" + rep("0a1b2c3d4e5f6789", 48) },
    "doppler-token": { text: "dp" + ".st." + "prod." + rep(MIXED, 40) },
    "digitalocean-token": { text: "dop_v1_" + rep("0a1b2c3d4e5f6789", 64) },
    "sentry-token": { text: "sntry" + "s_" + rep(MIXED + "+/", 150) + "=_" + rep(MIXED + "+/", 43) },
    "curl-user-password": { text: "curl -u " + "admin:" + curlPassword + " https://api.internal/v1", secret: curlPassword },
    "bearer-token": { text: "Authorization: " + "Bearer " + bearer, secret: bearer },
    "basic-auth-header": { text: "Authorization: " + "Basic " + basic, secret: basic },
    "url-query-secret": { text: "https://api.internal/v1/jobs?api_key=" + bearer, secret: bearer },
    "api-key-header": { text: "X-API-Key: " + bearer, secret: bearer },
    "command-password": { text: "sshpass -p " + curlPassword + " ssh deploy@host", secret: curlPassword },
    jwt: { text: "eyJ" + rep(MIXED, 20) + "." + "eyJ" + rep(MIXED, 30) + "." + rep(MIXED, 30) },
    "url-credentials": {
      text: "postgres" + "://" + "admin:" + urlPassword + "@" + "db.internal:5432/app",
      secret: urlPassword,
    },
    "generic-secret": { text: `const apiKey = "${genericValue}";`, secret: genericValue },
    "named-secret": { text: `<add key="DbPassword" value="${genericValue}" />`, secret: genericValue },
    "code-secret": { text: `$db = new PDO($dsn, $user, '${genericValue}');`, secret: genericValue },
    "connection-password": { text: `Server=db;User Id=sa;Password=${genericValue};`, secret: genericValue },
    "config-secret": { text: `password: ${genericValue}`, secret: genericValue },
    "env-secret": { text: `APP_TOKEN=${genericValue}`, secret: genericValue },
  };
  const out: Record<string, Sample> = {};
  for (const [rule, { text, secret }] of Object.entries(raw)) {
    out[rule] = { rule, text, secret: secret ?? text };
  }
  return out;
}

const samples = buildSamples();
const sampleList = Object.values(samples);

// Random printable text built only from words that contain no rule keyword and
// no syntax a rule can match (no ":", "=", quotes, "/", "@", "_" or "-").
const SAFE_WORDS = [
  "lorem", "ipsum", "dolor", "coffee", "river", "stone", "quiet", "shadow", "buffer", "canvas",
  "meadow", "candle", "pencil", "window", "garden", "silver", "velvet", "harbor", "marble", "lantern",
] as const;

function filler(r: Rng, words: number): string {
  const picked: string[] = [];
  for (let i = 0; i < words; i++) picked.push(rngPick(r, SAFE_WORDS));
  return picked.join(" ");
}

const FRAGMENTS = [
  "AKIA", "ghp_", "sk-", "apiKey = ", "vefkit-allow", "-----BEGIN RSA PRIVATE KEY-----",
  "secret", "token", "=", '"', "'", "xoxb-", "\r\n", "\n", "\r", "\0",
] as const;

const LONG_CHARS = ["a", "b", "-", " ", "3", "\u00e9", "\ud800", "\udc00", "\0"] as const;

function randomString(r: Rng, length: number): string {
  const parts: string[] = [];
  let n = 0;
  while (n < length) {
    const kind = rngInt(r, 0, 6);
    let piece: string;
    if (kind === 0) piece = String.fromCharCode(rngInt(r, 0x20, 0x7e));
    else if (kind === 1) piece = String.fromCharCode(rngInt(r, 0, 0x1f));
    else if (kind === 2) piece = String.fromCharCode(rngInt(r, 0xd800, 0xdfff));
    else piece = rngPick(r, FRAGMENTS);
    parts.push(piece);
    n += piece.length;
  }
  return parts.join("");
}

function longLine(r: Rng): string {
  return rngPick(r, LONG_CHARS).repeat(LONG_LINE);
}

function randomBytes(r: Rng, length: number): Uint8Array {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = rngInt(r, 0, 255);
  const bom = r();
  if (length >= 2 && bom < 0.12) {
    out[0] = 0xff;
    out[1] = 0xfe;
  } else if (length >= 2 && bom < 0.24) {
    out[0] = 0xfe;
    out[1] = 0xff;
  }
  if (length > 0 && r() < 0.5) out[rngInt(r, 0, length - 1)] = 0;
  return out;
}

function short(value: string): string {
  const escaped = JSON.stringify(value);
  return escaped.length > 180 ? `${escaped.slice(0, 180)}… (${value.length} chars)` : escaped;
}

// 1. No crash ---------------------------------------------------------------

interface CrashInput {
  text: string;
  bytes: Uint8Array;
  long: boolean;
}

test("property: scanText and scanBuffer never throw on random input", () => {
  runProperty<CrashInput>({
    name: "no-crash",
    masterSeed: MASTER.noCrash,
    count: CASES,
    sizes: [0, 1, 2, 4, 8, 16, 32, 64, LONG_LINE],
    generate(r, size) {
      if (size === LONG_LINE) return { text: longLine(r), bytes: randomBytes(r, 64), long: true };
      if (size === undefined && r() < 1 / 16) {
        return { text: longLine(r), bytes: randomBytes(r, rngInt(r, 0, 2048)), long: true };
      }
      const length = size ?? rngInt(r, 0, 2048);
      return {
        text: randomString(r, length),
        bytes: randomBytes(r, size === undefined ? rngInt(r, 0, 2048) : size),
        long: false,
      };
    },
    verify(input) {
      assert.doesNotThrow(() => scanText(input.text), "scanText threw");
      assert.doesNotThrow(() => scanBuffer(input.bytes), "scanBuffer threw");
    },
    describe(input) {
      const hex = Buffer.from(input.bytes.subarray(0, 40)).toString("hex");
      return `text=${short(input.text)} bytes=${hex}${input.bytes.length > 40 ? "…" : ""} long=${input.long}`;
    },
  });
});

// 2. Line numbers ------------------------------------------------------------

interface LineInput {
  sample: Sample;
  n: number;
}

const EOL_STYLES = ["\n", "\r", "\r\n"] as const;

test("property: N newlines before a secret move its line by exactly N", () => {
  runProperty<LineInput>({
    name: "line-numbers",
    masterSeed: MASTER.lineNumbers,
    count: CASES,
    sizes: [0, 1, 2, 3, 5, 10, 20, 40],
    generate: (r, size) => ({ sample: rngPick(r, sampleList), n: size ?? rngInt(r, 0, 40) }),
    verify(input) {
      const base = scanText(input.sample.text);
      assert.equal(base.length, 1, `baseline finding for ${input.sample.rule}: ${JSON.stringify(base)}`);
      for (const eol of EOL_STYLES) {
        const found = scanText(eol.repeat(input.n) + input.sample.text);
        assert.equal(found.length, 1, `${input.sample.rule} n=${input.n} eol=${short(eol)}: ${JSON.stringify(found)}`);
        assert.equal(found[0]!.rule, input.sample.rule);
        assert.equal(found[0]!.line, base[0]!.line + input.n, `${input.sample.rule} n=${input.n} eol=${short(eol)}`);
      }
    },
    describe: (input) => `${input.sample.rule} n=${input.n}`,
  });
});

// 3. Idempotence -------------------------------------------------------------

interface IdemInput {
  text: string;
  bytes: Uint8Array;
}

test("property: scanning the same input twice gives identical findings", () => {
  runProperty<IdemInput>({
    name: "idempotence",
    masterSeed: MASTER.idempotence,
    count: CASES,
    sizes: [0, 1, 2, 4, 8, 16, 32, 64, 128],
    generate(r, size) {
      const length = size ?? rngInt(r, 0, 1024);
      const text = randomString(r, length);
      const sample = rngPick(r, sampleList);
      const withSecret = r() < 0.5;
      return {
        text: withSecret ? `${text}\n${filler(r, 2)} ${sample.text} ${filler(r, 2)}` : text,
        bytes: randomBytes(r, size === undefined ? rngInt(r, 0, 512) : Math.min(size, 512)),
      };
    },
    verify(input) {
      assert.deepEqual(scanText(input.text), scanText(input.text), "scanText is not idempotent");
      assert.deepEqual(scanBuffer(input.bytes), scanBuffer(input.bytes), "scanBuffer is not idempotent");
    },
    describe: (input) => `text=${short(input.text)} bytes=${Buffer.from(input.bytes.subarray(0, 40)).toString("hex")}`,
  });
});

// 4. Embedding ---------------------------------------------------------------

interface EmbedInput {
  sample: Sample;
  left: string;
  right: string;
  text: string;
}

function embedGenerate(r: Rng, size: number | undefined): EmbedInput {
  const sample = rngPick(r, sampleList);
  const words = size ?? rngInt(r, 0, 8);
  const left = filler(r, words);
  const right = filler(r, words);
  return { sample, left, right, text: `${left} ${sample.text} ${right}`.trim() };
}

test("property: a sample from every rule is found once inside harmless text", () => {
  runProperty<EmbedInput>({
    name: "embedding",
    masterSeed: MASTER.embedding,
    count: CASES,
    sizes: [0, 1, 2, 4, 8],
    generate: embedGenerate,
    verify(input) {
      assert.deepEqual(scanText(`${input.left} ${input.right}`), [], "surrounding text produced a finding");
      const found = scanText(input.text);
      assert.equal(found.length, 1, `expected one finding for ${input.sample.rule}, got ${JSON.stringify(found)}`);
      assert.equal(found[0]!.rule, input.sample.rule);
    },
    describe: (input) => `rule=${input.sample.rule} text=${short(input.text)}`,
  });
});

test("embedding samples cover every rule in SECRET_RULES", () => {
  assert.deepEqual(
    Object.keys(samples).sort(),
    SECRET_RULES.map((rule) => rule.id).sort(),
  );
  const r = makeRng(0x5eed);
  for (const sample of sampleList) {
    const text = `${filler(r, 3)} ${sample.text} ${filler(r, 3)}`;
    assert.deepEqual(scanText(text).map((f) => f.rule), [sample.rule], sample.rule);
  }
});

// 5. Redaction ---------------------------------------------------------------

interface RedactInput {
  sample: Sample;
  text: string;
}

test("property: a preview never contains more than the allowed secret prefix", () => {
  runProperty<RedactInput>({
    name: "redaction",
    masterSeed: MASTER.redaction,
    count: CASES,
    sizes: [0, 1, 2, 4, 8],
    generate(r, size) {
      const sample = rngPick(r, sampleList);
      const words = size ?? rngInt(r, 0, 8);
      return { sample, text: `${filler(r, words)} ${sample.text} ${filler(r, words)}`.trim() };
    },
    verify(input) {
      const found = scanText(input.text);
      assert.equal(found.length, 1, `expected one finding for ${input.sample.rule}, got ${JSON.stringify(found)}`);
      assert.equal(found[0]!.rule, input.sample.rule);
      const secret = input.sample.secret;
      const preview = found[0]!.preview;
      const rule = SECRET_RULES.find((r) => r.id === input.sample.rule);
      const allowed = rule?.previewPrefix && secret.startsWith(rule.previewPrefix) ? rule.previewPrefix.length : 0;
      const suffix = /\*{8} \(\d+ chars\)$/;
      assert.match(preview, suffix, `preview has no redaction suffix: ${preview}`);
      // The part before the stars is everything the preview reveals. It must
      // be a prefix of the secret and no longer than the allowed head, so a
      // repeated secret cannot be mistaken for a leak further along its text.
      const revealed = preview.replace(suffix, "");
      assert.ok(secret.startsWith(revealed), `preview reveals something other than a secret prefix: ${preview}`);
      assert.ok(revealed.length <= allowed, `preview reveals ${revealed.length} chars, allowed ${allowed}: ${preview}`);
    },
    describe: (input) => `rule=${input.sample.rule} secretLen=${input.sample.secret.length}`,
  });
});
