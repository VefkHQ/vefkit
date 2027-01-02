/**
 * Exclude rules for `vefkit archive`.
 *
 * Patterns follow a small, gitignore-like subset:
 *   - `*` matches within one path segment, `**` across segments, `?` one char
 *   - a trailing `/` makes the pattern match directories only
 *   - a pattern without a `/` matches the name at any depth
 *   - a pattern with a `/` matches the path relative to the source root
 *   - a leading `!` re-includes; the last matching pattern wins
 */

/**
 * Noise and heavy files: skipped by `vefkit archive` and `vefkit scan`.
 */
export const NOISE_EXCLUDES: readonly string[] = [
  // version control, dependencies, build output
  ".git/",
  "node_modules/",
  "dist/",
  "build/",
  "out/",
  ".next/",
  ".nuxt/",
  ".astro/",
  ".vercel/",
  ".turbo/",
  ".cache/",
  "coverage/",
  "__pycache__/",
  ".venv/",
  "venv/",
  "*.nosync",
  ".DS_Store",
  "Thumbs.db",
  // video, audio and heavy project files
  "*.mp4",
  "*.mov",
  "*.avi",
  "*.mkv",
  "*.webm",
  "*.wav",
  "*.mp3",
  "*.m4a",
  "*.aac",
  "*.flac",
  "*.ogg",
  "*.aif",
  "*.aiff",
  "*.aep",
  "*.psd",
  "*.zip",
  "*.tar",
  "*.tgz",
  "*.bz2",
  "*.xz",
  "*.7z",
  "*.rar",
  "*.dmg",
];

/**
 * Login files of coding agents that need their parent folder to be recognised:
 * `auth.json` is a common name, so only the one inside `.codex` counts. These
 * also match against the walked folder's own name, so a source pointed straight
 * at `~/.codex` is covered too.
 */
const AGENT_LOGIN_PATHS: readonly string[] = ["**/.codex/auth.json"];

/**
 * Secrets and raw transcripts: never archived (`vefkit archive`), but scanned
 * by `vefkit scan`, which only skips the noise group by default.
 */
export const SECRET_EXCLUDES: readonly string[] = [
  ".env",
  ".env.*",
  "!.env.example",
  "*.pem",
  "*.key",
  "*.p12",
  "*.pfx",
  "id_rsa*",
  "id_ed25519*",
  ".credentials.json",
  ...AGENT_LOGIN_PATHS,
  "*.jsonl",
  "*.jsonl.gz",
];

/** Everything `vefkit archive` skips while walking a folder. */
export const DEFAULT_EXCLUDES: readonly string[] = [...NOISE_EXCLUDES, ...SECRET_EXCLUDES];


/**
 * Patterns that can never reach the archive, whatever `archive.exclude` says.
 * These are applied after the user patterns and cannot be negated: an entry
 * matched here is always protected, so even a later `!` in the config loses.
 * `.git` has no trailing `/` on purpose: a worktree or submodule stores it as
 * a *file* containing `gitdir: ...`, which must not be copied either.
 * `.ssh`, `.npmrc`, `.netrc` and `*.keystore` live here rather than in
 * DEFAULT_EXCLUDES so a `!` in `archive.exclude` can never pull them into the
 * archive.
 */
export const HARD_EXCLUDES: readonly string[] = [
  ".git",
  ".ssh",
  ".env",
  ".env.*",
  "!.env.example", // the one env file that is safe to archive
  "*.pem",
  "*.key",
  "*.p12",
  "*.pfx",
  "*.keystore",
  "id_rsa*",
  "id_ed25519*",
  ".npmrc",
  ".netrc",
  ".credentials.json", // Claude Code login
  ...AGENT_LOGIN_PATHS, // Codex login
];

/**
 * Windows ignores trailing dots and spaces in file names, so `.git.` and
 * `.git ` are the same folder as `.git`. Strip them before *protected-name*
 * matching (on every platform, so the rule is uniform and testable) to close
 * that loophole. Ordinary exclude patterns stay literal: on Linux `notes.` is
 * a different name from `notes` and must not match that pattern.
 */
