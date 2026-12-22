import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { findProtectedReinclude, isProtectedPath, parseSize } from "./archive/exclude.js";

export const CONFIG_FILENAMES = ["vefkit.config.json", "vefkit.config.mjs", "vefkit.config.js"] as const;

export class ConfigError extends Error {
  override name = "ConfigError";
}

export type SessionFormat = "claude-code" | "antigravity" | "opencode" | "muse";

export interface ArchiveSource {
  /** absolute path of the folder to copy from */
  from: string;
  /** folder inside the archive repo, relative, `/`-separated */
  to: string;
  /** commit-message area, defaults to the first segment of `to` */
  area: string;
  /** Convert transcripts instead of copying this source. */
  sessions?: "markdown";
  sessionFormat?: SessionFormat;
  toolResultLines?: number;
}

export interface ArchiveConfig {
  /** absolute path of the git repo that receives the copies */
  repo: string;
  sources: ArchiveSource[];
  /** extra exclude patterns, applied after the built-in ones */
  exclude: string[];
  /** files larger than this many bytes are skipped */
  maxFileSize: number;
  /** remove files from the archive that no longer exist in the source */
  mirror: boolean;
  /** patterns (relative to a source root) for files that skip the secret scan */
  allowSecrets: string[];
}

export interface VefkitConfig {
  /** absolute path of the config file */
  file: string;
  archive?: ArchiveConfig;
}

