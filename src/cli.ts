#!/usr/bin/env node
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { GitError } from "./archive/git.js";
import { closest } from "./closest.js";
import { commands } from "./commands/index.js";
import { ConfigError } from "./config.js";

function version(): string {
  // dist/cli.js looks one level up; the test build (.test-build/src/cli.js) looks two.
  const url = ["../package.json", "../../package.json"]
    .map((path) => new URL(path, import.meta.url))
    .find((candidate) => existsSync(candidate));
  if (!url) throw new Error("vefkit: cannot find package.json");
  const pkg = JSON.parse(readFileSync(url, "utf8")) as { version: string };
  return pkg.version;
}

function help(): string {
  const width = Math.max(...commands.map((c) => c.name.length));
  return [
    `vefkit ${version()}`,
    "",
    "Usage: vefkit <command> [options]",
    "",
    "Commands:",
    ...commands.map((c) => `  ${c.name.padEnd(width)}  ${c.summary}`),
    "",
    "Options:",
    "  -h, --help     show help (also: vefkit <command> --help)",
    "  -V, --version  show the version",
  ].join("\n");
}

export async function main(argv: string[]): Promise<number> {
  const [name, ...rest] = argv;
  if (!name || name === "-h" || name === "--help" || name === "help") {
    console.log(help());
    return 0;
  }
  if (name === "-V" || name === "--version") {
    console.log(version());
    return 0;
  }
  const command = commands.find((c) => c.name === name);
  if (!command) {
    const suggestion = closest(
      name,
      commands.map((c) => c.name),
    );
    const hint = suggestion ? `\nDid you mean "${suggestion}"?` : "";
    console.error(`vefkit: unknown command "${name}"${hint}\n\n${help()}`);
    return 2;
  }
  try {
    return await command.run({ argv: rest, cwd: process.cwd(), log: console.log });
  } catch (err) {
    const e = err as Error & { code?: string };
    const usage = e instanceof ConfigError || e.code?.startsWith("ERR_PARSE_ARGS");
    console.error(`vefkit ${name}: ${e.message}`);
    if (e.code?.startsWith("ERR_PARSE_ARGS")) console.error(`\n${command.usage}`);
    if (!usage && !(e instanceof GitError) && process.env.VEFKIT_DEBUG) console.error(e.stack);
    return usage ? 2 : 3;
  }
}

// Run only when invoked as the CLI. Importing main (e.g. from a test) must not run it.
function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  const here = fileURLToPath(import.meta.url);
  try {
    return realpathSync(entry) === realpathSync(here);
  } catch {
    return entry === here;
  }
}
if (isEntryPoint()) process.exitCode = await main(process.argv.slice(2));
