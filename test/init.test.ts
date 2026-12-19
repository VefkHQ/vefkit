import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { initCommand, STARTER_CONFIG } from "../src/commands/init.js";
import { ConfigError } from "../src/config.js";

async function runInit(cwd: string, argv: string[] = []): Promise<{ code: number; lines: string[] }> {
  const lines: string[] = [];
  const code = await initCommand.run({ argv, cwd, log: (line) => lines.push(line) });
  return { code, lines };
}

const freshDir = () => mkdtempSync(path.join(tmpdir(), "vefkit-init-"));
const configFile = (dir: string) => path.join(dir, "vefkit.config.json");

test("writes a starter config and hints when the folder is not a git repo", async () => {
  const dir = freshDir();
  const { code, lines } = await runInit(dir);
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(readFileSync(configFile(dir), "utf8")), STARTER_CONFIG);
  assert.ok(lines.some((l) => l.includes("not a git repo yet; run: git init")));
});

test("no hint inside a git repo", async () => {
  const dir = freshDir();
  execFileSync("git", ["init", "-q"], { cwd: dir });
  const { code, lines } = await runInit(dir);
  assert.equal(code, 0);
  assert.ok(!lines.some((l) => l.includes("not a git repo")));
});

test("refuses to overwrite an existing config without --force", async () => {
  const dir = freshDir();
  writeFileSync(configFile(dir), '{"archive":{}}\n');
  await assert.rejects(
    runInit(dir),
    (err: Error) => err instanceof ConfigError && /already exists/.test(err.message),
  );
  assert.equal(readFileSync(configFile(dir), "utf8"), '{"archive":{}}\n');
});

test("--force overwrites an existing config", async () => {
  const dir = freshDir();
  writeFileSync(configFile(dir), '{"archive":{}}\n');
  const { code } = await runInit(dir, ["--force"]);
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(readFileSync(configFile(dir), "utf8")), STARTER_CONFIG);
});

test("--help lists --force and writes nothing", async () => {
  const dir = freshDir();
  const { code, lines } = await runInit(dir, ["--help"]);
  assert.equal(code, 0);
  assert.ok(lines.some((l) => l.includes("--force")));
  assert.equal(existsSync(configFile(dir)), false);
});
