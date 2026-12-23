import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { scanCommand } from "../src/commands/scan.js";

// assembled at runtime so no token-shaped string sits in the repository
const TOKEN_A = "ghp" + "_" + "aB3dE6gH9".repeat(4);
const TOKEN_B = "ghp" + "_" + "kP4mR7tW2".repeat(4);
const TOKEN_C = "ghp" + "_" + "xY5nQ8vZ3".repeat(4);

function repo(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "vefkit-baseline-"));
  mkdirSync(path.join(dir, "notes"));
  writeFileSync(path.join(dir, "notes", "a.md"), `intro\ntoken: ${TOKEN_A}\n`);
  writeFileSync(path.join(dir, "notes", "b.md"), `token: ${TOKEN_B}\n`);
  return dir;
}

async function run(cwd: string, argv: string[] = []): Promise<{ code: number; out: string }> {
  const lines: string[] = [];
  const code = await scanCommand.run({ argv, cwd, log: (line) => lines.push(line) });
  return { code, out: lines.join("\n") };
}

const file = (dir: string) => path.join(dir, ".vefkit-baseline.json");

test("--write-baseline writes the file and exits 0; scan then exits 0 and counts what it suppressed", async () => {
  const dir = repo();
  assert.equal((await run(dir)).code, 1);
  const written = await run(dir, ["--write-baseline"]);
  assert.equal(written.code, 0);
  assert.match(written.out, /^Wrote 2 entries to \.vefkit-baseline\.json\./);
  const after = await run(dir);
  assert.equal(after.code, 0);
  assert.match(after.out, /✓ Secret scan: clean\./);
  assert.match(after.out, /2 findings suppressed by baseline \.vefkit-baseline\.json\./);
});

test("a third finding is the only one reported", async () => {
  const dir = repo();
  await run(dir, ["--write-baseline"]);
  writeFileSync(path.join(dir, "notes", "c.md"), `token: ${TOKEN_C}\n`);
  const { code, out } = await run(dir);
  assert.equal(code, 1);
  assert.match(out, /1 finding in 1 file/);
  assert.match(out, /c\.md/);
  assert.ok(!/a\.md|b\.md/.test(out.replace(/suppressed[^\n]*/, "")));
  assert.match(out, /2 findings suppressed/);
});

test("the baseline holds no part of a token: no substring of 6+ characters", async () => {
  const dir = repo();
  await run(dir, ["--write-baseline"]);
  const text = readFileSync(file(dir), "utf8");
  for (const token of [TOKEN_A, TOKEN_B]) {
    for (let i = 0; i + 6 <= token.length; i++) {
      for (const len of [6, 7, 8]) {
        const part = token.slice(i, i + len);
        if (part.length === len) assert.ok(!text.includes(part), `baseline contains ${part.length} chars of a token`);
      }
    }
  }
  const doc = JSON.parse(text) as { version: number; findings: { fingerprint: string; rule: string; path: string }[] };
  assert.equal(doc.version, 1);
  assert.deepEqual(Object.keys(doc.findings[0]!).sort(), ["fingerprint", "path", "rule"]);
});

test("writing the baseline twice gives a byte-identical file, sorted by path", async () => {
  const dir = repo();
  await run(dir, ["--write-baseline"]);
  const first = readFileSync(file(dir));
  await run(dir, ["--write-baseline"]);
  assert.ok(first.equals(readFileSync(file(dir))));
  const doc = JSON.parse(first.toString()) as { findings: { path: string }[] };
  assert.deepEqual(doc.findings.map((e) => e.path), ["notes/a.md", "notes/b.md"]);
});

test("moving a finding to another line does not make it new", async () => {
  const dir = repo();
  await run(dir, ["--write-baseline"]);
  writeFileSync(path.join(dir, "notes", "a.md"), `one\ntwo\nthree\ntoken: ${TOKEN_A}\n`);
  const { code, out } = await run(dir);
  assert.equal(code, 0);
  assert.match(out, /2 findings suppressed/);
});

test("a changed secret in the same place is new", async () => {
  const dir = repo();
  await run(dir, ["--write-baseline"]);
  writeFileSync(path.join(dir, "notes", "a.md"), `intro\ntoken: ${TOKEN_C}\n`);
  const { code, out } = await run(dir);
  assert.equal(code, 1);
  assert.match(out, /1 finding in 1 file/);
  assert.match(out, /Resolved, no longer found \(1\)/);
});

