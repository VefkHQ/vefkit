import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { runArchive } from "../src/archive/run.js";
import { archiveCommand } from "../src/commands/archive.js";
import { indexCommand } from "../src/commands/catalog.js";
import { commands } from "../src/commands/index.js";
import { parseArchiveConfig } from "../src/config.js";

Object.assign(process.env, {
  GIT_AUTHOR_NAME: "vefkit test", GIT_AUTHOR_EMAIL: "test@vefkit.invalid",
  GIT_COMMITTER_NAME: "vefkit test", GIT_COMMITTER_EMAIL: "test@vefkit.invalid",
  GIT_CONFIG_GLOBAL: path.join(tmpdir(), "vefkit-no-global-gitconfig"), GIT_CONFIG_NOSYSTEM: "1",
});

const token = "ghp" + "_" + "aB3dE5gH7jK9mN1pQ".repeat(3).slice(0, 36);

function setup(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), "vefkit-index-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "archive");
  const output = path.join(repo, "INDEX.md");
  const page = () => readFileSync(output, "utf8");
  const write = (rel: string, content: string | Buffer) => {
    const file = path.join(root, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
    return file;
  };
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  git("init", "-q");
  const archive = { repo, sources: [
    { from: "source", to: "work/design", area: "art" },
    { from: "other", to: "notes" },
  ] };
  write("custom.json", JSON.stringify({ archive }));
  const config = parseArchiveConfig(archive, root);
  const lines: string[] = [];
  const log = (line: string) => lines.push(line);
  const index = (...args: string[]) => indexCommand.run({ cwd: root, argv: ["-c", "custom.json", ...args], log });
  return { root, repo, output, page, write, git, config, log, lines, index };
}

