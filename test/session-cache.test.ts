import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { runArchive, type ArchiveOptions } from "../src/archive/run.js";
import { SessionCache, SESSION_CACHE_FILE } from "../src/archive/session-cache.js";
import { parseArchiveConfig } from "../src/config.js";

Object.assign(process.env, {
  GIT_AUTHOR_NAME: "vefkit test", GIT_AUTHOR_EMAIL: "test@vefkit.invalid",
  GIT_COMMITTER_NAME: "vefkit test", GIT_COMMITTER_EMAIL: "test@vefkit.invalid",
  GIT_CONFIG_GLOBAL: path.join(tmpdir(), "vefkit-no-global-gitconfig"), GIT_CONFIG_NOSYSTEM: "1",
});

const row = (type: string, text: string) => JSON.stringify({ type, message: { role: type, content: text } }) + "\n";
const HOUR = 3600;
/** Long enough ago to count as settled, and the same each time. */
const LONG_AGO = Math.floor(Date.now() / 1000) - HOUR;

function setup(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), "vefkit-cache-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [repo, src] = [path.join(root, "repo"), path.join(root, "src")];
  mkdirSync(repo);
  mkdirSync(path.join(src, "proj"), { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  const session = path.join(src, "proj", "one.jsonl");
  writeFileSync(session, row("user", "Rename the file") + row("assistant", "Renamed to harbour-4471"));
  utimesSync(session, LONG_AGO, LONG_AGO);
  return {
    repo, session,
    page: path.join(repo, "s", "proj", "one.session.md"),
    saved: path.join(repo, ".git", SESSION_CACHE_FILE),
    run: (source: object = {}, options: ArchiveOptions = {}) =>
      runArchive(parseArchiveConfig({ sources: [{ from: src, to: "s", sessions: "markdown", ...source }] }, repo, root, {}), { quiet: true, ...options }, () => {}),
  };
}

test("a page is made again when its session, the settings, the rules or the page itself changed", (t) => {
  const { session, page, run } = setup(t);
  assert.equal(run().status, "committed");
  const first = readFileSync(page, "utf8");
  assert.equal(run().status, "no-changes");

  // the same size and time as before, another content: the inode change time tells
  writeFileSync(session, row("user", "Rename the file") + row("assistant", "Renamed to harbour-9982"));
  utimesSync(session, LONG_AGO, LONG_AGO);
  assert.equal(run().status, "committed");
  assert.match(readFileSync(page, "utf8"), /harbour-9982/);

  appendFileSync(session, row("user", "And the folder"));
  assert.equal(run().status, "committed");
  assert.match(readFileSync(page, "utf8"), /And the folder/);
  utimesSync(session, LONG_AGO, LONG_AGO);
  assert.equal(run().status, "no-changes");

  // a page that was changed by hand or deleted comes back
  const now = readFileSync(page, "utf8");
  assert.notEqual(now, first);
  writeFileSync(page, now.replace("harbour", "castle"));
  run();
  assert.equal(readFileSync(page, "utf8"), now);
  rmSync(page);
  run();
  assert.equal(readFileSync(page, "utf8"), now);
});

test("a page that is already archived is masked when a new rule or the setting asks for it", (t) => {
  const { page, run } = setup(t);
  const secrets = { disabledRules: [], rules: [{ id: "harbour", description: "Harbour", pattern: "harbour-\\d{4}", flags: "" }] };
  run({ onSecret: "redact" });
  assert.equal(run({ onSecret: "redact" }).status, "no-changes");
  assert.equal(run({ onSecret: "redact" }, { secrets }).status, "committed");
  assert.match(readFileSync(page, "utf8"), /\[REDACTED:harbour\]/);
  // and is back without the rule
  assert.equal(run({ onSecret: "redact" }).status, "committed");
  assert.match(readFileSync(page, "utf8"), /harbour-4471/);
  // the setting alone
  assert.equal(run({}, { secrets }).status, "no-changes");
  assert.equal(run({ onSecret: "redact" }, { secrets }).status, "committed");
  assert.doesNotMatch(readFileSync(page, "utf8"), /harbour-4471/);
});

test("the saved file holds no text of a session, a dry run does not write it, a broken one is ignored", (t) => {
  const { repo, saved, run } = setup(t);
  run({}, { dryRun: true });
  assert.ok(!existsSync(saved));
  run();
  const text = readFileSync(saved, "utf8");
  assert.match(text, /one\.jsonl/);
  assert.doesNotMatch(text, /harbour|Rename/);
  assert.equal(execFileSync("git", ["status", "--porcelain"], { cwd: repo, encoding: "utf8" }), "");
  for (const broken of ["", "{", "null", "[]", '{"maker":1}', text.slice(0, -20), text.replace(/"sources":\{.*/, '"sources":null}'), text.replace(/"pages":\{.*/, '"pages":null}}}'), text.replace(/"masked":\{\}/, '"masked":null')]) {
    writeFileSync(saved, broken);
    assert.equal(run().status, "no-changes", broken.slice(0, 40));
  }
});

test("only a page that would come out the same is taken from the archive", (t) => {
  const { repo, session, page, run } = setup(t);
  run();
  const git = path.join(repo, ".git");
  const task = { file: session, size: 1, format: "claude-code" as const, maxBytes: 1000, redact: false };
  const cache = new SessionCache(git, undefined);
  assert.equal(cache.find("x", task, page), undefined);
  const content = readFileSync(page);
  cache.keep("x", task, { content, masked: { jwt: 2 } });
  cache.save();

  const again = () => new SessionCache(git, undefined);
  assert.deepEqual(again().find("x", task, page), { content, masked: { jwt: 2 } });
  assert.equal(again().find("y", task, page), undefined);
  assert.equal(again().find("x", { ...task, toolResultLines: 3 }, page), undefined);
  assert.equal(again().find("x", { ...task, redact: true }, page), undefined);
  assert.equal(again().find("x", task, page + ".gone"), undefined);
  assert.equal(new SessionCache(git, { disabledRules: ["jwt"], rules: [] }).find("x", task, page), undefined);

  // changed a moment ago: the next change could have the same size and time
  utimesSync(session, new Date(), new Date());
  const fresh = again();
  fresh.find("x", task, page);
  fresh.keep("x", task, { content, masked: {} });
  fresh.save();
  assert.equal(again().find("x", task, page), undefined);
});