test("an entry nothing matches any more is listed as resolved with a hint", async () => {
  const dir = repo();
  await run(dir, ["--write-baseline"]);
  writeFileSync(path.join(dir, "notes", "b.md"), "clean now\n");
  const { code, out } = await run(dir);
  assert.equal(code, 0);
  assert.match(out, /1 finding suppressed/);
  assert.match(out, /Resolved, no longer found \(1\):\n\s+notes\/b\.md  \[github-token\]\n\s+Run vefkit scan --write-baseline/);
});

test("scanning one folder does not call entries for another folder resolved", async () => {
  const dir = repo();
  await run(dir, ["--write-baseline"]);
  const { code, out } = await run(dir, ["notes/a.md"]);
  assert.equal(code, 0);
  assert.ok(!out.includes("Resolved"));
});

test("--no-baseline ignores the file; --baseline reads another path", async () => {
  const dir = repo();
  await run(dir, ["--write-baseline"]);
  const off = await run(dir, ["--no-baseline"]);
  assert.equal(off.code, 1);
  assert.ok(!off.out.includes("suppressed"));
  await run(dir, ["--write-baseline"]);
  writeFileSync(path.join(dir, "other.json"), readFileSync(file(dir)));
  writeFileSync(file(dir), JSON.stringify({ version: 1, findings: [] }));
  assert.equal((await run(dir)).code, 1);
  const named = await run(dir, ["--baseline", "other.json"]);
  assert.equal(named.code, 0);
  assert.match(named.out, /suppressed by baseline other\.json/);
});

test("--format json adds the baseline counts", async () => {
  const dir = repo();
  await run(dir, ["--write-baseline"]);
  writeFileSync(path.join(dir, "notes", "b.md"), "clean now\n");
  const doc = JSON.parse((await run(dir, ["--format", "json"])).out) as {
    status: string;
    baseline: { suppressed: number; resolved: { rule: string; file: string }[] };
  };
  assert.equal(doc.status, "clean");
  assert.equal(doc.baseline.suppressed, 1);
  assert.deepEqual(doc.baseline.resolved, [{ rule: "github-token", file: "notes/b.md" }]);
});

test("a named baseline that is missing or not a baseline is a usage error", async () => {
  const dir = repo();
  await assert.rejects(run(dir, ["--baseline", "nope.json"]), /cannot read baseline/);
  writeFileSync(path.join(dir, "bad.json"), "{}");
  await assert.rejects(run(dir, ["--baseline", "bad.json"]), /not a vefkit baseline/);
  await assert.rejects(run(dir, ["--write-baseline", "--format", "json"]), /cannot be combined/);
});

test("an entry for a file this run did not check is not resolved and survives a rewrite", async () => {
  const dir = repo();
  mkdirSync(path.join(dir, "notes", "sub"));
  writeFileSync(path.join(dir, "notes", "sub", "d.md"), `token: ${TOKEN_C}\n`);
  await run(dir, ["--write-baseline"]);
  // excluded file, a sub folder, a sibling folder: none of them is "resolved"
  for (const argv of [["-e", "a.md"], ["notes/sub"], ["notes/a.md", "notes/b.md"]]) {
    const { code, out } = await run(dir, argv);
    assert.equal(code, 0, argv.join(" "));
    assert.ok(!out.includes("Resolved"), `${argv.join(" ")}: ${out}`);
  }
  const before = readFileSync(file(dir), "utf8");
  await run(dir, ["--write-baseline", "-e", "a.md", "-e", "sub/"]);
  assert.equal(readFileSync(file(dir), "utf8"), before);
  await run(dir, ["--write-baseline", "notes/b.md"]);
  assert.equal(readFileSync(file(dir), "utf8"), before);
});

test("a deleted file is still resolved", async () => {
  const dir = repo();
  await run(dir, ["--write-baseline"]);
  rmSync(path.join(dir, "notes", "a.md"));
  assert.match((await run(dir)).out, /Resolved, no longer found \(1\):\n\s+notes\/a\.md/);
});
