import assert from "node:assert/strict";
import { test } from "node:test";
import { createExcludeMatcher, findProtectedReinclude, formatSize, HARD_EXCLUDES, isProtectedPath, parseSize } from "../src/archive/exclude.js";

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
  for (const p of ["server.pem", "deep/down/private.key", "certs/dev.p12", ".ssh/id_rsa", "id_ed25519.pub"]) {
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
    ".ssh",
    ".env",
    "app/.env.local",
    "server.pem",
    "deep/down/private.key",
    "certs/dev.p12",
    "certs/dev.pfx",
    "certs/app.keystore",
    "id_rsa",
    "id_ed25519",
    ".npmrc",
    ".netrc",
    ".claude/.credentials.json",
    "home/.codex/auth.json",
  ];
  assert.equal(files.length, HARD_EXCLUDES.filter((p) => !p.startsWith("!")).length);
  for (const p of files) assert.ok(protectedEntry(p), `${p} must be protected`);
  assert.equal(protectedEntry(".env.example"), false, "the example env file is allowed");
});

test("HARD_EXCLUDES protects matching folders too", () => {
  for (const p of [
    ".git",
    ".ssh",
    "checkout/.git",
    "checkout/.ssh",
    ".env",
    "certs/cert.pem",
    "keys/id_rsa",
    "certs/app.keystore",
    ".npmrc",
    ".netrc",
  ]) {
    assert.ok(protectedEntry(p, true), `${p}/ must be protected`);
  }
  assert.equal(protectedEntry(".env.example", true), false);
});

test("hard excludes win over user re-include patterns", () => {
  const custom = createExcludeMatcher([
    "!*.pem",
    "!.git",
    "!.ssh",
    "!.env.local",
    "!id_rsa*",
    "!.npmrc",
    "!.netrc",
    "!*.keystore",
  ]);
  // the user pattern re-includes these in the ordinary matcher...
  assert.equal(custom.match("certs/deploy.pem", false), null);
  assert.equal(custom.match(".git", false), null);
  assert.equal(custom.match(".ssh", false), null);
  assert.equal(custom.match(".npmrc", false), null);
  assert.equal(custom.match("certs/app.keystore", false), null);
  // ...but the protected matcher still catches them
  assert.equal(custom.matchProtected("certs/deploy.pem", false), "*.pem");
  assert.equal(custom.matchProtected(".git", false), ".git");
  assert.equal(custom.matchProtected(".ssh", false), ".ssh");
  assert.equal(custom.matchProtected("app/.env.local", false), ".env.*");
  assert.equal(custom.matchProtected("id_rsa", false), "id_rsa*");
  assert.equal(custom.matchProtected(".npmrc", false), ".npmrc");
  assert.equal(custom.matchProtected("app/.netrc", false), ".netrc");
  assert.equal(custom.matchProtected("certs/app.keystore", false), "*.keystore");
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
  assert.ok(protectedEntry(".SSH", true), "a .SSH folder is protected like .ssh");
  assert.ok(protectedEntry("home/.SSH"), "a nested .SSH is protected too");
});

test("Windows trailing dot/space variants are protected like .git", () => {
  // Windows ignores trailing dots and spaces in names: `.git.` and `.git ` are
  // the same folder as `.git`, at the root or at any depth.
  for (const p of [
    ".git.",
    ".git ",
    "checkout/.git.",
    "checkout/.git ",
    "CERT/.GIT.",
    ".ssh.",
    "home/.ssh ",
  ]) {
    assert.ok(protectedEntry(p), `${p} is protected as a file`);
    assert.ok(protectedEntry(p, true), `${p} is protected as a folder`);
  }
  // the ordinary matcher agrees, so verbose output stays consistent
  assert.ok(excluded(".git.", true), "a .git. folder matches the default .git/ pattern");
  assert.ok(excluded(".git ", true));
  const reincluded = createExcludeMatcher(["!.git.", "!.git "]);
  assert.equal(reincluded.match(".git.", true), null, "a Windows variant pattern re-includes the same name");
  // the same normalisation covers the newly protected names
  assert.ok(protectedEntry(".npmrc. "), "a .npmrc with a trailing dot is protected");
  assert.ok(protectedEntry("app/.netrc "), "a .netrc with a trailing space is protected");
  assert.ok(protectedEntry("keys/store.keystore. "), "a keystore with trailing dot/space is protected");
});

