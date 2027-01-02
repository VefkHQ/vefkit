#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { GitError } from "./archive/git.js";
import { redactText, setRedactionRules } from "./archive/secrets.js";
import { closest } from "./closest.js";
import { commands } from "./commands/index.js";
import type { Command } from "./commands/types.js";
import { ConfigError } from "./config.js";
import { version } from "./version.js";

/** "Did you mean" for a mistyped long option of a command, or undefined when nothing is close. */
function optionHint(message: string, command: Command): string | undefined {
  const typed = /Unknown option '([^']+)'/.exec(message)?.[1];
  // what other tools call it; here one option covers every output format
  const format = /^--(json|sarif)$/.exec(typed ?? "")?.[1];
  if (format && "format" in command.options) return `Did you mean "--format ${format}"?`;
  if (!typed?.startsWith("--")) return undefined;
  const candidates = ["--help", ...Object.keys(command.options).map((option) => `--${option}`)];
  const suggestion = closest(typed, candidates);
  return suggestion ? `Did you mean "${suggestion}"?` : undefined;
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
    "",
    "First archive, in an empty git repo:",
    "  vefkit init ~/Documents/notes    write a config for that folder",
    "  vefkit archive --dry-run         show what would be copied",
    "",
    "Check a folder for secrets, no setup: vefkit scan .",
    "Docs: https://github.com/VefkHQ/vefkit#documentation",
  ].join("\n");
}

export async function main(argv: string[]): Promise<number> {
  setRedactionRules();
  const [first, ...rest] = argv;
  const commandHelp = first === "help" && rest.length > 0 && !["-h", "--help", "help"].includes(rest[0]!);
  const name = commandHelp ? rest[0] : first;
  if (!name || (!commandHelp && (name === "-h" || name === "--help" || name === "help"))) {
    console.log(help());
    return 0;
  }
  if (!commandHelp && (name === "-V" || name === "--version")) {
    console.log(version());
    return 0;
  }
  const command = commands.find((c) => c.name === name);
  if (!command) {
    const option = name.startsWith("-");
    const suggestion = closest(name, option ? ["--help", "--version"] : commands.map((c) => c.name));
    const message = `vefkit: unknown ${option ? "option" : "command"} "${name}"`;
    // with a likely answer, the whole help would only push it off the screen
    const more = suggestion ? `Did you mean "${suggestion}"?\n\nFor all commands, run: vefkit --help` : `\n${help()}`;
    console.error(redactText(`${message}\n${more}`));
    return 2;
  }
  if (commandHelp) {
    console.log(command.usage);
    return 0;
  }
  try {
    return await command.run({ argv: rest, cwd: process.cwd(), log: console.log });
  } catch (err) {
    const e = err as Error & { code?: string };
    const usage = e instanceof ConfigError || e.code?.startsWith("ERR_PARSE_ARGS");
    // Node adds advice about arguments that start with "-", with a quote left open
    const message = String(e.message).replace(/\. To specify a positional argument starting with a '-'[^]*$/, "");
    console.error(redactText(`vefkit ${name}: ${message}`));
    const hint = e.code === "ERR_PARSE_ARGS_UNKNOWN_OPTION" ? optionHint(String(e.message), command) : undefined;
    if (hint) console.error(redactText(hint));
    if (e.code?.startsWith("ERR_PARSE_ARGS")) {
      // the whole help would push the message off the screen
      console.error(redactText(`\n${command.usage.split("\n\n")[0]}\n\nFor the options, run: vefkit ${name} --help`));
    }
    if (!usage && !(e instanceof GitError) && process.env.VEFKIT_DEBUG) console.error(redactText(String(e.stack)));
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
