import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { CONFIG_FILENAMES, ConfigError, expandHome, type ArchiveSource } from "../config.js";
import type { Command } from "./types.js";

export const STARTER_CONFIG = {
  archive: {
    repo: ".",
    sources: [
      { from: "~/Documents/claude-exports", to: "claude-sessions", area: "claude" },
      { from: "~/Documents/notes", to: "notes" },
    ],
    exclude: [],
    allowSecrets: [],
    maxFileSize: "10MB",
    mirror: true,
  },
};

/** True when `sources` are exactly the placeholder folders of STARTER_CONFIG. */
export function isStarterSources(sources: readonly ArchiveSource[], home?: string): boolean {
  const starter = STARTER_CONFIG.archive.sources;
  return (
    sources.length === starter.length &&
    starter.every((s, i) => sources[i]?.to === s.to && sources[i]?.from === expandHome(s.from, home))
  );
}

export const initCommand: Command = {
  name: "init",
  summary: "Create a starter vefkit.config.json in the current folder",
  usage: `Usage: vefkit init [options]

Writes a starter vefkit.config.json into the current folder. Run it inside
the git repo that should receive your archive, then edit "archive.sources".

Options:
  -h, --help   show this help`,

  async run({ argv, cwd, log }) {
    const { values } = parseArgs({
      args: argv,
      allowPositionals: false,
      options: { help: { type: "boolean", short: "h" } },
    });
    if (values.help) {
      log(this.usage);
      return 0;
    }
    const existing = CONFIG_FILENAMES.find((name) => existsSync(path.join(cwd, name)));
    if (existing) throw new ConfigError(`${existing} already exists in ${cwd}`);

    const file = path.join(cwd, CONFIG_FILENAMES[0]);
    writeFileSync(file, `${JSON.stringify(STARTER_CONFIG, null, 2)}\n`, { flag: "wx" });
    log(`✓ created ${file}`);
    log(`  edit "archive.sources", then run: vefkit archive --dry-run`);
    return 0;
  },
};