test("ordinary patterns are literal; only protected names are normalised", () => {
  const custom = createExcludeMatcher(["notes", "drafts/"], []);
  assert.ok(custom.match("notes", false));
  assert.equal(custom.match("notes.", false), null, "on Linux `notes.` is not `notes`");
  assert.ok(custom.match("drafts", true));
  assert.equal(custom.match("drafts. ", true), null);

  // Windows-style protected names still match the ordinary defaults, so the
  // verbose output agrees with the hard-exclude protection.
  const withDefaults = createExcludeMatcher();
  assert.ok(withDefaults.match(".git.", true));
  assert.ok(withDefaults.match(".git ", true));
});

test("isProtectedPath checks every path component", () => {
  for (const p of ["/home/u/.ssh/keys", "repo/.git/hooks", ".git", "C:\\Users\\me\\.ssh\\keys"]) {
    assert.ok(isProtectedPath(p), p);
  }
  for (const p of ["/home/u/.ssh-keys", "repo/.git-notes", "git/hooks", "/work/project"]) {
    assert.equal(isProtectedPath(p), false, p);
  }
});

test("the moved credential patterns are hard excludes, not ordinary ones", () => {
  // Archive-only protection: scan's folder walk (no hard excludes) still sees
  // these names, while archive's protected matcher always catches them.
  for (const p of [".ssh", "checkout/.ssh", ".npmrc", "app/.netrc", "certs/app.keystore"]) {
    assert.equal(excluded(p), false, `${p} is not in DEFAULT_EXCLUDES`);
    assert.ok(protectedEntry(p), `${p} is in HARD_EXCLUDES`);
  }
});

test("agent login files are protected at any depth, in any case", () => {
  for (const p of [".credentials.json", "a/b/.Credentials.JSON", ".codex/auth.json", "a/.CODEX/Auth.json", ".codex./auth.json "]) {
    assert.ok(protectedEntry(p), p);
  }
  // `auth.json` is an ordinary name outside `.codex`
  for (const p of ["auth.json", "notes/auth.json", "codex/auth.json", ".codex/sub/auth.json"]) {
    assert.equal(protectedEntry(p), false, p);
    assert.equal(excluded(p), false, p);
  }
  // the walked folder itself can be `.codex`
  assert.equal(m.matchProtected("auth.json", false, ".codex"), "**/.codex/auth.json");
  assert.equal(m.match("auth.json", false, ".codex"), "**/.codex/auth.json");
  assert.equal(m.matchProtected("auth.json", false, "web"), null);
});

test("agent login files cannot be re-included", () => {
  const custom = createExcludeMatcher(["!.credentials.json", "!.codex/auth.json", "!**/auth.json"]);
  assert.ok(custom.matchProtected(".credentials.json", false));
  assert.ok(custom.matchProtected(".codex/auth.json", false));
  for (const p of ["!.credentials.json", "!home/.credentials.json", "!.codex/auth.json", "!**/.codex/auth.json"]) {
    assert.equal(findProtectedReinclude([p]), p, p);
  }
  // broad patterns that merely cover them stay valid: protection wins anyway
  assert.equal(findProtectedReinclude(["!*.json", "!**/auth.json"]), null);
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

test("a pattern with many wildcards matches as before and never hangs", () => {
  const hit = (pattern: string, rel: string) => createExcludeMatcher([pattern]).match(rel, false) !== null;
  for (const [pattern, rel, expected] of [
    ["*a*b*c*", "xAxbxCx", true], ["*a*b*c*", "acb", false], ["/*/*/*.md", "a/b/c.md", true], ["/*/*/*.md", "a/b/c/d.md", false],
    ["**/a/**/b/**/c", "a/b/c", true], ["**/a/**/b/**/c", "x/a/y/z/b/c", true], ["**/a/**/b/**/c", "xa/b/c", false],
    ["/a**b**c**", "a/x/b/c/d", true], ["/?*/*?/**/x", "ab/c/x", true], ["/?*/*?/**/x", "/c/x", false], ["/*É*é*s*", "xéyÉsz", true],
  ] as const) assert.equal(hit(pattern, rel), expected, `${pattern} ${rel}`);
  // a name may hold a line break
  assert.ok(hit("drafts/**", "drafts/a\nb.md") && hit("**/drafts/**/old/**", "x\ny/drafts/old/a\nb"));
  const started = performance.now();
  for (const pattern of ["*a*a*a*a*a*a*a*a*b", "?*?*?*?*?*?*b", "**/a/**/a/**/a/**/a/**/b"]) assert.equal(hit(pattern, pattern.includes("/") ? "a/".repeat(120) + "c" : "a".repeat(250)), false);
  assert.ok(performance.now() - started < 5_000);
});