function normalizeFsName(name: string): string {
  return name.replace(/[. ]+$/g, "");
}

/** Folder names that must never be used as an archive source root. */
const PROTECTED_ROOT_NAMES = new Set([".git", ".ssh"]);

/** Literal names whose Windows trailing-dot/space variants must still match. */
const PROTECTED_LITERAL_NAMES = new Set([...PROTECTED_ROOT_NAMES, ".env", ".npmrc", ".netrc", ".credentials.json"]);

/**
 * How a compiled pattern normalises the paths it is matched against.
 *   - `"none"`: literal matching (kept for re-include probing of user patterns)
 *   - `"protected"`: strip trailing dots/spaces from protected names only, so
 *     `.git.` matches `.git` while `notes.` stays `notes.`
 *   - `"all"`: full normalisation, for the hard excludes that guard against
 *     every Windows trailing-dot/space variant of a protected name
 */
type NormalizeMode = "none" | "protected" | "all";

/** Normalise one path segment the way `mode` requires. */
function normalizeSegment(segment: string, mode: NormalizeMode): string {
  if (mode === "all") return normalizeFsName(segment);
  if (mode === "protected") {
    const trimmed = normalizeFsName(segment);
    return PROTECTED_LITERAL_NAMES.has(trimmed.toLowerCase()) ? trimmed : segment;
  }
  return segment;
}

/**
 * @param name one component of a path
 * @returns true when it is a git or SSH metadata folder (Windows
 * trailing-dot/space variants included)
 */
export function isProtectedRootName(name: string): boolean {
  return PROTECTED_ROOT_NAMES.has(normalizeFsName(name).toLowerCase());
}

/**
 * @param p a filesystem path, with `/` or `\` separators
 * @returns true when ANY component of the path is a `.git` or `.ssh` folder.
 * Walking `~/.ssh/keys` or `repo/.git/hooks` would still copy metadata even
 * though entries *below* a source root are excluded, so these paths are
 * refused both at config-parse time and at plan time.
 */
export function isProtectedPath(p: string): boolean {
  return p.split(/[\\/]/).some(isProtectedRootName);
}

interface CompiledPattern {
  source: string;
  negate: boolean;
  dirOnly: boolean;
  /** true when the pattern is matched against the basename only */
  nameOnly: boolean;
  /** true when the walked folder's name counts as part of the path */
  seesRoot: boolean;
  /** how the paths matched by this pattern are normalised */
  normalize: NormalizeMode;
  regex: Pick<RegExp, "test">;
}

// One character of a name, or a wildcard.
type GlobPart = { char: string } | "?" | "*" | "**" | "**/";

/** Letter case as a regular expression with the `i` flag sees it. */
function fold(char: string): string {
  const upper = char.toUpperCase();
  return upper.length !== 1 || (char.charCodeAt(0) >= 128 && upper.charCodeAt(0) < 128) ? char : upper;
}

/**
 * Matches a pattern with several wildcards. A regular expression tries every
 * way to divide a name among them, which for `*a*a*a*a*b` in a .gitignore takes
 * hours. Here a place in the name that failed for a wildcard is not tried again.
 */
function globMatcher(glob: string): Pick<RegExp, "test"> {
  const parts = (glob.match(/\*\*\/|\*\*|[^]/g) ?? []).map((p): GlobPart => (/^[*?]/.test(p) ? (p as GlobPart) : { char: fold(p) }));
  return {
    test(text) {
      const failed = new Set<number>();
      const from = (part: number, at: number): boolean => {
        for (; part < parts.length; part++, at++) {
          const p = parts[part]!;
          if (p === "*" || p === "**" || p === "**/") {
            const place = part * (text.length + 1) + at;
            if (failed.has(place)) return false;
            for (let end = at; ; end++) {
              // the last kind takes nothing or whole folders
              if ((p !== "**/" || end === at || text[end - 1] === "/") && from(part + 1, end)) return true;
              if (end >= text.length || (p === "*" && text[end] === "/")) break;
            }
            failed.add(place);
            return false;
          }
          if (at >= text.length || (p === "?" ? text[at] === "/" : fold(text[at]!) !== p.char)) return false;
        }
        return at === text.length;
      };
      return from(0, 0);
    },
  };
}