test("session pages are listed by title, and a value in the title of an old page is masked", async (t) => {
  const { write, index, page } = setup(t);
  const session = (title: string, prompt: string) =>
    `<!-- vefkit:codex-session -->\n# Codex session\n\nUndated\n\n${title && `## Title\n\n    ${title}\n\n`}## User\n\n    ${prompt}\n`;
  write("archive/notes/p/a.session.md", session("Green fence", "Hello"));
  write("archive/notes/p/b.session.md", session("", "Paint the [fence]").replaceAll("\n", "\r\n"));
  write("archive/notes/p/c.session.md", session("", `Use ${token} for it`));
  write("archive/notes/p/INDEX.md", "<!-- vefkit:codex-index -->\n# Codex sessions\n\n");
  assert.equal(await index(), 0);
  for (const [title, file] of [["Green fence", "a.session"], ["Paint the &#91;fence&#93;", "b.session"], ["Codex sessions: p", "INDEX"]]) {
    assert.ok(page().includes(`[${title}](./notes/p/${file}.md)`), page());
  }
  assert.match(page(), /\[Use &#91;REDACTED:github-token&#93; for it\]/);
  assert.ok(!page().includes(token));
});

test("index walks targets only, previews counts, and preserves an unchanged page", async (t) => {
  const { repo, output, write, lines, index, page, git } = setup(t);
  assert.ok(commands.includes(indexCommand));
  write("source/outside.md", "# Never show this");
  write("archive/outside.md", "# Keep out");
  write("archive/work/design/folder/a #1 (résumé)%.md", "Intro\n\n## My logo ###\n");
  write("archive/notes/file.bin", Buffer.from([0, 10, 35, 32, 120]));
  const fallback = write("archive/notes/quick.txt", "plain");
  utimesSync(fallback, 946684800, 946684800);
  assert.equal(await index("--dry-run"), 0);
  assert.match(lines.join("\n"), /art: 1 entry.*notes: 2 entries/s);
  assert.ok(!existsSync(output));
  assert.equal(await index(), 0);
  const first = page();
  assert.match(first, /## art\n\n- .*\[My logo\]/);
  assert.ok(first.includes("a%20%231%20%28r%C3%A9sum%C3%A9%29%25.md"));
  assert.ok(first.includes("2000-01-01 [quick](./notes/quick.txt)"));
  assert.ok(first.includes("[file.bin](./notes/file.bin)"));
  assert.doesNotMatch(first, /Keep out|Never show/);
  const links = [...first.matchAll(/\]\((\.\/[^)]+)\)/g)];
  assert.equal(links.length, 3);
  for (const [, link] of links) assert.ok(existsSync(path.join(repo, decodeURIComponent(link!))));
  assert.equal(git("ls-files"), "");
  utimesSync(output, 1, 1);
  await index();
  assert.equal(page(), first);
  assert.equal(statSync(output).mtimeMs, 1000);
  write("archive/notes/third.md", "# Another");
  await index();
  assert.equal(page().replace(/^- .*\[Another\].*\n/m, ""), first);
});

test("index uses the first addition, even across edits, removal and re-addition", async (t) => {
  const { write, index, page, git } = setup(t);
  const commit = (day: number) => {
    git("add", "notes");
    git("commit", "-qm", "snapshot", "--date", `2023-02-0${day}T11:00:00Z`);
  };
  write("archive/notes/a.md", "# Initial");
  commit(1);
  write("archive/notes/b.md", "# Newer");
  write("archive/notes/c.md", "# Same day");
  commit(2);
  git("rm", "-q", "notes/a.md");
  commit(3);
  write("archive/notes/a.md", "# Restored");
  write("archive/notes/b.md", "# Edited");
  commit(4);
  await index();
  assert.deepEqual(page().split("\n").filter((l) => l.startsWith("- ")), [
    "- 2023-02-02 [Edited](./notes/b.md)",
    "- 2023-02-02 [Same day](./notes/c.md)",
    "- 2023-02-01 [Restored](./notes/a.md)",
  ]);
});

test("index escapes headings and file names, skips fenced examples and reads Setext headings", async (t) => {
  const { write, index, page } = setup(t);
  write("archive/notes/escape.md", "~~~md\n# Example\n~~~\n# [x](https://example.org) `ok` <script> & | *bold*");
  write("archive/notes/[file].md", "text");
  write("archive/notes/another.md", "---\ntitle: sample\n---\nReal title\n==========\n");
  write("archive/notes/raw.jsonl", "# Never a title");
  await index();
  assert.doesNotMatch(page(), /\[x\]|<script>|`ok`|\*bold\*|\[file\]|Example|Never a title/);
  assert.ok(page().includes("&#91;x&#93;(https://example.org) &#96;ok&#96; &#60;script&#62;"));
  assert.ok(page().includes("[Real title]"));
  assert.ok(page().includes("[raw.jsonl]"));
});

test("archive --index commits the page and copies together, then stays clean", async (t) => {
  const { root, write, git, output, lines, page, log, index } = setup(t);
  const archive = (...args: string[]) => archiveCommand.run({
    cwd: root, argv: ["-c", "custom.json", "--index", ...args], log,
  });
  const file = write("source/design.md", "# Main idea");
  utimesSync(file, 1, 1);
  write("archive/unrelated.md", "staged separately");
  git("add", "unrelated.md");
  assert.equal(await archive("-n"), 0);
  assert.ok(lines.includes("    art: 1 entry"));
  assert.ok(!existsSync(output));
  assert.equal(await archive(), 0);
  assert.equal(git("ls-tree", "-r", "--name-only", "HEAD"), "INDEX.md\nwork/design/design.md");
  assert.equal(git("diff", "--cached", "--name-only"), "unrelated.md");
  assert.equal(git("log", "-1", "--format=%s"), "art: sync 2 files (+2 ~0 -0)");
  const firstDate = new Date(Number(git("log", "-1", "--format=%at")) * 1000);
  assert.ok(page().includes(firstDate.toISOString().slice(0, 10)));
  const first = page();
  await index();
  assert.equal(page(), first);
  await archive();
  assert.equal(git("rev-list", "--count", "HEAD"), "1");
  // mirror mode deletes nothing when the source has no file at all
  write("source/other.log", "x");
  rmSync(file);
  await archive();
  assert.doesNotMatch(page(), /Main idea/);
  assert.equal(git("show", "HEAD:INDEX.md"), page().trim());
});

test("both commands scan the generated index, even for an allowed input", async (t) => {
  const { config, write, lines, log, index, output, repo, git } = setup(t);
  write("archive/notes/old.md", "# " + token);
  assert.equal(await index(), 1);
  assert.ok(!existsSync(output));
  rmSync(path.join(repo, "notes/old.md"));
  write("source/allowed.md", "# " + token);
  config.allowSecrets = ["*.md"];
  for (const dryRun of [true, false]) {
    const result = runArchive(config, { index: true, dryRun }, log);
    assert.equal(result.status, "blocked");
    assert.equal(result.secrets[0]!.rel, "INDEX.md");
  }
  assert.ok(!existsSync(output));
  assert.ok(!existsSync(path.join(repo, "work")));
  assert.equal(git("ls-files"), "");
  assert.ok(!lines.join("\n").includes(token));
});

test("archive indexes the actual copy and merges targets with the same area", (t) => {
  const { config, log, write, page } = setup(t);
  config.sources[1]!.area = "art";
  write("source/new.md", "# Before");
  write("other/other.md", "# Separate");
  runArchive(config, { index: true, beforeCopy: () => write("source/new.md", "# After") }, log);
  assert.equal(page().match(/## art/g)?.length, 1);
  assert.match(page(), /\[After\]/);
  assert.match(page(), /\[Separate\]/);
  assert.doesNotMatch(page(), /Before/);
});

test("index preserves a hand-written root page and never follows linked targets", async (t) => {
  const { repo, write, index, output, page } = setup(t);
  write("archive/INDEX.md", "mine");
  await assert.rejects(index(), /Refusing to overwrite/);
  assert.equal(page(), "mine");
  rmSync(output);
  write("live/design/file.md", "# Outside");
  symlinkSync(path.resolve(repo, "../live"), path.join(repo, "work"), "junction");
  await assert.rejects(index(), /Expected an archive directory/);
  assert.ok(!existsSync(output));
});

test("archive --index leaves the per-project session index intact", (t) => {
  const { repo, write, config, page, log, git } = setup(t);
  config.sources[0]!.sessions = "markdown";
  write("source/garden/id.jsonl", JSON.stringify({ type: "user", message: { content: "Plant a tree" } }));
  assert.equal(runArchive(config, { index: true }, log).status, "committed");
  const project = readFileSync(path.join(repo, "work/design/garden/INDEX.md"), "utf8");
  assert.ok(project.includes("[Plant a tree](./id.session.md)"));
  assert.ok(page().includes("[Claude Code sessions: garden](./work/design/garden/INDEX.md)"));
  assert.ok(page().includes("[Plant a tree](./work/design/garden/id.session.md)"));
  assert.equal(runArchive(config, { index: true }, log).status, "no-changes");
  assert.equal(git("status", "--porcelain"), "");
});

test("index titles skip HTML comments, stay short and keep no control characters", async (t) => {
  const { write, page, index } = setup(t);
  const long = "word ".repeat(100);
  write("archive/work/design/a.md", "<!--\n# Hidden one\n-->\n# Shown one\n");
  write("archive/work/design/b.md", "<!-- # Hidden two -->\n<!-->\n# Shown two\n");
  write("archive/work/design/c.md", "<!-- never closed\n# Hidden three\n");
  write("archive/work/design/d.md", `# ${long}\n`);
  write("archive/work/design/e.md", `# ${"x".repeat(300)}\n`);
  write("archive/work/design/f.md", "# One\u2028two \u202ethree\u2066\n");
  await index();
  for (const title of ["Shown one", "Shown two", "c", "e", "One two three"]) assert.ok(page().includes(`[${title}](`), title);
  assert.doesNotMatch(page(), /Hidden/);
  assert.match(page(), /\[(?:word ){31}word…\]/);
});

test("a heading that changes after the preview cannot put a secret in the index", (t) => {
  const { config, write, output, log, lines, git } = setup(t);
  write("source/file.md", "# Original");
  const result = runArchive(config, { index: true, beforeCopy: () => write("source/file.md", "# " + token) }, log);
  assert.equal(result.status, "blocked");
  assert.equal(result.secrets[0]!.rel, "INDEX.md");
  assert.ok(!existsSync(output));
  assert.ok(!lines.join("\n").includes(token));
  assert.equal(git("ls-files"), "");
});

test("a CRLF checkout keeps generated pages and indexes unchanged, even after a failed conversion", async t => {
  const { repo, config, write, git, log, index, lines } = setup(t);
  config.sources[0]!.sessions = "markdown";
  const file = "source/garden/id.jsonl";
  const prompt = "Plant café au lait dahlias";
  write(file, JSON.stringify({ type: "user", timestamp: "2026-01-01T00:00:00Z", message: { content: prompt } }));
  git("config", "core.autocrlf", "true");
  const archive = () => runArchive(config, { index: true }, log);
  assert.equal(archive().status, "committed");
  const paths = git("ls-files").split("\n");
  assert.equal(paths.length, 3);
  const snapshot = () => paths.map(rel => readFileSync(path.join(repo, rel), "utf8"));
  const lf = snapshot();
  for (const rel of paths) rmSync(path.join(repo, rel));
  git("checkout-index", "--all");
  const crlf = lf.map(text => text.replaceAll("\n", "\r\n"));
  assert.deepEqual(snapshot(), crlf);

  assert.equal(await index("--dry-run"), 0);
  assert.equal(await index(), 0);
  assert.ok(lines.includes("INDEX.md (unchanged)"));
  assert.equal(archive().status, "no-changes");
  write(file, "{");
  const retained = archive();
  assert.equal(retained.status, "no-changes");
  assert.equal(retained.plans[0]!.modify.length, 0);
  assert.deepEqual(snapshot(), crlf);
  assert.equal(git("status", "--porcelain"), "");

  write(file, JSON.stringify({ type: "user", message: { content: "Plant roses" } }));
  assert.equal(archive().status, "committed");
  assert.ok(snapshot().some(text => text.includes("[Plant roses]")));
});

test("CRLF recognition still requires the complete generated header", async t => {
  const { write, index, config, log } = setup(t);
  write("archive/INDEX.md", "<!-- vefkit:archive-index -->\r\n# My own archive\r\n");
  await assert.rejects(index(), /Refusing to overwrite/);
  config.sources[0]!.sessions = "markdown";
  write("source/id.jsonl", JSON.stringify({ type: "user", message: { content: "Plant roses" } }));
  write("archive/work/design/id.session.md", "<!-- vefkit:muse-session -->\r\n# Muse Code session\r\n\r\n");
  assert.throws(() => runArchive(config, {}, log), /Refusing to overwrite/);
});

test("mirror removes only this reader's generated pages and indexes after CRLF checkout", t => {
  const { repo, config, write, git, log } = setup(t);
  config.sources[0]!.sessions = "markdown";
  const file = write("source/id.jsonl", JSON.stringify({ type: "user", message: { content: "Plant roses" } }));
  assert.equal(runArchive(config, {}, log).status, "committed");
  for (const rel of git("ls-files").split("\n")) {
    const file = path.join(repo, rel);
    writeFileSync(file, readFileSync(file, "utf8").replaceAll("\n", "\r\n"));
  }
  const manual = write("archive/work/design/mine.session.md", "# Journal\r\n");
  write("source/other.txt", "the source is not empty");
  rmSync(file);
  const plan = runArchive(config, { dryRun: true }, log).plans[0]!;
  assert.deepEqual(plan.remove, ["work/design/INDEX.md", "work/design/id.session.md"]);
  assert.equal(readFileSync(manual, "utf8"), "# Journal\r\n");
});

test("two machines sharing an archive keep each other's entries; a deleted file leaves the page", async (t) => {
  const { root, repo, write, page, log } = setup(t);
  write("custom-a.json", JSON.stringify({ archive: { repo, sources: [{ from: "a", to: "notes/a" }] } }));
  write("custom-b.json", JSON.stringify({ archive: { repo, sources: [{ from: "b", to: "notes/b" }] } }));
  const run = (config: string) => indexCommand.run({ cwd: root, argv: ["-c", config], log });
  write("archive/notes/a/one.md", "# One");
  write("archive/notes/b/two.md", "# Two");
  assert.equal(await run("custom-a.json"), 0);
  assert.equal(await run("custom-b.json"), 0);
  const both = page();
  assert.match(both, /\[One\]\(\.\/notes\/a\/one\.md\)/);
  assert.match(both, /\[Two\]\(\.\/notes\/b\/two\.md\)/);
  assert.equal(await run("custom-a.json"), 0);
  assert.equal(page(), both);
  rmSync(path.join(repo, "notes/a/one.md"));
  assert.equal(await run("custom-b.json"), 0);
  assert.doesNotMatch(page(), /\[One\]/);
  assert.match(page(), /\[Two\]/);
});

test("two machines with different areas write the same page; odd kept lines are skipped, not repeated", async (t) => {
  const { root, repo, write, page, log } = setup(t);
  write("custom-z.json", JSON.stringify({
    archive: { repo, sources: [{ from: "z", to: "notes/z", area: "zeta" }], index: { extraFolders: ["old & new"] } },
  }));
  write("custom-al.json", JSON.stringify({ archive: { repo, sources: [{ from: "al", to: "notes/al", area: "alpha" }] } }));
  const run = (config: string) => indexCommand.run({ cwd: root, argv: ["-c", config], log });
  write("archive/notes/z/zed.md", "# Zed");
  write("archive/notes/al/ay.md", "# Ay");
  write("archive/old & new/hand.md", "# Hand");
  assert.equal(await run("custom-z.json"), 0);
  assert.equal(await run("custom-al.json"), 0);
  const once = page();
  assert.ok(once.indexOf("## alpha") < once.indexOf("## zeta"), "sections follow the heading text");
  assert.match(once, /## old &#38; new/);
  assert.equal(await run("custom-z.json"), 0);
  assert.equal(page(), once);
  assert.equal(await run("custom-al.json"), 0);
  assert.equal(page(), once, "a second machine's run does not escape kept headings again");
  // a malformed percent sequence and a line listed twice on the old page
  const zed = /^- .*\[Zed\]\(\.\/notes\/z\/zed\.md\)$/m;
  assert.match(once, zed);
  writeFileSync(path.join(repo, "INDEX.md"), once.replace(zed, (line) =>
    [line, line, "- 2026-01-02 [Bad](./notes/z/%E0%A4%A.md)"].join("\n")));
  assert.equal(await run("custom-al.json"), 0);
  const after = page();
  assert.equal(after.split("[Zed]").length - 1, 1, "a kept line appears once");
  assert.doesNotMatch(after, /\[Bad\]/);
  assert.doesNotMatch(after, /&#38;#38;/);
});

test("a broken line with many encoded brackets in an old INDEX.md does not stall the run", async (t) => {
  const { write, index, page } = setup(t);
  write("archive/notes/x(1).md", "# X");
  assert.equal(await index(), 0);
  write("archive/INDEX.md", page() + `- 2026-12-01 [x](./${"%28".repeat(5000)} )\n`);
  const start = Date.now();
  assert.equal(await index(), 0);
  assert.ok(Date.now() - start < 5000);
  assert.match(page(), /\(\.\/notes\/x%281%29\.md\)/);
});

test("index.extraFolders lists a hand-kept folder, and rejects a folder inside a source target", async (t) => {
  const { root, repo, write, page, log } = setup(t);
  write("custom-x.json", JSON.stringify({
    archive: { repo, sources: [{ from: "a", to: "notes/a" }], index: { extraFolders: ["hand"] } },
  }));
  write("archive/hand/kept.md", "# Kept by hand");
  write("archive/notes/a/one.md", "# One");
  assert.equal(await indexCommand.run({ cwd: root, argv: ["-c", "custom-x.json"], log }), 0);
  assert.match(page(), /## hand\n\n- .*\[Kept by hand\]\(\.\/hand\/kept\.md\)/);
  assert.throws(
    () => parseArchiveConfig({ repo, sources: [{ from: "a", to: "notes" }], index: { extraFolders: ["notes/a"] } }, root),
    /overlaps/,
  );
});
