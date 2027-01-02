import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { baselineFingerprint } from "../src/baseline.js";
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

test("a finding in a renamed file stays suppressed, and a second copy of it is new", async () => {
  const dir = repo();
  await run(dir, ["--write-baseline"]);
  renameSync(path.join(dir, "notes", "b.md"), path.join(dir, "notes", "c.md"));
  const { code, out } = await run(dir);
  assert.equal(code, 0, out);
  assert.match(out, /2 findings suppressed/);
  assert.match(out, /In a renamed file, still suppressed \(1\):\n\s+notes\/b\.md -> notes\/c\.md  \[github-token\]/);
  assert.ok(!out.includes("Resolved"), out);
  const doc = JSON.parse((await run(dir, ["--format", "json"])).out) as { baseline: { moved: unknown[] } };
  assert.deepEqual(doc.baseline.moved, [{ rule: "github-token", file: "notes/c.md", from: "notes/b.md" }]);

  writeFileSync(path.join(dir, "notes", "d.md"), `token: ${TOKEN_B}\n`);
  const copied = await run(dir);
  assert.equal(copied.code, 1);
  assert.match(copied.out, /1 finding in 1 file/);
  rmSync(path.join(dir, "notes", "d.md"));

  // the original is still there: the copy is new
  writeFileSync(path.join(dir, "copy.md"), `token: ${TOKEN_A}\n`);
  const copy = await run(dir);
  assert.equal(copy.code, 1);
  assert.match(copy.out, /^ {2}copy\.md$/m);
});

test("a finding that another rule reports after an update stays suppressed", async () => {
  const dir = repo();
  const digest = createHash("sha256").update(TOKEN_A).digest("hex");
  const entry = { fingerprint: baselineFingerprint("generic-secret", "notes/a.md", digest), rule: "generic-secret", path: "notes/a.md" };
  writeFileSync(file(dir), JSON.stringify({ version: 1, findings: [entry] }));
  const { code, out } = await run(dir, ["notes/a.md"]);
  assert.equal(code, 0, out);
  assert.ok(!/Resolved|renamed/.test(out), out);
  // the same value in another rule's entry for another file that exists says nothing about this one
  writeFileSync(path.join(dir, "notes", "c.md"), `token: ${TOKEN_A}\n`);
  assert.equal((await run(dir, ["notes/c.md"])).code, 1);
});

test("a baseline further up is read and written with the paths of its own folder", async () => {
  const dir = repo();
  await run(dir, ["--write-baseline"]);
  const before = readFileSync(file(dir), "utf8");
  const sub = path.join(dir, "notes");
  const up = ["--baseline", "../.vefkit-baseline.json"];
  const { code, out } = await run(sub, up);
  assert.equal(code, 0, out);
  assert.match(out, /2 findings suppressed/);
  await run(sub, ["--write-baseline", ...up]);
  assert.equal(readFileSync(file(dir), "utf8"), before);

  // written from the subfolder by an older version: still read, and replaced by a rewrite
  const digest = createHash("sha256").update(TOKEN_A).digest("hex");
  const old = { fingerprint: baselineFingerprint("github-token", "a.md", digest), rule: "github-token", path: "a.md" };
  writeFileSync(file(dir), JSON.stringify({ version: 1, findings: [old] }));
  assert.match((await run(sub, up)).out, /1 finding in 1 file[^]*1 finding suppressed/);
  await run(sub, ["--write-baseline", ...up]);
  assert.equal(readFileSync(file(dir), "utf8"), before);
});

test("a baseline in an unrelated folder keeps the paths of the scanned one, and its fixed findings are resolved", async () => {
  const dir = repo();
  const elsewhere = ["--baseline", path.join(mkdtempSync(path.join(tmpdir(), "vefkit-baseline-")), "b.json")];
  await run(dir, ["--write-baseline", ...elsewhere]);
  writeFileSync(path.join(dir, "notes", "b.md"), "clean now\n");
  assert.match((await run(dir, elsewhere)).out, /1 finding suppressed[^]*Resolved, no longer found \(1\):\n\s+notes\/b\.md/);
  await run(dir, ["--write-baseline", ...elsewhere]);
  const { findings } = JSON.parse(readFileSync(elsewhere[1]!, "utf8")) as { findings: { path: string }[] };
  assert.deepEqual(findings.map((f) => f.path), ["notes/a.md"]);
});

test("rewriting a baseline names what it accepts for the first time, and the hint names the baseline in use", async () => {
  const dir = repo();
  const named = ["--baseline", "ci.json"];
  assert.ok(!(await run(dir, ["--write-baseline", ...named])).out.includes("New in the baseline"));
  writeFileSync(path.join(dir, "notes", "b.md"), `token: ${TOKEN_C}\n`);
  const { out } = await run(dir, named);
  assert.match(out, /Run vefkit scan --write-baseline --baseline ci\.json to rewrite the baseline without them\.\n\s+Fix the findings above first/);
  const again = await run(dir, ["--write-baseline", ...named]);
  assert.match(again.out, /New in the baseline, not accepted before \(1\):\n\s+notes\/b\.md  line 1  \[github-token\]/);
});
