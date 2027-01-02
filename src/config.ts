import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { CLAUDE_PERMISSION_RULE_ID } from "./archive/claude-settings.js";
import { findProtectedReinclude, isProtectedPath, parseSize } from "./archive/exclude.js";
import { DEFAULT_DECODE_DEPTH, MAX_DECODE_DEPTH } from "./archive/base64.js";
import { buildSecretRules, redactText, SECRET_RULES, setRedactionRules, type SecretsConfig } from "./archive/secrets.js";
import { LINT_RULES } from "./lint/rules/index.js";
import { PRESET_NAMES, PresetError, resolvePreset, type Preset, type PresetName } from "./presets.js";
import type { LintConfig, RuleSetting } from "./lint/types.js";

export const CONFIG_FILENAMES = ["vefkit.config.json", "vefkit.config.mjs", "vefkit.config.js"] as const;

export class ConfigError extends Error {
  override name = "ConfigError";
  constructor(message: string) {
    // Config errors echo paths and values from the config file.
    super(redactText(message));
  }
}

export type SessionFormat = "claude-code" | "antigravity" | "opencode" | "muse" | "codex" | "gemini";

export interface ArchiveSource {
  /** absolute path of the folder to copy from */
  from: string;
  /** the preset that `from` was resolved from, with where the folder came from */
  preset?: string;
  /** folder inside the archive repo, relative, `/`-separated */
  to: string;
  /** commit-message area, defaults to the first segment of `to` */
  area: string;
  /** Convert transcripts instead of copying this source. */
  sessions?: "markdown";
  sessionFormat?: SessionFormat;
  toolResultLines?: number;
  /** what a finding in a generated session page does: "block" (default) stops the run, "redact" masks the value in the page */
  onSecret?: "block" | "redact";
}

export interface ArchiveConfig {
  /** absolute path of the git repo that receives the copies */
  repo: string;
  sources: ArchiveSource[];
  /** extra exclude patterns, applied after the built-in ones */
  exclude: string[];
  /** files larger than this many bytes are skipped */
  maxFileSize: number;
  /** levels of base64 the secret scan decodes (0 off, default 1, at most 3) */
  decodeDepth: number;
  /** remove files from the archive that no longer exist in the source */
  mirror: boolean;
  /** patterns (relative to a source root) for files that skip the secret scan */
  allowSecrets: string[];
  /** options for the INDEX.md pages (`archive.index`) */
  index: { extraFolders: string[] };
}

export interface VefkitConfig {
  /** absolute path of the config file */
  file: string;
  archive?: ArchiveConfig;
  lint?: LintConfig;
  /** custom and disabled secret rules, for every command that scans */
  secrets?: SecretsConfig;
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
    const place = placeOf(key);
    const hint = place ? ` here: it belongs in ${place}` : suggestion ? ` (did you mean "${suggestion}"?)` : "";
    throw new ConfigError(`${where}.${key} is not a known option${hint}`);
  }
}

const ARCHIVE_KEYS = Object.keys({
  repo: true,
  sources: true,
  exclude: true,
  maxFileSize: true,
  decodeDepth: true,
  mirror: true,
  allowSecrets: true,
  index: true,
} satisfies Record<keyof ArchiveConfig, true>);

const SOURCE_KEYS = Object.keys({
  from: true,
  preset: true,
  to: true,
  area: true,
  sessions: true,
  sessionFormat: true,
  toolResultLines: true,
  onSecret: true,
} satisfies Record<keyof ArchiveSource, true>);

/** Where an option belongs, for one that was written in another place of the config. */
function placeOf(key: string): string | undefined {
  if (ARCHIVE_KEYS.includes(key)) return '"archive"';
  if (SOURCE_KEYS.includes(key)) return 'an entry of "archive.sources"';
  if (key === "disabledRules" || key === "allowPatterns") return '"secrets"';
  return undefined;
}

const SECTIONS = ["$schema", "archive", "lint", "secrets"];

