import assert from "node:assert/strict";
import { test } from "node:test";
import { createExcludeMatcher, formatSize, parseSize } from "../src/archive/exclude.js";

const m = createExcludeMatcher();
const excluded = (p: string, dir = false) => m.match(p, dir) !== null;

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
