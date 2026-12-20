import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { isGitRepo } from "../archive/git.js";
import { CONFIG_FILENAMES, ConfigError } from "../config.js";
import type { Command } from "./types.js";

export const STARTER_CONFIG = {
  archive: {
    repo: ".",
    sources: [
      { from: "~/Documents/claude-exports", to: "claude-sessions", area: "claude" },
      { from: "~/Documents/notes", to: "notes" },
    ],
    exclude: [],
    maxFileSize: "10MB",
    mirror: true,
  },
};

export const initCommand: Command = {
  name: "init",
  summary: "Create a starter vefkit.config.json in the current folder",
  usage: `Usage: vefkit init [options]

Writes a starter vefkit.config.json into the current folder. Run it inside
the git repo that should receive your archive, then edit "archive.sources".

Options:
  -f, --force  overwrite an existing vefkit.config.json
  -h, --help   show this help`,

  async run({ argv, cwd, log }) {
    const { values } = parseArgs({
      args: argv,
      allowPositionals: false,
      options: {
        force: { type: "boolean", short: "f" },
        help: { type: "boolean", short: "h" },
      },
    });
    if (values.help) {
      log(this.usage);
      return 0;
    }
    const existing = CONFIG_FILENAMES.find((name) => existsSync(path.join(cwd, name)));
    if (existing && (existing !== CONFIG_FILENAMES[0] || !values.force)) {
      const hint = existing === CONFIG_FILENAMES[0] ? " (use --force to overwrite)" : "";
      throw new ConfigError(`${existing} already exists in ${cwd}${hint}`);
    }

    const file = path.join(cwd, CONFIG_FILENAMES[0]);
    writeFileSync(file, `${JSON.stringify(STARTER_CONFIG, null, 2)}\n`, { flag: values.force ? "w" : "wx" });
    log(`✓ ${existing ? "overwrote" : "created"} ${file}`);
    if (!isGitRepo(cwd)) log(`  this folder is not a git repo yet; run: git init`);
    log(`  edit "archive.sources", then run: vefkit archive --dry-run`);
    return 0;
  },
};
