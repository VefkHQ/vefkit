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

export const DEFAULT_EXCLUDES: readonly string[] = [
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
  // secrets and credentials
  ".env",
  ".env.*",
  "!.env.example",
  "*.pem",
  "*.key",
  "*.p12",
  "*.pfx",
  "*.keystore",
  "id_rsa*",
  "id_ed25519*",
  ".npmrc",
  ".netrc",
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
  // raw transcripts
  "*.jsonl",
  "*.jsonl.gz",
];

interface CompiledPattern {
  source: string;
  negate: boolean;
  dirOnly: boolean;
  /** true when the pattern is matched against the basename only */
  nameOnly: boolean;
  regex: RegExp;
}

function globToRegex(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*") {
      if (glob[i + 1] === "*") {
        i++;
        // `**/` also matches zero directories
        if (glob[i + 1] === "/") {
          i++;
          re += "(?:.*/)?";
        } else {
          re += ".*";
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

function compile(pattern: string): CompiledPattern | null {
  let p = pattern.trim();
  if (!p || p.startsWith("#")) return null;
  const negate = p.startsWith("!");
  if (negate) p = p.slice(1);
  const dirOnly = p.endsWith("/");
  if (dirOnly) p = p.slice(0, -1);
  if (p.startsWith("./")) p = p.slice(2);
  const anchored = p.startsWith("/");
  if (anchored) p = p.slice(1);
  if (!p) return null;
  const nameOnly = !anchored && !p.includes("/");
  return { source: pattern, negate, dirOnly, nameOnly, regex: globToRegex(p) };
}

export interface ExcludeMatcher {
  /**
   * @param relPath path relative to the source root, with `/` separators
   * @returns the pattern that excludes the entry, or null when it is kept
   */
  match(relPath: string, isDirectory: boolean): string | null;
}

export function createExcludeMatcher(
  extra: readonly string[] = [],
  defaults: readonly string[] = DEFAULT_EXCLUDES,
): ExcludeMatcher {
  const patterns = [...defaults, ...extra]
    .map(compile)
    .filter((p): p is CompiledPattern => p !== null);

  return {
    match(relPath, isDirectory) {
      const name = relPath.slice(relPath.lastIndexOf("/") + 1);
      let excludedBy: string | null = null;
      for (const p of patterns) {
        if (p.dirOnly && !isDirectory) continue;
        if (p.regex.test(p.nameOnly ? name : relPath)) {
          excludedBy = p.negate ? null : p.source;
        }
      }
      return excludedBy;
    },
  };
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
