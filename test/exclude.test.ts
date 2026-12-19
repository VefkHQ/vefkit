import assert from "node:assert/strict";
import { test } from "node:test";
import { createExcludeMatcher, formatSize, HARD_EXCLUDES, parseSize } from "../src/archive/exclude.js";

const m = createExcludeMatcher();
const excluded = (p: string, dir = false) => m.match(p, dir) !== null;
const protectedEntry = (p: string, dir = false) => m.matchProtected(p, dir) !== null;

test("keeps ordinary notes and code", () => {
  for (const p of ["notes/plan.md", "README.md", "src/index.ts", "session.json", "img/logo.png"]) {
    assert.equal(excluded(p), false, p);
  }
});

test("excludes env files but keeps .env.example", () => {
  assert.ok(excluded(".env"));
  assert.ok(excluded("app/.env.local"));
  assert.ok(excluded(".env.production"));
  assert.equal(excluded(".env.example"), false);
});

test("excludes keys and credential files at any depth", () => {
  for (const p of ["server.pem", "deep/down/private.key", "certs/dev.p12", ".ssh/id_rsa", "id_ed25519.pub", ".npmrc"]) {
    assert.ok(excluded(p), p);
  }
});

test("excludes dependency and build folders, as directories only", () => {
  for (const p of ["node_modules", "web/node_modules", "dist", "app/.next", ".git", "build"]) {
    assert.ok(excluded(p, true), p);
  }
  // a file that happens to be called "build" or "dist" is fine
  assert.equal(excluded("build"), false);
  assert.equal(excluded("docs/dist"), false);
});

test("excludes video, audio and raw transcripts, case-insensitively", () => {
  for (const p of ["clip.mp4", "take/01.MOV", "mix.wav", "ep1.mp3", "voice.m4a", "chat.jsonl", "old/chat.jsonl.gz"]) {
    assert.ok(excluded(p), p);
  }
});

test("HARD_EXCLUDES protects every listed name as a file", () => {
  // one representative per HARD_EXCLUDES entry (in the same order)
  const files = [
    ".git", // a gitfile, not a folder: `gitdir: /path/...`
    ".env",
    "app/.env.local",
    "server.pem",
    "deep/down/private.key",
    "certs/dev.p12",
    "certs/dev.pfx",
    "id_rsa",
    "id_ed25519",
  ];
  assert.equal(files.length, HARD_EXCLUDES.filter((p) => !p.startsWith("!")).length);
  for (const p of files) assert.ok(protectedEntry(p), `${p} must be protected`);
  assert.equal(protectedEntry(".env.example"), false, "the example env file is allowed");
});

test("HARD_EXCLUDES protects matching folders too", () => {
  for (const p of [".git", "checkout/.git", ".env", "certs/cert.pem", "keys/id_rsa"]) {
    assert.ok(protectedEntry(p, true), `${p}/ must be protected`);
  }
  assert.equal(protectedEntry(".env.example", true), false);
});

test("hard excludes win over user re-include patterns", () => {
  const custom = createExcludeMatcher(["!*.pem", "!.git", "!.env.local", "!id_rsa*"]);
  // the user pattern re-includes these in the ordinary matcher...
  assert.equal(custom.match("certs/deploy.pem", false), null);
  assert.equal(custom.match(".git", false), null);
  // ...but the protected matcher still catches them
  assert.equal(custom.matchProtected("certs/deploy.pem", false), "*.pem");
  assert.equal(custom.matchProtected(".git", false), ".git");
  assert.equal(custom.matchProtected("app/.env.local", false), ".env.*");
  assert.equal(custom.matchProtected("id_rsa", false), "id_rsa*");
});

test("protected matching is case-insensitive: .ENV and .GIT stay excluded", () => {
  // both the ordinary and the hard-exclude matchers use case-insensitive globs
  assert.ok(excluded(".ENV"), ".ENV is excluded like .env");
  assert.ok(excluded("app/.ENV.local"), "app/.ENV.local is excluded like .env.local");
  assert.ok(protectedEntry(".ENV"), ".ENV is protected like .env");
  assert.ok(protectedEntry("app/.ENV.local"), "app/.ENV.local is protected like .env.local");
  assert.ok(protectedEntry(".GIT"), "a .GIT gitfile is protected like .git");
  assert.ok(protectedEntry(".GIT", true), "a .GIT folder is protected like .git");
  assert.ok(protectedEntry("checkout/.GIT"), "a nested .GIT is protected too");
});

test("reports which pattern excluded an entry", () => {
  assert.equal(m.match("a/b/chat.jsonl", false), "*.jsonl");
  assert.equal(m.match("node_modules", true), "node_modules/");
});

test("user patterns extend the defaults", () => {
  const custom = createExcludeMatcher(["*.log", "drafts/", "clients/*/contract.pdf", "**/tmp/**"]);
  assert.ok(custom.match("debug.log", false));
  assert.ok(custom.match("x/drafts", true));
  assert.ok(custom.match("clients/acme/contract.pdf", false));
  assert.equal(custom.match("other/acme/contract.pdf", false), null);
  assert.ok(custom.match("a/tmp/b/c.txt", false));
  assert.ok(custom.match(".env", false), "defaults still apply");
});

test("a later ! pattern re-includes", () => {
  const custom = createExcludeMatcher(["!*.jsonl", "secret-*.jsonl"]);
  assert.equal(custom.match("chat.jsonl", false), null);
  assert.ok(custom.match("secret-chat.jsonl", false));
});

test("anchored patterns only match from the source root", () => {
  const custom = createExcludeMatcher(["/scratch/"], []);
  assert.ok(custom.match("scratch", true));
  assert.equal(custom.match("a/scratch", true), null);
});

test("glob special characters are literal", () => {
  const custom = createExcludeMatcher(["notes (old).md", "a+b.txt"], []);
  assert.ok(custom.match("notes (old).md", false));
  assert.ok(custom.match("a+b.txt", false));
  assert.equal(custom.match("aab.txt", false), null);
});

test("parseSize", () => {
  assert.equal(parseSize("10MB"), 10 * 1024 * 1024);
  assert.equal(parseSize("500 kb"), 500 * 1024);
  assert.equal(parseSize("1.5g"), 1.5 * 1024 ** 3);
  assert.equal(parseSize("2048"), 2048);
  assert.equal(parseSize(4096), 4096);
  assert.throws(() => parseSize("ten"));
  assert.throws(() => parseSize("10 parsecs"));
  assert.throws(() => parseSize(0));
});

test("formatSize", () => {
  assert.equal(formatSize(512), "512 B");
  assert.equal(formatSize(10 * 1024 * 1024), "10.0 MB");
});