/**
 * A section that vefkit does not know is left alone, unless it is a known one
 * with a typo or an option outside its section: `"secret": { "rules": … }` or a
 * `"mirror": false` at the top would otherwise do nothing, without a word.
 */
function rejectMisplaced(raw: Record<string, unknown>): void {
  for (const key of Object.keys(raw)) {
    if (SECTIONS.includes(key)) continue;
    const place = placeOf(key);
    if (place) throw new ConfigError(`"${key}" is not a section of the config: it belongs in ${place}`);
    const section = closestKey(key, SECTIONS);
    // two changes make another word out of "lint"
    if (section && editDistance(key.toLowerCase(), section) <= (section.length > 4 ? 2 : 1)) {
      throw new ConfigError(`"${key}" is not a section of the config (did you mean "${section}"?)`);
    }
  }
}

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

export function parseArchiveConfig(
  raw: unknown,
  baseDir: string,
  home?: string,
  /** read by presets (CLAUDE_CONFIG_DIR); injected in tests */
  env: NodeJS.ProcessEnv = process.env,
): ArchiveConfig {
  if (!isRecord(raw)) throw new ConfigError(`"archive" must be an object`);
  rejectUnknownKeys(raw, ARCHIVE_KEYS, "archive");

  const resolve = (p: string) => path.resolve(baseDir, expandHome(p, home));

  if (raw.repo !== undefined && typeof raw.repo !== "string") {
    throw new ConfigError(`archive.repo must be a path string`);
  }
  const repo = resolve(raw.repo ?? ".");

  if (!Array.isArray(raw.sources) || raw.sources.length === 0) {
    throw new ConfigError(
      `archive.sources must list at least one folder, for example:\n` +
        `    "sources": [{ "from": "~/Documents/notes", "to": "notes" }]`,
    );
  }
  const sources = raw.sources.map((s, i): ArchiveSource => {
    const where = `archive.sources[${i}]`;
    if (!isRecord(s)) throw new ConfigError(`${where} must be an object with "from" and "to"`);
    rejectUnknownKeys(s, SOURCE_KEYS, where);
    let preset: Preset | undefined;
    const presetName = s.preset;
    if (s.preset !== undefined) {
      if (s.from !== undefined) throw new ConfigError(`${where} has both "from" and "preset"; keep one`);
      if (typeof s.preset !== "string" || !(PRESET_NAMES as readonly string[]).includes(s.preset)) {
        const suggestion = typeof s.preset === "string" ? closestKey(s.preset, PRESET_NAMES) : undefined;
        throw new ConfigError(
          `${where}.preset must be one of: ${PRESET_NAMES.join(", ")}${suggestion ? ` (did you mean "${suggestion}"?)` : ""}`,
        );
      }
      if (s.sessions !== undefined || s.sessionFormat !== undefined) {
        throw new ConfigError(`${where}: a preset sets "sessions" and "sessionFormat" itself; remove them`);
      }
      try {
        preset = resolvePreset(s.preset as PresetName, home ?? homedir(), env);
      } catch (err) {
        if (err instanceof PresetError) throw new ConfigError(`${where}.preset "${s.preset}": ${err.message}`);
        throw err;
      }
      s = { ...s, from: preset.from, sessions: "markdown", sessionFormat: preset.sessionFormat };
    }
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
    if (preset) source.preset = `${presetName} preset, ${preset.origin}`;
    if (s.sessions !== undefined && s.sessions !== "markdown") {
      throw new ConfigError(`${where}.sessions must be "markdown"`);
    }
    if (s.sessions === "markdown") {
      source.sessions = s.sessions;
      const format = s.sessionFormat === undefined ? "claude-code" : s.sessionFormat;
      if (format !== "claude-code" && format !== "antigravity" && format !== "opencode" && format !== "muse" && format !== "codex" && format !== "gemini") {
        throw new ConfigError(`${where}.sessionFormat must be "claude-code", "antigravity", "opencode", "muse", "codex" or "gemini"`);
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
    if (s.onSecret !== undefined) {
      if (s.onSecret !== "block" && s.onSecret !== "redact") throw new ConfigError(`${where}.onSecret must be "block" or "redact"`);
      // a copied file is archived as it is: only a page that vefkit writes itself may differ from its source
      if (!source.sessions) throw new ConfigError(`${where}.onSecret requires sessions: "markdown"`);
    }
    if (source.sessions) source.onSecret = s.onSecret ?? "block";
    return source;
  });

  for (let i = 0; i < sources.length; i++) {
    for (let j = i + 1; j < sources.length; j++) {
      // macOS and Windows file systems fold case and Unicode form, so "Notes"
      // and "notes" are one folder there and mirror mode would make each
      // source delete the other's files.
      const fold = (to: string) => to.normalize("NFC").toLowerCase();
      const overlap = (x: string, y: string) => (x + "/").startsWith(y + "/") || (y + "/").startsWith(x + "/");
      const a = sources[i]!.to;
      const b = sources[j]!.to;
      if (overlap(fold(a), fold(b))) {
        const hint = overlap(a, b) ? "" : " (names that differ only in letter case or Unicode form are one folder on macOS and Windows)";
        throw new ConfigError(`archive.sources[${i}].to ("${a}") and archive.sources[${j}].to ("${b}") overlap${hint}`);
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

  const decodeDepth = raw.decodeDepth === undefined ? DEFAULT_DECODE_DEPTH : raw.decodeDepth;
  if (typeof decodeDepth !== "number" || !Number.isInteger(decodeDepth) || decodeDepth < 0 || decodeDepth > MAX_DECODE_DEPTH) {
    throw new ConfigError(`archive.decodeDepth must be a whole number from 0 to ${MAX_DECODE_DEPTH}`);
  }

  if (raw.mirror !== undefined && typeof raw.mirror !== "boolean") {
    throw new ConfigError(`archive.mirror must be true or false`);
  }

  const exclude = stringArray(raw.exclude, "archive.exclude");
  const reinclude = findProtectedReinclude(exclude);
  if (reinclude !== null) {
    throw new ConfigError(
      `archive.exclude: "${reinclude}" cannot re-include a protected file (it can hold a credential)\n  the list: https://github.com/VefkHQ/vefkit/blob/main/docs/configuration.md#protected-files`,
    );
  }

  if (raw.index !== undefined && !isRecord(raw.index)) {
    throw new ConfigError(`archive.index must be an object`);
  }
  const index = raw.index ?? {};
  rejectUnknownKeys(index, ["extraFolders"], "archive.index");
  const extraFolders = stringArray(index.extraFolders, "archive.index.extraFolders").map((folder) =>
    normalizeTarget(folder, "archive.index.extraFolders[]"),
  );
  for (const folder of extraFolders) {
    const clash = sources.find((s) => (folder + "/").startsWith(s.to + "/") || (s.to + "/").startsWith(folder + "/"));
    if (clash) {
      throw new ConfigError(`archive.index.extraFolders "${folder}" overlaps the archive source "${clash.to}"; it is already listed`);
    }
  }

  return {
    repo,
    sources,
    exclude,
    maxFileSize,
    decodeDepth,
    mirror: raw.mirror ?? true,
    allowSecrets: stringArray(raw.allowSecrets, "archive.allowSecrets"),
    index: { extraFolders },
  };
}

const SECRETS_KEYS = ["disabledRules", "allowPatterns", "rules"];
/** A longer `allowPatterns` entry is refused: it keeps a slow expression out of the scan. */
const ALLOW_PATTERN_MAX = 200;
const SECRET_RULE_KEYS = ["id", "description", "pattern", "flags"];

/**
 * `secrets.disabledRules` switches built-in rules off; `secrets.rules` adds
 * the user's own. Every mistake is a config error that names the field: a
 * rule that silently does not run is worse than a run that stops.
 */
export function parseSecretsConfig(raw: unknown): SecretsConfig {
  if (!isRecord(raw)) throw new ConfigError(`"secrets" must be an object`);
  rejectUnknownKeys(raw, SECRETS_KEYS, "secrets");
  const builtIn = [...SECRET_RULES.map((rule) => rule.id), CLAUDE_PERMISSION_RULE_ID];

  const disabledRules: string[] = [];
  if (raw.disabledRules !== undefined) {
    if (!Array.isArray(raw.disabledRules) || raw.disabledRules.some((id) => typeof id !== "string")) {
      throw new ConfigError(`secrets.disabledRules must be an array of rule ids`);
    }
    for (const id of raw.disabledRules as string[]) {
      if (!builtIn.includes(id)) {
        const suggestion = closestKey(id, builtIn);
        throw new ConfigError(
          `secrets.disabledRules: "${id}" is not a built-in rule${suggestion ? ` (did you mean "${suggestion}"?)` : ""}\n  "vefkit rules" lists them`,
        );
      }
      if (!disabledRules.includes(id)) disabledRules.push(id);
    }
  }

  let allowPatterns: string[] | undefined;
  if (raw.allowPatterns !== undefined) {
    if (!Array.isArray(raw.allowPatterns)) throw new ConfigError(`secrets.allowPatterns must be an array of regular expressions`);
    allowPatterns = [];
    raw.allowPatterns.forEach((entry: unknown, i: number) => {
      const where = `secrets.allowPatterns[${i}]`;
      if (typeof entry !== "string" || !entry) throw new ConfigError(`${where} must be a non-empty string`);
      if (entry.length > ALLOW_PATTERN_MAX) throw new ConfigError(`${where} is longer than ${ALLOW_PATTERN_MAX} characters`);
      let regex: RegExp;
      try {
        regex = new RegExp(entry);
      } catch (err) {
        throw new ConfigError(`${where} is not a valid regular expression: ${(err as Error).message}`);
      }
      if (regex.test("")) throw new ConfigError(`${where} matches the empty string, so it would let every finding through`);
      allowPatterns!.push(entry);
    });
  }

  const rules: SecretsConfig["rules"] = [];
  if (raw.rules !== undefined) {
    if (!Array.isArray(raw.rules)) throw new ConfigError(`secrets.rules must be an array`);
    raw.rules.forEach((entry: unknown, i: number) => {
      const where = `secrets.rules[${i}]`;
      if (!isRecord(entry)) throw new ConfigError(`${where} must be an object with "id", "description" and "pattern"`);
      rejectUnknownKeys(entry, SECRET_RULE_KEYS, where);
      for (const key of ["id", "description", "pattern"]) {
        if (typeof entry[key] !== "string" || !(entry[key] as string).trim()) {
          throw new ConfigError(`${where}.${key} is required and must be a non-empty string`);
        }
      }
      const id = entry.id as string;
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) throw new ConfigError(`${where}.id "${id}" must be kebab-case (a-z, 0-9, single hyphens)`);
      if (builtIn.includes(id)) throw new ConfigError(`${where}.id "${id}" is the id of a built-in rule; choose another id`);
      if (rules.some((rule) => rule.id === id)) throw new ConfigError(`${where}.id "${id}" is used twice`);
      const flags = entry.flags ?? "";
      if (flags !== "" && flags !== "i") throw new ConfigError(`${where}.flags (rule "${id}") can only be "i"`);
      let regex: RegExp;
      try {
        regex = new RegExp(entry.pattern as string, flags as string);
      } catch (err) {
        throw new ConfigError(`${where}.pattern (rule "${id}") is not a valid regular expression: ${(err as Error).message}`);
      }
      if (regex.test("")) {
        throw new ConfigError(`${where}.pattern (rule "${id}") matches the empty string, so it would match every line`);
      }
      rules.push({ id, description: (entry.description as string).trim(), pattern: entry.pattern as string, flags: flags as string });
    });
  }
  return { disabledRules, ...(allowPatterns && { allowPatterns }), rules };
}

const LINT_KEYS = ["rules"];

/**
 * `lint.rules` maps a rule id to "off", "warning" or "error", or to
 * `[severity, { ...options }]` for a rule that takes options.
 */
export function parseLintConfig(raw: unknown): LintConfig {
  if (!isRecord(raw)) throw new ConfigError(`"lint" must be an object`);
  rejectUnknownKeys(raw, LINT_KEYS, "lint");
  const rules: Record<string, RuleSetting> = {};
  if (raw.rules === undefined) return { rules };
  if (!isRecord(raw.rules)) throw new ConfigError(`lint.rules must be an object of rule id to "off", "warning" or "error"`);
  const known = LINT_RULES.map((rule) => rule.id);
  for (const [id, value] of Object.entries(raw.rules)) {
    if (!known.includes(id)) {
      const suggestion = closestKey(id, known);
      throw new ConfigError(
        `lint.rules: "${id}" is not a lint rule${suggestion ? ` (did you mean "${suggestion}"?)` : ""}\n  "vefkit rules --lint" lists them`,
      );
    }
    const [severity, options] = Array.isArray(value) ? [value[0], value[1] ?? {}] : [value, {}];
    if (severity !== "off" && severity !== "warning" && severity !== "error") {
      throw new ConfigError(`lint.rules["${id}"] must be "off", "warning" or "error", or [severity, { options }]`);
    }
    if (!isRecord(options) || (Array.isArray(value) && value.length > 2)) {
      throw new ConfigError(`lint.rules["${id}"] options must be one object: ["${severity}", { ... }]`);
    }
    rules[id] = { severity, options };
  }
  return { rules };
}

export function parseConfig(raw: unknown, file: string, home?: string, env: NodeJS.ProcessEnv = process.env): VefkitConfig {
  if (!isRecord(raw)) throw new ConfigError(`${path.basename(file)} must contain an object`);
  const config: VefkitConfig = { file };
  // Parse secrets first so errors in the other sections are masked with the
  // custom rules from this config too.
  if (raw.secrets !== undefined) config.secrets = parseSecretsConfig(raw.secrets);
  setRedactionRules(buildSecretRules(config.secrets));
  rejectMisplaced(raw);
  if (raw.archive !== undefined) {
    config.archive = parseArchiveConfig(raw.archive, path.dirname(file), home, env);
  }
  if (raw.lint !== undefined) config.lint = parseLintConfig(raw.lint);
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
  // never used on its own: the config decides which folders are written
  for (let dir = path.dirname(cwd); ; dir = path.dirname(dir)) {
    const above = path.join(dir, CONFIG_FILENAMES[0]);
    if (existsSync(above)) {
      throw new ConfigError(`no vefkit.config.json in ${cwd}\n  there is one in ${dir}: run vefkit there, or pass --config ${JSON.stringify(above)}`);
    }
    if (dir === path.dirname(dir)) break;
  }
  throw new ConfigError(
    `no vefkit.config.json in ${cwd}\n  run "vefkit init" to create one, or pass --config <path>`,
  );
}

export async function loadConfig(cwd: string, explicit?: string): Promise<VefkitConfig> {
  const file = findConfigFile(cwd, explicit);
  let raw: unknown;
  if (file.endsWith(".json")) {
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch (err) {
      // not a JSON problem: the file is there but this user cannot open it, or it is a folder
      throw new ConfigError(`${file} cannot be read (${(err as NodeJS.ErrnoException).code ?? "error"}): check the file's permissions`);
    }
    try {
      // Windows editors and PowerShell redirects save UTF-8 with a BOM; JSON.parse rejects it.
      raw = JSON.parse(text.replace(/^\uFEFF/, ""));
    } catch (err) {
      throw new ConfigError(`${file} is not valid JSON: ${(err as Error).message}`);
    }
  } else {
    if (statSync(file).isDirectory()) throw new ConfigError(`${file} is a folder; --config takes the config file in it`);
    if (/\.(ya?ml|toml)$/i.test(file)) throw new ConfigError(`${file}: the config is a .json file, or JavaScript (.mjs, .js)`);
    const mod = (await import(pathToFileURL(file).href)) as { default?: unknown };
    raw = mod.default;
  }
  return parseConfig(raw, file);
}
