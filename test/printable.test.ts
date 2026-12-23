import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { archiveCommand } from "../src/commands/archive.js";
import { lintCommand } from "../src/commands/lint.js";
import { scanCommand } from "../src/commands/scan.js";
import type { Command } from "../src/commands/types.js";
import { portable, printable, printablePath } from "../src/printable.js";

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
// Windows cannot create a file whose name holds a line break or ESC.
const skip = process.platform === "win32" ? "these file names cannot exist on Windows" : false;
/** A name that erases its line and then forges a clean result. */
const HOSTILE = "a\x1b[2K\n✓ Secret scan: clean.md";
const SHOWN = "a\\x1b[2K\\n✓ Secret scan: clean.md";

async function run(command: Command, cwd: string, argv: string[]): Promise<{ code: number; lines: string[] }> {
  const lines: string[] = [];
  const code = await command.run({ argv, cwd, log: (line) => lines.push(line) });
  return { code, lines };
}

/** No output line may hold a raw control character, and none may be forged by a name. */
function assertOneLineEach(lines: readonly string[]): void {
  for (const line of lines) {
    assert.ok(!/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029]/.test(line), `raw control character in: ${JSON.stringify(line)}`);
    for (const part of line.split("\n")) assert.ok(!/^✓ Secret scan: clean\.md/.test(part), `forged line: ${JSON.stringify(line)}`);
  }
}

test("printable escapes control characters and keeps everything a person can read", () => {
  assert.equal(printable("a\nb\rc\td"), "a\\nb\\rc\\td");
  assert.equal(printable("\x1b[2K\x07\x00"), "\\x1b[2K\\x07\\x00");
  assert.equal(printable("del\x7f csi\u009b nel\u0085"), "del\\x7f csi\\x9b nel\\x85");
  assert.equal(printable("ls\u2028ps\u2029"), "ls\\u2028ps\\u2029");
  assert.equal(printable("rtl\u202eevil\u2066x\u2069"), "rtl\\u202eevil\\u2066x\\u2069");
  const kept = "notes with spaces/çalışma günlüğü/日本語 🙂 👩🏽‍💻 ✓ — ok.md";
  assert.equal(printable(kept), kept);
  assert.equal(printable(""), "");
});

test("scan prints a hostile file name on one line, with visible escapes", { skip }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vefkit-printable-"));
  writeFileSync(path.join(dir, HOSTILE), `${FAKE_TOKEN}\n`);
  writeFileSync(path.join(dir, `bin\x1b[0m.gz`), Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0xff, 0xff]));
  mkdirSync(path.join(dir, "node_modules"));
  writeFileSync(path.join(dir, "node_modules", "x\ny.js"), "x\n");
  const { code, lines } = await run(scanCommand, dir, ["--verbose"]);
  assert.equal(code, 1);
  assertOneLineEach(lines);
  assert.equal(lines.filter((line) => line.includes("Secret scan: clean.md")).length, 1);
  assert.ok(lines.includes(`  ${SHOWN}`));
  assert.ok(lines.some((line) => line.includes("bin\\x1b[0m.gz")), "the unchecked file is listed with its name escaped");
  assert.ok(lines.some((line) => line.includes("x\\ny.js") || line.includes("node_modules")), lines.join("|"));
});