export function expandHome(p: string, home: string = homedir()): string {
  if (p === "~") return home;
  if (p.startsWith("~/") || p.startsWith("~\\")) return path.join(home, p.slice(2));
  return p;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(
        previous[j]! + 1,
        current[j - 1]! + 1,
        previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[b.length]!;
}

function closestKey(key: string, known: readonly string[]): string | undefined {
  let best: string | undefined;
  const normalized = key.toLowerCase();
  const maxDistance = 2;
  let bestDistance = maxDistance + 1;
  for (const candidate of known) {
    if (Math.abs(normalized.length - candidate.length) >= bestDistance) continue;
    const distance = editDistance(normalized, candidate.toLowerCase());
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}

function rejectUnknownKeys(raw: Record<string, unknown>, known: readonly string[], where: string): void {
  for (const key of Object.keys(raw)) {
    if (known.includes(key)) continue;
    const suggestion = closestKey(key, known);
    throw new ConfigError(
      `${where}.${key} is not a known option${suggestion ? ` (did you mean "${suggestion}"?)` : ""}`,
    );
  }
}

const ARCHIVE_KEYS = Object.keys({
  repo: true,
  sources: true,
  exclude: true,
  maxFileSize: true,
  mirror: true,
  allowSecrets: true,
} satisfies Record<keyof ArchiveConfig, true>);

const SOURCE_KEYS = Object.keys({
  from: true,
  to: true,
  area: true,
  sessions: true,
  sessionFormat: true,
  toolResultLines: true,
} satisfies Record<keyof ArchiveSource, true>);

function normalizeTarget(to: string, where: string): string {
  const cleaned = to.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
  const segments = cleaned.split("/");
  if (!cleaned || path.isAbsolute(to) || cleaned.startsWith("~")) {
    throw new ConfigError(`${where}.to must be a folder inside the archive repo (got "${to}")`);
  }
  if (segments.some((s) => s === "" || s === "." || s === "..")) {
    throw new ConfigError(`${where}.to must not contain "." or ".." segments (got "${to}")`);
  }
  if (segments[0]!.toLowerCase() === ".git") {
    throw new ConfigError(`${where}.to must not point into .git`);
  }
  return cleaned;
}

function stringArray(v: unknown, where: string): string[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) {
    throw new ConfigError(`${where} must be an array of strings`);
  }
  return v as string[];
}

export function parseArchiveConfig(raw: unknown, baseDir: string, home?: string): ArchiveConfig {
  if (!isRecord(raw)) throw new ConfigError(`"archive" must be an object`);
  rejectUnknownKeys(raw, ARCHIVE_KEYS, "archive");

  const resolve = (p: string) => path.resolve(baseDir, expandHome(p, home));

  if (raw.repo !== undefined && typeof raw.repo !== "string") {
    throw new ConfigError(`archive.repo must be a path string`);
  }
  const repo = resolve(raw.repo ?? ".");

  if (!Array.isArray(raw.sources) || raw.sources.length === 0) {
    throw new ConfigError(`archive.sources must be a non-empty array of { from, to }`);
  }
  const sources = raw.sources.map((s, i): ArchiveSource => {
    const where = `archive.sources[${i}]`;
    if (!isRecord(s)) throw new ConfigError(`${where} must be an object with "from" and "to"`);
    rejectUnknownKeys(s, SOURCE_KEYS, where);
    if (typeof s.from !== "string" || !s.from.trim()) throw new ConfigError(`${where}.from must be a path string`);
    if (typeof s.to !== "string") throw new ConfigError(`${where}.to must be a string`);
    if (s.area !== undefined && (typeof s.area !== "string" || !/^[\w.-]+$/.test(s.area))) {
      throw new ConfigError(`${where}.area must be a short word like "claude" or "notes"`);
    }
    const to = normalizeTarget(s.to, where);
    const from = resolve(s.from);
    // Walking a git or SSH metadata folder as the root would copy config,
    // hooks and keys even though entries *below* a root are excluded. Check
    // every component, so `~/.ssh/keys` and `repo/.git/hooks` are refused too.
    if (isProtectedPath(from)) {
      throw new ConfigError(`${where}.from must not contain a .git or .ssh folder (got "${s.from}")`);
    }
    const source: ArchiveSource = { from, to, area: s.area ?? to.split("/")[0]! };
    if (s.sessions !== undefined && s.sessions !== "markdown") {
      throw new ConfigError(`${where}.sessions must be "markdown"`);
    }
    if (s.sessions === "markdown") {
      source.sessions = s.sessions;
      const format = s.sessionFormat === undefined ? "claude-code" : s.sessionFormat;
      if (format !== "claude-code" && format !== "antigravity" && format !== "opencode" && format !== "muse") {
        throw new ConfigError(`${where}.sessionFormat must be "claude-code", "antigravity", "opencode" or "muse"`);
      }
      source.sessionFormat = format;
      const lines = s.toolResultLines === undefined ? 20 : s.toolResultLines;
      if (typeof lines !== "number" || !Number.isSafeInteger(lines) || lines < 0) {
        throw new ConfigError(`${where}.toolResultLines must be a non-negative integer`);
      }
      if (format === "claude-code") source.toolResultLines = lines;
      else if (s.toolResultLines !== undefined) throw new ConfigError(`${where}.toolResultLines requires Claude Code`);
    } else if (s.sessionFormat !== undefined) {
      throw new ConfigError(`${where}.sessionFormat requires sessions: "markdown"`);
    } else if (s.toolResultLines !== undefined) {
      throw new ConfigError(`${where}.toolResultLines requires sessions: "markdown"`);
    }
    return source;
  });

  for (let i = 0; i < sources.length; i++) {
    for (let j = i + 1; j < sources.length; j++) {
      const a = sources[i]!.to + "/";
      const b = sources[j]!.to + "/";
      if (a.startsWith(b) || b.startsWith(a)) {
        throw new ConfigError(
          `archive.sources[${i}].to ("${sources[i]!.to}") and archive.sources[${j}].to ("${sources[j]!.to}") overlap`,
        );
      }
    }
  }

  let maxFileSize = 10 * 1024 * 1024;
  if (raw.maxFileSize !== undefined) {
    if (typeof raw.maxFileSize !== "string" && typeof raw.maxFileSize !== "number") {
      throw new ConfigError(`archive.maxFileSize must be a size like "10MB"`);
    }
    try {
      maxFileSize = parseSize(raw.maxFileSize);
    } catch (err) {
      throw new ConfigError(`archive.maxFileSize: ${(err as Error).message}`);
    }
  }

  if (raw.mirror !== undefined && typeof raw.mirror !== "boolean") {
    throw new ConfigError(`archive.mirror must be true or false`);
  }

  const exclude = stringArray(raw.exclude, "archive.exclude");
  const reinclude = findProtectedReinclude(exclude);
  if (reinclude !== null) {
    throw new ConfigError(
      `archive.exclude: "${reinclude}" cannot re-include a protected file (protected files can't be re-included; see README: protected files)`,
    );
  }

  return {
    repo,
    sources,
    exclude,
    maxFileSize,
    mirror: raw.mirror ?? true,
    allowSecrets: stringArray(raw.allowSecrets, "archive.allowSecrets"),
  };
}

export function parseConfig(raw: unknown, file: string, home?: string): VefkitConfig {
  if (!isRecord(raw)) throw new ConfigError(`${path.basename(file)} must contain an object`);
  const config: VefkitConfig = { file };
  if (raw.archive !== undefined) {
    config.archive = parseArchiveConfig(raw.archive, path.dirname(file), home);
  }
  return config;
}

/** Config files that are code. They are loaded only when named with --config. */
export const JS_CONFIG_FILENAMES: readonly string[] = CONFIG_FILENAMES.filter((name) => !name.endsWith(".json"));

/**
 * Finds the config file: an explicit path, or `vefkit.config.json` in `cwd`.
 * A JavaScript config that merely sits in the folder is never picked up, since
 * loading it runs its code; the user has to name it.
 */
export function findConfigFile(cwd: string, explicit?: string): string {
  if (explicit) {
    const file = path.resolve(cwd, expandHome(explicit));
    if (!existsSync(file)) throw new ConfigError(`config file not found: ${file}`);
    return file;
  }
  const file = path.join(cwd, CONFIG_FILENAMES[0]);
  if (existsSync(file)) return file;

  const js = JS_CONFIG_FILENAMES.find((name) => existsSync(path.join(cwd, name)));
  if (js) {
    throw new ConfigError(
      `no vefkit.config.json in ${cwd}\n` +
        `  found ${js}; it is not loaded automatically, because loading it runs its code\n` +
        `  to use it, pass: --config ${js}`,
    );
  }
  throw new ConfigError(
    `no vefkit.config.json in ${cwd}\n  run "vefkit init" to create one, or pass --config <path>`,
  );
}

export async function loadConfig(cwd: string, explicit?: string): Promise<VefkitConfig> {
  const file = findConfigFile(cwd, explicit);
  let raw: unknown;
  if (file.endsWith(".json")) {
    try {
      raw = JSON.parse(readFileSync(file, "utf8"));
    } catch (err) {
      throw new ConfigError(`${file} is not valid JSON: ${(err as Error).message}`);
    }
  } else {
    const mod = (await import(pathToFileURL(file).href)) as { default?: unknown };
    raw = mod.default;
  }
  return parseConfig(raw, file);
}
