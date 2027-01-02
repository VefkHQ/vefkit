import { existsSync, lstatSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { isGitRepo } from "../archive/git.js";
import { closest } from "../closest.js";
import { CONFIG_FILENAMES, ConfigError, expandHome, type ArchiveSource } from "../config.js";
import { PRESET_NAMES, type PresetName } from "../presets.js";
import type { Command, OptionSpec } from "./types.js";

/** Written as `$schema` into a new config, so editors offer completion and inline errors. */
export const CONFIG_SCHEMA_URL =
  "https://raw.githubusercontent.com/VefkHQ/vefkit/main/schema/vefkit.config.schema.json";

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

export type StarterSource =
  | { from: string; to: string }
  | { preset: PresetName; to: string };

export type SourceInput =
  | { kind: "folder"; value: string }
  | { kind: "preset"; value: string };

function sourceLabel(source: StarterSource): string {
  return "preset" in source ? `preset "${source.preset}"` : source.from;
}

function checkClash(sources: readonly StarterSource[], to: string, current: string): void {
  const clash = sources.find((s) => s.to === to);
  if (clash) {
    throw new ConfigError(
      `${sourceLabel(clash)} and ${current} would both be archived into "${to}/"\n` +
        `  run "vefkit init" without arguments and give each source its own "to"`,
    );
  }
}

function validatePreset(name: string): PresetName {
  if ((PRESET_NAMES as readonly string[]).includes(name)) return name as PresetName;
  const suggestion = closest(name, PRESET_NAMES);
  const hint = suggestion ? ` Did you mean "${suggestion}"?` : "";
  throw new ConfigError(`unknown preset "${name}"; valid presets are ${PRESET_NAMES.join(", ")}.${hint}`);
}

function contains(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function folderSource(arg: string, cwd: string, home: string, sources: readonly StarterSource[]): StarterSource {
  const abs = path.resolve(cwd, expandHome(arg, home));
  if (!existsSync(abs)) throw new ConfigError(`source folder does not exist: ${arg}`);
  // `vefkit archive` never follows a symlinked source root, so refuse it here instead of
  // writing a config whose first run would find no source folder
  if (lstatSync(abs).isSymbolicLink()) {
    throw new ConfigError(`${arg} is a symlink; pass the real folder, not a symlink`);
  }
  if (!statSync(abs).isDirectory()) throw new ConfigError(`not a folder: ${arg}`);

  const to = path.basename(abs).toLowerCase().trim().replace(/\s+/g, "-");
  if (!to || to.startsWith(".")) {
    throw new ConfigError(
      `cannot derive an archive folder name from ${arg}\n  run "vefkit init" without arguments and set "to" by hand`,
    );
  }
  checkClash(sources, to, arg);
  // `vefkit archive` refuses a source and a target that contain each other
  const target = path.resolve(cwd, to);
  if (contains(abs, target) || contains(target, abs)) {
    throw new ConfigError(
      `${arg || '""'} cannot be archived into ${target}: one contains the other\n` +
        `  run "vefkit init" in an archive repo outside the source folder`,
    );
  }

  const rel = path.relative(home, abs);
  const inHome = rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
  return { from: inHome ? `~/${rel.split(path.sep).join("/")}` : arg, to };
}

/**
 * Turns folders and presets given on the command line into `archive.sources`
 * entries, preserving command-line order and rejecting duplicate `to` names.
 */
export function sourcesFromInputs(inputs: readonly SourceInput[], cwd: string, home: string = homedir()): StarterSource[] {
  const sources: StarterSource[] = [];
  for (const input of inputs) {
    if (input.kind === "preset") {
      const preset = validatePreset(input.value);
      checkClash(sources, preset, `preset "${preset}"`);
      sources.push({ preset, to: preset });
    } else {
      sources.push(folderSource(input.value, cwd, home, sources));
    }
  }
  return sources;
}

/**
 * Turns folders given on the command line into `archive.sources` entries.
 * `from` is written as `~/...` when the folder is inside the home directory
 * (the shell has usually expanded `~` already), otherwise as typed.
 * `to` is the folder's base name, lower case, spaces replaced by `-`.
 */
export function sourcesFromArgs(args: readonly string[], cwd: string, home: string = homedir()): StarterSource[] {
  return sourcesFromInputs(args.map((value) => ({ kind: "folder", value })), cwd, home);
}

/** True when `sources` are exactly the placeholder folders of STARTER_CONFIG. */
export function isStarterSources(sources: readonly ArchiveSource[], home?: string): boolean {
  const starter = STARTER_CONFIG.archive.sources;
  return (
    sources.length === starter.length &&
    starter.every((s, i) => sources[i]?.to === s.to && sources[i]?.from === expandHome(s.from, home))
  );
}

const options = {
  preset: { type: "string", multiple: true, value: PRESET_NAMES },
  force: { type: "boolean", short: "f" },
  help: { type: "boolean", short: "h" },
} as const satisfies Readonly<Record<string, OptionSpec>>;

export const initCommand: Command = {
  name: "init",
  summary: "Create a starter vefkit.config.json in the current folder",
  usage: `Usage: vefkit init [folder...] [options]

Writes a starter vefkit.config.json into the current folder. Run it inside
the git repo that should receive your archive.

With folders or presets, each one becomes a source and the config is ready to use:
  vefkit init ~/Documents/claude-exports ~/notes/acme
  vefkit init --preset claude-code
Without, the file has two placeholder sources; edit "archive.sources".

Options:
  --preset <name>  add a session preset source (${PRESET_NAMES.join(", ")}); repeatable
  -f, --force      overwrite an existing vefkit.config.json
  -h, --help       show this help`,

  options,
  positionals: "file",

  async run({ argv, cwd, log, home }) {
    const { values, tokens } = parseArgs({
      args: argv,
      allowPositionals: true,
      tokens: true,
      options,
    });
    if (values.help) {
      log(this.usage);
      return 0;
    }
    const existing = CONFIG_FILENAMES.find((name) => lstatSync(path.join(cwd, name), { throwIfNoEntry: false }));
    if (existing && (existing !== CONFIG_FILENAMES[0] || !values.force)) {
      const hint = existing === CONFIG_FILENAMES[0] ? " (use --force to overwrite)" : "";
      throw new ConfigError(`${existing} already exists in ${cwd}${hint}`);
    }
    if (existing) {
      const stat = lstatSync(path.join(cwd, existing));
      if (!stat.isFile() || stat.nlink !== 1) throw new ConfigError(`cannot overwrite linked or non-file config: ${existing}`);
    }

    const inputs: SourceInput[] = [];
    for (const token of tokens) {
      if (token.kind === "positional") inputs.push({ kind: "folder", value: token.value });
      else if (token.kind === "option" && token.name === "preset" && token.value !== undefined) {
        inputs.push({ kind: "preset", value: token.value });
      }
    }
    const sources = sourcesFromInputs(inputs, cwd, home);
    // The tools delete old sessions themselves. With mirror on, the archive would follow.
    const keepsDeleted = sources.some((source) => "preset" in source);
    const config = {
      $schema: CONFIG_SCHEMA_URL,
      archive: sources.length ? { ...STARTER_CONFIG.archive, sources, ...(keepsDeleted && { mirror: false }) } : STARTER_CONFIG.archive,
    };

    const file = path.join(cwd, CONFIG_FILENAMES[0]);
    writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`, { flag: existing ? "w" : "wx" });
    log(`✓ ${existing ? "overwrote" : "created"} ${file}`);
    const repo = isGitRepo(cwd);
    if (sources.length) {
      for (const source of sources) {
        const label = "preset" in source ? `preset:${source.preset}` : source.from;
        log(`    ${label} → ${source.to}/`);
      }
      if (keepsDeleted) log(`  "mirror": false keeps archived pages after the tool deletes its old sessions`);
    } else {
      log(`  it has two placeholder folders: put your own in "archive.sources",`);
      log(`  or let vefkit do it: vefkit init --force <folder>`);
    }
    if (!repo) log("  this folder is not a git repo yet; run: git init");
    log(`  ${sources.length ? "next" : "then"}: vefkit archive --dry-run`);
    return 0;
  },
};
