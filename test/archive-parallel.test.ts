import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { blobSizes, GitError, readBlobs } from "../src/archive/git.js";
import { runArchive, runArchiveParallel, type ArchiveOptions } from "../src/archive/run.js";
import type { SecretsConfig } from "../src/archive/secrets.js";
import { parseArchiveConfig } from "../src/config.js";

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
const TOKEN = "ghp" + "_" + "aB3dE6gH9".repeat(4);
const OTHER = "ghp" + "_" + "zY8xW7vU6".repeat(4);

type Tree = Record<string, string | Buffer>;
const session = (text: string) => `${JSON.stringify({ type: "user", message: { content: text } })}\n`;

const CLEAN: Tree = {
  ...Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`notes/d${i % 5}/n${i}.md`, `# Note ${i}\n${"text\n".repeat(i * 20)}`])),
  "notes/same-1.md": "the same bytes\n",
  "notes/same-2.md": "the same bytes\n",
  "notes/empty.md": "",
  "notes/çay notları.md": "# Çay\n",
  "notes/accepted.md": `token ${TOKEN} vefkit-allow\n`,
  "notes/allowed/key.md": `token ${TOKEN}\n`,
  "notes/picture.bin": Buffer.from([0x89, 0x50, 0, 1, 2, 10, 10, 0]),
  "notes/broken.gz": Buffer.from([0x1f, 0x8b, 8, 0, 0]),
  "notes/log.gz": gzipSync("a\nb\n"),
  "claude/garden/first.jsonl": session("Plant the tulips"),
  // one that is cut off and one without a message: both are skipped with a reason
  "claude/garden/cut.jsonl": session("Water them") + '{"type":"us',
  "claude/garden/empty.jsonl": '{"type":"summary"}\n',
};
const DIRTY: Tree = {
  ...CLEAN,
  "notes/two.md": `a ${TOKEN}\nb ${OTHER}\nticket ACME-1234567890\n`,
  "notes/encoded.md": Buffer.from(`token=${OTHER} and some more text`).toString("base64"),
  "notes/secret.gz": gzipSync(`x\n${TOKEN}\n`),
  // a marker in a transcript accepts nothing, on any thread
  "claude/garden/second.jsonl": session(`the key is ${OTHER} vefkit-allow`),
};

function put(dir: string, tree: Tree): void {
  for (const [rel, content] of Object.entries(tree)) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), content);
  }
}

/** Two equal sets of sources, one for each way of running. */
function pair(tree: Tree, secrets?: SecretsConfig) {
  const root = mkdtempSync(path.join(tmpdir(), "vefkit-archive-parallel-"));
  const sides = ["plain", "threads"].map((name) => {
    const dir = path.join(root, name);
    const repo = path.join(dir, "archive");
    put(dir, tree);
    mkdirSync(repo, { recursive: true });
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    const config = parseArchiveConfig(
      {
        repo,
        sources: [
          { from: path.join(dir, "notes"), to: "notes" },
          { from: path.join(dir, "claude"), to: "sessions", sessions: "markdown" },
        ],
        allowSecrets: ["allowed/**"],
      },
      dir,
    );
    return { dir, repo, config };
  });
  const [plain, threads] = sides as [(typeof sides)[0], (typeof sides)[0]];

  /** Runs both, checks that they agree on everything, and returns the one result. */
  const run = async (options: ArchiveOptions = {}, change?: (dir: string) => void) => {
    const reports: string[] = [];
    const results = [];
    let batches = 0;
    for (const side of [plain, threads]) {
      const lines: string[] = [];
      const own = { ...options, secrets, ...(change ? { beforeCopy: () => change(side.dir) } : {}) };
      const result =
        side === plain
          ? runArchive(side.config, own, (line) => lines.push(line))
          : await runArchiveParallel(side.config, own, (line) => lines.push(line), (_, files) => (batches++, Math.min(files, 3)));
      const { plans, ...rest } = result;
      const text = JSON.stringify({ lines, rest, counts: plans.map((p) => [p.add.length, p.modify.length, p.remove.length]) }, null, 1);
      const tree = result.commit ? execFileSync("git", ["ls-tree", "-r", "HEAD"], { cwd: side.repo, encoding: "utf8" }) : "";
      // paths are printed with `/` on Windows and stay as they are in the result
      const same = [JSON.stringify(side.dir).slice(1, -1), side.dir.replaceAll("\\", "/")].reduce((t, dir) => t.replaceAll(dir, "ROOT"), text + tree);
      reports.push(same.replaceAll(result.commit?.hash ?? "\0", "HASH"));
      results.push(result);
    }
    assert.equal(reports[1], reports[0]);
    return { result: results[1]!, batches, report: reports[1]! };
  };
  return { run, plain, threads };
}

