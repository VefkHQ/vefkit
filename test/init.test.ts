import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { CONFIG_SCHEMA_URL, initCommand, STARTER_CONFIG } from "../src/commands/init.js";
import { ConfigError } from "../src/config.js";

async function runInit(cwd: string, argv: string[] = []): Promise<{ code: number; lines: string[] }> {
  const lines: string[] = [];
  const code = await initCommand.run({ argv, cwd, log: (line) => lines.push(line) });
  return { code, lines };
}

function freshDir(t: TestContext): string {
  const dir = mkdtempSync(path.join(tmpdir(), "vefkit-init-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const configFile = (dir: string) => path.join(dir, "vefkit.config.json");

test("writes a starter config and hints when the folder is not a git repo", async (t) => {
  const dir = freshDir(t);
  const { code, lines } = await runInit(dir);
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(readFileSync(configFile(dir), "utf8")).archive, STARTER_CONFIG.archive);
  assert.ok(lines.some((l) => l.includes("not a git repo yet; run: git init")));
});

test("no hint inside a git repo", async (t) => {
  const dir = freshDir(t);
  execFileSync("git", ["init", "-q"], { cwd: dir });
  const { code, lines } = await runInit(dir);
  assert.equal(code, 0);
  assert.ok(!lines.some((l) => l.includes("not a git repo")));
});

test("refuses to overwrite an existing config without --force", async (t) => {
  const dir = freshDir(t);
  writeFileSync(configFile(dir), '{"archive":{}}\n');
  await assert.rejects(
    runInit(dir),
    (err: Error) => err instanceof ConfigError && /already exists/.test(err.message),
  );
  assert.equal(readFileSync(configFile(dir), "utf8"), '{"archive":{}}\n');
});

test("--force overwrites an existing config", async (t) => {
  const dir = freshDir(t);
  writeFileSync(configFile(dir), '{"archive":{}}\n');
  const { code } = await runInit(dir, ["--force"]);
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(readFileSync(configFile(dir), "utf8")).archive, STARTER_CONFIG.archive);
});

test("-f does not overwrite a JavaScript config or create a second config", async (t) => {
  for (const name of ["vefkit.config.mjs", "vefkit.config.js"]) {
    const dir = freshDir(t);
    const file = path.join(dir, name);
    writeFileSync(file, "export default {}");
    await assert.rejects(runInit(dir, ["-f"]), ConfigError);
    assert.equal(existsSync(configFile(dir)), false);
    assert.equal(readFileSync(file, "utf8"), "export default {}");
  }
});

test("--help lists --force and writes nothing", async (t) => {
  const dir = freshDir(t);
  const { code, lines } = await runInit(dir, ["--help"]);
  assert.equal(code, 0);
  assert.ok(lines.some((l) => l.includes("--force")));
  assert.equal(existsSync(configFile(dir)), false);
});

test("--force keeps the schema and uses supplied folders", async (t) => {
  const dir = freshDir(t);
  mkdirSync(path.join(dir, "notes"));
  writeFileSync(configFile(dir), "{}");
  await runInit(dir, ["-f", "notes"]);
  const config = JSON.parse(readFileSync(configFile(dir), "utf8"));
  assert.equal(config.$schema, CONFIG_SCHEMA_URL);
  assert.equal(config.archive.sources.length, 1);
  assert.equal(config.archive.sources[0].to, "notes");
});

test("--force leaves a linked config alone", async (t) => {
  const dir = freshDir(t);
  const original = path.join(dir, "original.json");
  writeFileSync(original, "{}");
  linkSync(original, configFile(dir));
  await assert.rejects(runInit(dir, ["-f"]), ConfigError);
  assert.equal(readFileSync(original, "utf8"), "{}");
});