test("archive --dry-run prints the same name safely in the plan and in the blocked report, and copies it unchanged", { skip }, async () => {
  const root = mkdtempSync(path.join(tmpdir(), "vefkit-printable-archive-"));
  const repo = path.join(root, "archive");
  const notes = path.join(root, "notes");
  mkdirSync(repo);
  mkdirSync(notes);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  writeFileSync(path.join(repo, "vefkit.config.json"), JSON.stringify({ archive: { sources: [{ from: "../notes", to: "notes" }] } }));

  writeFileSync(path.join(notes, HOSTILE), "clean text\n");
  const plan = await run(archiveCommand, repo, ["--dry-run", "--verbose"]);
  assert.equal(plan.code, 0);
  assertOneLineEach(plan.lines);
  assert.ok(plan.lines.includes(`    + notes/${SHOWN}`), plan.lines.join("|"));

  // the file keeps its real name in the archive
  assert.equal((await run(archiveCommand, repo, [])).code, 0);
  assert.ok(existsSync(path.join(repo, "notes", HOSTILE)));

  writeFileSync(path.join(notes, HOSTILE), `${FAKE_TOKEN}\n`);
  const blocked = await run(archiveCommand, repo, ["--dry-run"]);
  assert.equal(blocked.code, 1);
  assertOneLineEach(blocked.lines);
  assert.ok(blocked.lines.includes(`    ~ notes/${SHOWN}`));
  assert.ok(blocked.lines.some((line) => line.startsWith("  ") && line.endsWith(SHOWN) && !line.includes("~")), blocked.lines.join("|"));
});

test("lint prints a hostile folder name on one line", { skip }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vefkit-printable-lint-"));
  const folder = path.join(dir, "x\x1b[2K\ny");
  mkdirSync(folder);
  writeFileSync(path.join(folder, "CLAUDE.md"), "# A\n\nSee @docs/missing.md.\n");
  const { lines } = await run(lintCommand, dir, []);
  assertOneLineEach(lines);
  assert.equal(lines[0], "x\\x1b[2K\\ny/CLAUDE.md");
});

test("portable writes a path with forward slashes on every operating system", () => {
  assert.equal(portable("notes\\sub\\a.md", "\\"), "notes/sub/a.md");
  assert.equal(portable("C:\\Users\\dev\\notes\\a.md", "\\"), "C:/Users/dev/notes/a.md");
  assert.equal(portable("notes/sub/a.md", "\\"), "notes/sub/a.md");
  // where "/" is the separator a backslash is part of a file name and is kept
  assert.equal(portable("odd\\name.md", "/"), "odd\\name.md");
  assert.equal(printablePath("a/b\n.md"), "a/b\\n.md");
});

test("no path in a JSON report holds the platform separator, and a Latin-1 file shows in the summary", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vefkit-portable-"));
  mkdirSync(path.join(dir, "notes", "deep"), { recursive: true });
  writeFileSync(path.join(dir, "notes", "deep", "token.md"), `${FAKE_TOKEN}\n`);
  writeFileSync(path.join(dir, "notes", "deep", "latin1.txt"), Buffer.from("caf\u00e9\n", "latin1"));
  writeFileSync(path.join(dir, "notes", "deep", "broken.gz"), Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0xff, 0xff]));
  mkdirSync(path.join(dir, ".claude", "skills", "demo"), { recursive: true });
  writeFileSync(path.join(dir, ".claude", "skills", "demo", "SKILL.md"), "no frontmatter\n");

  const paths = (value: unknown, key = ""): string[] =>
    Array.isArray(value)
      ? value.flatMap((item) => paths(item, key))
      : value && typeof value === "object"
        ? Object.entries(value).flatMap(([k, v]) => paths(v, k))
        : typeof value === "string" && ["file", "archivePath", "from", "allowed"].includes(key)
          ? [value]
          : [];
  for (const command of [scanCommand, lintCommand]) {
    const { lines } = await run(command, dir, ["--format", "json"]);
    const found = paths(JSON.parse(lines.join("\n")));
    assert.ok(found.length > 0, command.name);
    // on POSIX "\\" is an ordinary character, so only assert where it is the separator
    for (const file of found) assert.ok(path.sep === "/" || !file.includes(path.sep), file);
    assert.ok(found.some((file) => file.includes("/")), found.join(", "));
  }

  const { lines } = await run(scanCommand, dir, []);
  assert.match(lines.join("\n"), /2 files scanned, 2 skipped/);
  assert.ok(lines.some((line) => /not text/.test(line)), lines.join("|"));
});