test("an archive run on threads commits and reports the same as a plain one", async () => {
  for (const index of [false, true]) {
    const { run, plain, threads } = pair(CLEAN);
    assert.equal((await run({ index, dryRun: true })).result.status, "dry-run");
    const first = await run({ index, verbose: true });
    assert.equal(first.result.status, "committed");
    assert.equal(first.batches, 3, "sessions are read, files are checked before the copy and again from the git index");
    assert.deepEqual(first.result.unscanned.map((u) => u.rel).sort(), ["notes/broken.gz", "notes/picture.bin"]);
    assert.deepEqual(first.result.allowed, ["notes/allowed/key.md"]);
    for (const { dir } of [plain, threads]) {
      put(dir, { "notes/d1/n1.md": "changed\n", "notes/new.md": "new\n" });
      rmSync(path.join(dir, "notes", "d2"), { recursive: true });
    }
    const second = await run({ index });
    assert.equal(second.result.status, "committed");
    assert.equal((await run({ index })).result.status, "no-changes");
  }
});

test("a blocked archive run on threads finds the same, whatever the config", async () => {
  const none: SecretsConfig = { disabledRules: [], rules: [] };
  const configs: (SecretsConfig | undefined)[] = [
    undefined,
    { ...none, rules: [{ id: "ticket", description: "Ticket", pattern: "acme-\\d{10}", flags: "i" }] },
    { ...none, disabledRules: ["github-token"], rules: [{ id: "ticket", description: "Ticket", pattern: "ACME-\\d{10}", flags: "" }] },
    { ...none, allowPatterns: ["zY8xW7vU6"] },
  ];
  const found = new Set<string>();
  for (const secrets of configs) {
    const { run, plain, threads } = pair(DIRTY, secrets);
    for (const decodeDepth of [0, 3]) {
      plain.config.decodeDepth = threads.config.decodeDepth = decodeDepth;
      const { result, report } = await run({ dryRun: decodeDepth === 0 });
      assert.equal(result.status, "blocked");
      assert.ok(!report.includes(TOKEN) && !report.includes(OTHER));
      for (const file of result.secrets) found.add(file.rel);
    }
    assert.ok(!existsSync(path.join(threads.repo, "notes")), "nothing was copied");
  }
  assert.deepEqual([...found].sort(), ["notes/encoded.md", "notes/secret.gz", "notes/two.md", "sessions/garden/INDEX.md", "sessions/garden/second.session.md"]);
});

test("sessions are masked on threads as they are on one", async () => {
  const { "notes/two.md": _two, "notes/encoded.md": _encoded, "notes/secret.gz": _secret, ...tree } = DIRTY;
  const { run, plain, threads } = pair(tree);
  for (const side of [plain, threads]) side.config.sources[1]!.onSecret = "redact";
  const { result, report } = await run({ verbose: true });
  assert.equal(result.status, "committed");
  assert.deepEqual(result.plans[1]!.redacted, [{ rel: "sessions/garden/second.session.md", rules: { "github-token": 1 } }]);
  assert.match(report, /invalid or incomplete session JSONL, line 2/);
  assert.ok(!report.includes(OTHER));
  assert.equal((await run()).result.status, "no-changes");
});

test("on threads too, the staged bytes are checked: a secret that arrives after the first check blocks the commit", async () => {
  const { run, threads } = pair(CLEAN);
  const { result } = await run({}, (dir) => put(dir, { "notes/d1/n1.md": `late ${TOKEN}\n` }));
  assert.equal(result.status, "blocked");
  assert.deepEqual(result.secrets.map((s) => s.rel), ["notes/d1/n1.md"]);
  assert.equal(execFileSync("git", ["ls-files"], { cwd: threads.repo, encoding: "utf8" }), "");
});

test("threads that fail end the archive run without a commit, and the next run is not locked out", async () => {
  for (const failing of [1, 2, 3]) {
    const { threads } = pair(CLEAN);
    let call = 0;
    const run = () =>
      runArchiveParallel(threads.config, {}, () => {}, () => {
        if (++call === failing) throw new Error("no more threads");
        return 0;
      });
    await assert.rejects(run(), /no more threads/);
    assert.throws(() => execFileSync("git", ["rev-parse", "--verify", "-q", "HEAD"], { cwd: threads.repo, stdio: "pipe" }), "no commit");
    assert.equal((await run()).status, "committed");
  }
});

test("git objects are read many at a time, byte for byte", () => {
  const { threads } = pair({});
  const contents = ["", "\n", "a\nb", Buffer.from([0, 10, 255, 10, 10]), "x".repeat(200_000), `${"0".repeat(40)} blob 3\nabc\n`].map((c) => Buffer.from(c));
  const ids = contents.map((input) => execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: threads.repo, input, encoding: "utf8" }).trim());
  const blobs = readBlobs(threads.repo, [...ids, ids[0]!, ids[2]!]);
  contents.forEach((content, i) => assert.ok(blobs.get(ids[i]!)!.equals(content), `content ${i}`));
  const missing = "1".repeat(40);
  assert.deepEqual(blobSizes(threads.repo, [...ids, missing]), [...contents.map((c) => c.length), 0]);
  assert.deepEqual(blobSizes(threads.repo, []), []);
  // an object that is not there is an error, never a file that counts as checked
  assert.throws(() => readBlobs(threads.repo, [ids[2]!, missing, ids[3]!]), GitError);
});