/** More wildcards than this in one pattern go to `globMatcher`. */
const MAX_REGEX_WILDCARDS = 2;

function globToRegex(glob: string): Pick<RegExp, "test"> {
  if ((glob.match(/\*+/g) ?? []).length > MAX_REGEX_WILDCARDS) return globMatcher(glob);
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*") {
      if (glob[i + 1] === "*") {
        i++;
        // `**/` also matches zero directories
        if (glob[i + 1] === "/") {
          i++;
          re += "(?:[^]*/)?"; // not ".": a name can hold a line break
        } else {
          re += "[^]*";
        }
      } else {
        re += "[^/]*";
      }
    } else if (c === "?") {
      re += "[^/]";
    } else {
      re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${re}$`, "i");
}

function compile(pattern: string, normalize: NormalizeMode = "none"): CompiledPattern | null {
  let p = pattern.trim();
  if (!p || p.startsWith("#")) return null;
  const negate = p.startsWith("!");
  if (negate) p = p.slice(1);
  const dirOnly = p.endsWith("/");
  if (dirOnly) p = p.slice(0, -1);
  if (p.startsWith("./")) p = p.slice(2);
  const anchored = p.startsWith("/");
  if (anchored) p = p.slice(1);
  // Only protected-name matching strips trailing dots/spaces from the pattern;
  // ordinary user patterns are literal (so `notes` does not match `notes.`).
  if (normalize === "all") p = normalizeFsName(p);
  if (normalize === "protected") p = p.split("/").map((seg) => normalizeSegment(seg, "protected")).join("/");
  if (!p) return null;
  const nameOnly = !anchored && !p.includes("/");
  const seesRoot = AGENT_LOGIN_PATHS.includes(pattern);
  return { source: pattern, negate, dirOnly, nameOnly, seesRoot, normalize, regex: globToRegex(p) };
}

export interface ExcludeMatcher {
  /**
   * @param relPath path relative to the source root, with `/` separators
   * @param rootName name of the source root folder, used only to recognise the
   * agent login files that are identified by their parent folder
   * @returns the pattern that excludes the entry, or null when it is kept
   */
  match(relPath: string, isDirectory: boolean, rootName?: string): string | null;
  /**
   * @returns the HARD_EXCLUDES pattern protecting the entry, or null when the
   * entry is not protected. Checked after `match` because it always wins.
   */
  matchProtected(relPath: string, isDirectory: boolean, rootName?: string): string | null;
}

function compileAll(patterns: readonly string[], normalize: NormalizeMode = "none"): CompiledPattern[] {
  return patterns
    .map((pattern) => compile(pattern, normalize))
    .filter((p): p is CompiledPattern => p !== null);
}

function matches(p: CompiledPattern, relPath: string, isDirectory: boolean, rootName?: string): boolean {
  if (p.dirOnly && !isDirectory) return false;
  const fullPath = p.seesRoot && rootName ? `${rootName}/${relPath}` : relPath;
  // Normalise only as required by the pattern: protected names keep their
  // Windows trailing-dot/space handling, ordinary names are matched literally.
  const normalized = fullPath
    .split("/")
    .map((segment) => normalizeSegment(segment, p.normalize))
    .join("/");
  const name = normalized.slice(normalized.lastIndexOf("/") + 1);
  return p.regex.test(p.nameOnly ? name : normalized);
}

/** Last match wins, so a `!` pattern cancels an earlier exclusion. */
function matchedBy(
  patterns: readonly CompiledPattern[],
  relPath: string,
  isDirectory: boolean,
  rootName?: string,
): string | null {
  let excludedBy: string | null = null;
  for (const p of patterns) {
    if (matches(p, relPath, isDirectory, rootName)) excludedBy = p.negate ? null : p.source;
  }
  return excludedBy;
}

export function createExcludeMatcher(
  extra: readonly string[] = [],
  defaults: readonly string[] = DEFAULT_EXCLUDES,
): ExcludeMatcher {
  // Ordinary excludes match names literally, except for the Windows variants
  // of protected names; HARD_EXCLUDES always normalise fully so no trailing
  // dot/space can hide a protected entry.
  const patterns = compileAll([...defaults, ...extra], "protected");
  const hard = compileAll(HARD_EXCLUDES, "all");

  return {
    match(relPath, isDirectory, rootName) {
      return matchedBy(patterns, relPath, isDirectory, rootName);
    },
    matchProtected(relPath, isDirectory, rootName) {
      return matchedBy(hard, relPath, isDirectory, rootName);
    },
  };
}

/** A concrete path a glob would match, used to probe for re-include attempts. */
function exampleFor(pattern: string): string {
  let p = pattern.trim();
  if (p.startsWith("!")) p = p.slice(1);
  if (p.startsWith("./")) p = p.slice(2);
  if (p.startsWith("/")) p = p.slice(1);
  if (p.endsWith("/")) p = p.slice(0, -1);
  return p.replace(/\*\*/g, "x/y").replace(/\*/g, "x").replace(/\?/g, "x");
}

/**
 * @returns the first `archive.exclude` pattern that tries to re-include a
 * protected name, or null when all `!` patterns are harmless.
 */
export function findProtectedReinclude(extra: readonly string[]): string | null {
  // Re-include probing is protected-name matching: a Windows variant such as
  // `!.git.` still targets `.git`, so both sides normalise fully here.
  const hard = compileAll(HARD_EXCLUDES, "all");
  // The agent login files are not probed this way: a broad `!*.json` would hit
  // them and become a config error, although the protection wins anyway. A `!`
  // pattern that names one is still caught through its own example path.
  const agentLogins = [".credentials.json", ...AGENT_LOGIN_PATHS];
  const protectedNames = HARD_EXCLUDES.filter((p) => !p.trim().startsWith("!") && !agentLogins.includes(p)).map(exampleFor);

  for (const raw of extra) {
    const p = compile(raw, "all");
    if (!p || !p.negate) continue;
    const candidates = new Set<string>([exampleFor(raw)]);
    for (const name of protectedNames) {
      candidates.add(name);
      candidates.add(`nested/${name}`);
    }
    for (const candidate of candidates) {
      // A `!name/` pattern re-includes a directory; a protected name is
      // protected as both a file and a folder, so probe both shapes.
      const reincludes = matches(p, candidate, false) || matches(p, candidate, true);
      if (reincludes && matchedBy(hard, candidate, false) !== null) return raw;
    }
  }
  return null;
}

const SIZE_UNITS: Record<string, number> = {
  b: 1,
  kb: 1024,
  k: 1024,
  mb: 1024 ** 2,
  m: 1024 ** 2,
  gb: 1024 ** 3,
  g: 1024 ** 3,
};

/** Parses `10MB`, `500kb`, `1048576` into bytes. */
export function parseSize(value: string | number): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) throw new Error(`invalid size: ${value}`);
    return Math.floor(value);
  }
  const m = /^\s*(\d+(?:\.\d+)?)\s*([a-z]*)\s*$/i.exec(value);
  const unit = m ? SIZE_UNITS[(m[2] || "b").toLowerCase()] : undefined;
  if (!m || unit === undefined) throw new Error(`invalid size: "${value}" (try "10MB")`);
  const bytes = Math.floor(Number(m[1]) * unit);
  if (bytes <= 0) throw new Error(`invalid size: "${value}"`);
  return bytes;
}

export function formatSize(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}
