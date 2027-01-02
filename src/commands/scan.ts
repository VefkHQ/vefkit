import { lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { checkClaudeSettings, CLAUDE_PERMISSION_RULE_ID, isClaudeSettingsPath, scanClaudePermissions } from "../archive/claude-settings.js";
import {
  createExcludeMatcher,
  DEFAULT_EXCLUDES,
  formatSize,
  HARD_EXCLUDES,
  NOISE_EXCLUDES,
  parseSize,
  type ExcludeMatcher,
} from "../archive/exclude.js";
import { GitError, stagedBytes, stagedFiles, workTreeRoot } from "../archive/git.js";
import { formatSkippedSummary } from "../archive/run.js";
import {
  allowPatterns,
  buildSecretRules,
  disabledRulesNotice,
  findingPlace,
  redactText,
  setRedactionRules,
  suppressedNotice,
  scanFile as scanBytes,
  SECRET_RULES,
  type SecretsConfig,
  type FileScan,
  type SecretFinding,
  type SecretRule,
} from "../archive/secrets.js";
import { scanLargeText } from "../archive/scan-large.js";
import { walkSource, type SkippedEntry } from "../archive/sync.js";
import {
  applyBaseline,
  baselineBase,
  baselineEntries,
  baselineFingerprint,
  baselineName,
  BASELINE_FILE,
  mergeBaseline,
  readBaseline,
  STDIN_NAME,
  writeBaseline,
  type BaselineApplied,
  type BaselineEntry,
} from "../baseline.js";
import { ConfigError, expandHome, loadConfig } from "../config.js";
import { parseFormat, scanReport, toJson } from "../output.js";
import { portable, printable, printablePath } from "../printable.js";
import { scanOnThreads, type ScanJob, type workerCount } from "../scan-pool.js";
import { scanSarif } from "../sarif.js";
import type { Command, OptionSpec } from "./types.js";

const options = {
  exclude: { type: "string", short: "e", multiple: true },
  "as-archive": { type: "boolean" },
  gitignore: { type: "boolean" },
  staged: { type: "boolean" },
  "max-size": { type: "string" },
  verbose: { type: "boolean", short: "v" },
  format: { type: "string", value: ["text", "json", "sarif"] },
  "write-baseline": { type: "boolean" },
  baseline: { type: "string", value: "file" },
  "no-baseline": { type: "boolean" },
  config: { type: "string", short: "c", value: "file" },
  help: { type: "boolean", short: "h" },
} as const satisfies Readonly<Record<string, OptionSpec>>;

const MAX_FILE_SIZE = parseSize("10MB");
/** An ignore file is configuration, not content: bound how much of it is read. */
export const MAX_GITIGNORE_SIZE = parseSize("1MB");

/**
 * Names whose content is a credential a secret scan must not miss even when a
 * .gitignore prunes the folder holding them. Derived from the same protected
 * list archive uses (#113/#114/#141) so the two stay in sync. `.git` is left
 * out on purpose: git metadata is noise, never a credential, and must stay
 * excluded. This only widens what `scan --gitignore` looks at — archive's hard
 * excludes and its `enforceProtected` default are untouched.
 */
const CREDENTIAL_NAME_PATTERNS: readonly string[] = HARD_EXCLUDES.filter(
  (p) => !p.startsWith("!") && p.trim() !== ".git",
);

function isGitMetadataName(name: string): boolean {
  // Windows ignores trailing dots and spaces, so `.git.` is `.git` too.
  return name.replace(/[. ]+$/g, "").toLowerCase() === ".git";
}

function isSshName(name: string): boolean {
  return name.replace(/[. ]+$/g, "").toLowerCase() === ".ssh";
}

export interface ParsedGitignore {
  /** lines the exclude matcher understands, in file order (last match wins) */
  patterns: string[];
  /** lines the matcher cannot express, reported with --verbose */
  unsupported: string[];
}

/**
 * Reads the gitignore subset the exclude matcher understands: `*`, `**`,
 * `?`, a trailing `/` (directory only), a leading `/` (root anchored) and a
 * leading `!` (re-include). Comments and blank lines are dropped. Lines with
 * character classes (`[abc]`, `[a-z]`) or backslash escapes are *not* matched
 * literally by the matcher, so they are left out and reported instead of
 * silently behaving differently from git.
 */
export function parseGitignore(content: string): ParsedGitignore {
  const patterns: string[] = [];
  const unsupported: string[] = [];
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (/[\[\]\\]/.test(trimmed)) {
      unsupported.push(trimmed);
      continue;
    }
    patterns.push(trimmed);
  }
  return { patterns, unsupported };
}

interface GitignoreRead extends ParsedGitignore {
  /** set when the file exists but was not applied (too large or unreadable) */
  notice?: string;
}

function readError(err: unknown): string {
  return `could not read (${(err as NodeJS.ErrnoException).code ?? "error"})`;
}

function readRootGitignore(folder: string): GitignoreRead {
  const file = path.join(folder, ".gitignore");
  const stat = statSync(file, { throwIfNoEntry: false });
  if (!stat) return { patterns: [], unsupported: [] }; // no ignore file is normal
  if (!stat.isFile()) return { patterns: [], unsupported: [], notice: "not a regular file" };
  if (stat.size > MAX_GITIGNORE_SIZE) {
    return {
      patterns: [],
      unsupported: [],
      notice: `larger than ${formatSize(MAX_GITIGNORE_SIZE)} (${stat.size} B)`,
    };
  }
  try {
    return parseGitignore(readFileSync(file, "utf8"));
  } catch (err) {
    // Unlike a missing file, an unreadable one is not "nothing to apply": the
    // caller reports it so the run cannot look clean for the wrong reason.
    return { patterns: [], unsupported: [], notice: readError(err) };
  }
}

export interface ScanResult {
  /** text files whose content was read and checked; binary and unreadable files are in `skipped` */
  scanned: number;
  skipped: SkippedEntry[];
  /** files with at least one finding; `file` is the path as it is printed */
  secrets: { file: string; findings: SecretFinding[] }[];
  /** paths nobody looked inside: over the size cap, unreadable, or a gzip, tar or ZIP that could not be read in full; also in `skipped` */
  unscanned: { file: string; reason: string }[];
  /** findings dropped by the built-in sample filter or `secrets.allowPatterns` */
  suppressed: number;
}

/** Adds the scan of one file (or standard input) to the result, under the name it is printed with. */
function record(result: ScanResult, file: string, found: FileScan): void {
  result.suppressed += found.suppressed;
  // a binary or non-UTF-8 file is not counted as scanned, but a token found in it is still reported
  if (found.findings.length) result.secrets.push({ file, findings: found.findings });
  if (found.unscanned === null) {
    result.scanned++;
    return;
  }
  result.skipped.push({ rel: file, reason: found.unscanned });
  if (found.unscanned !== "binary" && found.unscanned !== "not text") result.unscanned.push({ file, reason: found.unscanned });
}

function tooLarge(size: number, limit: number = MAX_FILE_SIZE): string {
  return `larger than ${formatSize(limit)} (${formatSize(size)})`;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/**
 * Runs the secret rules on folders and files. Needs no config and no git repo.
 * Folders are walked with the noise excludes plus `exclude`; with `asArchive`
 * the secret group is skipped too, as `vefkit archive` would skip it. When
 * `gitignore` is set, each folder's root `.gitignore` adds its patterns as
 * extra excludes. A regular file named directly is always scanned. Symlinks are
 * never followed, and what could not be read is reported as skipped.
 */
export function scanPaths(
  paths: readonly string[],
  cwd: string,
  exclude: readonly string[] = [],
  asArchive = false,
  gitignore = false,
  /** called for every `.gitignore` line the matcher cannot express */
  onUnsupportedGitignore?: (where: string, pattern: string) => void,
  /** called when a `.gitignore` exists but cannot be applied (too large or unreadable) */
  onGitignoreNotice?: (where: string, reason: string) => void,
  /** the secret rules to scan with (custom and disabled rules from a config) */
  rules: readonly SecretRule[] = SECRET_RULES,
  /** levels of base64 to decode (`archive.decodeDepth`) */
  decodeDepth?: number,
  /** `secrets` config, applied to the dedicated Claude permissions check too */
  secrets?: SecretsConfig,
  /** where the content of a file is checked: see `scanPathsParallel` */
  phase: { collect?: (abs: string, size: number) => void; done?: ReadonlyMap<string, FileScan> } = {},
  /** larger files are not checked; of those over 10 MB only text is, a piece at a time */
  maxSize: number = MAX_FILE_SIZE,
): ScanResult {
  const baseMatcher = createExcludeMatcher(exclude, asArchive ? DEFAULT_EXCLUDES : NOISE_EXCLUDES);
  const credentialMatcher = createExcludeMatcher(CREDENTIAL_NAME_PATTERNS, []);
  const result: ScanResult = { scanned: 0, skipped: [], secrets: [], unscanned: [], suppressed: 0 };
  const seen = new Set<string>();
  const display = (abs: string) => {
    const rel = path.relative(cwd, abs);
    return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel : abs;
  };
  const scanFile = (abs: string, size: number) => {
    if (seen.has(abs)) return;
    seen.add(abs);
    if (phase.collect) return phase.collect(abs, size);
    const ready = phase.done?.get(abs);
    if (ready) return record(result, display(abs), ready);
    let buf: Buffer;
    try {
      if (size > MAX_FILE_SIZE) {
        const found = scanLargeText(abs, rules, decodeDepth);
        if (found) record(result, display(abs), found);
        else result.skipped.push({ rel: display(abs), reason: `${tooLarge(size)}, not plain text` });
        return;
      }
      buf = readFileSync(abs);
    } catch (err) {
      result.skipped.push({ rel: display(abs), reason: readError(err) });
      return;
    }
    // the same check `vefkit archive` runs: gzip, tar and ZIP are opened in memory first
    record(result, display(abs), scanBytes(buf, MAX_FILE_SIZE, true, rules, decodeDepth));
  };

  /**
   * A folder ignored by .gitignore is normally pruned. Walk it only for the
   * protected credential names so a `secrets/` line cannot hide `secrets/.env`
   * or `sub/id_rsa`. Everything else in it stays ignored; `.git` metadata is
   * never walked and symlinks are never followed. An explicit `-e` from the
   * user still wins here: only .gitignore is being overridden, never the
   * caller's own excludes.
   */
  const walkIgnoredForCredentials = (
    dir: string,
    insideSsh: boolean,
    relDir: string,
    userMatcher: ExcludeMatcher,
    rootName: string,
  ) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return; // an unreadable ignored folder is already reported by the main walk
    }
    for (const entry of entries) {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      const abs = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (userMatcher.match(rel, entry.isDirectory(), rootName)) continue; // an explicit -e still wins
      if (entry.isDirectory()) {
        if (isGitMetadataName(entry.name)) continue;
        walkIgnoredForCredentials(abs, insideSsh || isSshName(entry.name), rel, userMatcher, rootName);
        continue;
      }
      if (!entry.isFile()) continue;
      // Inside .ssh every file is a credential (config, known_hosts, keys, ...).
      if (!insideSsh && !credentialMatcher.match(rel, false, rootName)) continue;
      const stat = lstatSync(abs, { throwIfNoEntry: false });
      if (!stat || !stat.isFile()) continue;
      if (stat.size > maxSize) {
        result.skipped.push({ rel: display(abs), reason: tooLarge(stat.size, maxSize) });
        continue;
      }
      scanFile(abs, stat.size);
    }
  };

  for (const given of paths) {
    const abs = path.resolve(cwd, expandHome(given));
    // lstat on purpose: like `vefkit archive`, scan never follows a symlink
    let stat;
    try {
      stat = lstatSync(abs, { throwIfNoEntry: false });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "EACCES" && code !== "EPERM") throw err;
      // a folder above the path does not let this user in: say so by name and go on with the rest
      result.skipped.push({ rel: display(abs), reason: readError(err) });
      continue;
    }
    if (!stat) throw new ConfigError(`path does not exist: ${given}`);
    if (stat.isSymbolicLink()) {
      result.skipped.push({ rel: display(abs), reason: "symlink" });
    } else if (stat.isDirectory()) {
      let matcher = baseMatcher;
      let reasonForExclude = (pattern: string) => `excluded by ${pattern}`;
      let onExcludedDir: ((rel: string, dirAbs: string, pattern: string) => void) | undefined;
      if (gitignore) {
        // Only the root .gitignore of each folder is read. No git command and
        // no git repo are involved, and nested/global ignore files are out of
        // scope. Patterns are appended so their relative order (and `!`) is
        // preserved and the last match wins.
        const parsed = readRootGitignore(abs);
        const where = display(path.join(abs, ".gitignore"));
        if (parsed.notice) onGitignoreNotice?.(where, parsed.notice);
        for (const pattern of parsed.unsupported) onUnsupportedGitignore?.(where, pattern);
        const ignored = new Set(parsed.patterns);
        // --gitignore only adds the .gitignore patterns on top of scan's normal
        // matcher. User `-e` patterns come last so explicit excludes win, and no
        // negated protected-name list is appended: that used to re-include
        // `.git` and override a user's own `-e .env`.
        const augmented = createExcludeMatcher(
          [...parsed.patterns, ...exclude],
          asArchive ? DEFAULT_EXCLUDES : NOISE_EXCLUDES,
        );
        // A protected credential name is scanned at every level, even when a
        // .gitignore line names it directly (a bare `.env` or a `*.pem` glob).
        // Decide those files with the normal scan matcher only — noise plus the
        // caller's own `-e` — so an ignore line cannot hide them while an
        // explicit exclude still wins. This is the same `baseMatcher` the
        // ignored-folder walk below uses, so both levels behave identically.
        matcher = {
          match(rel, isDir, rootName) {
            if (!isDir && credentialMatcher.match(rel, false, rootName)) return baseMatcher.match(rel, isDir, rootName);
            return augmented.match(rel, isDir, rootName);
          },
          matchProtected: (rel, isDir, rootName) => augmented.matchProtected(rel, isDir, rootName),
        };
        reasonForExclude = (pattern) => (ignored.has(pattern) ? "ignored by .gitignore" : `excluded by ${pattern}`);
        onExcludedDir = (rel, dirAbs, pattern) => {
          if (!ignored.has(pattern)) return; // only folders skipped because of .gitignore
          if (isGitMetadataName(path.basename(dirAbs))) return; // never walk git internals
          walkIgnoredForCredentials(dirAbs, isSshName(path.basename(dirAbs)), rel, baseMatcher, path.basename(abs));
        };
      }
      const skipped: SkippedEntry[] = [];
      // The only caller that opts out of walkSource's protection: a scanner
      // must look at `.env`, `*.pem`, `id_rsa*` and similar names, otherwise a
      // folder holding a leaked key could report a clean scan. By default they
      // are walked; `--as-archive` puts the secret group back on the skip list.
      walkSource(
        abs,
        matcher,
        maxSize,
        (_rel, file, size) => {
          // Git metadata is never content. Even a `!.git/` line in a
          // .gitignore must not pull `.git/config` back into the scan — git
          // itself never un-ignores .git, so neither do we (#155).
          const rel = path.relative(abs, file).split(path.sep).join("/");
          if (rel.split("/").some((part) => isGitMetadataName(part))) return;
          scanFile(file, size);
        },
        skipped,
        (rel, err, kind) => skipped.push({ rel: kind === "file" ? rel : rel ? `${rel}/` : ".", reason: readError(err) }),
        false,
        reasonForExclude,
        onExcludedDir,
      );
      for (const entry of skipped) result.skipped.push({ ...entry, rel: display(path.join(abs, entry.rel)) });

      // Claude Code's "Don't ask again" approvals live in permissions.allow
      // command strings. The ordinary walk above applies the secret rules to
      // these JSON files; this dedicated check adds entries whose command
      // embeds a credential the rules do not recognise. Each entry is its own
      // unit and is reported by key path. An explicit -e still wins, but a
      // .gitignore line or --as-archive must not hide the check.
      const settingsMatcher = createExcludeMatcher(exclude, []);
      if (!secrets?.disabledRules.includes(CLAUDE_PERMISSION_RULE_ID)) {
        const scannedSettings = scanClaudePermissions(abs, {
          allow: allowPatterns(secrets),
          seenDigests: (rel) =>
            new Set(
              result.secrets
                .find((s) => s.file === display(path.join(abs, rel)))
                ?.findings.map((f) => f.digest)
                .filter((d): d is string => Boolean(d)) ?? [],
            ),
        });
        result.suppressed += scannedSettings.suppressed;
        for (const group of scannedSettings.groups) {
          if (settingsMatcher.match(group.file, false) || settingsMatcher.match(".claude", true)) continue;
          const file = display(path.join(abs, group.file));
          let existing = result.secrets.find((s) => s.file === file);
          for (const finding of group.findings) {
            if (existing?.findings.some((f) => f.rule === finding.rule && f.entry === finding.entry)) continue;
            if (!existing) {
              existing = { file, findings: [] };
              result.secrets.push(existing);
            }
            existing.findings.push(finding);
          }
        }
      }
    } else if (!stat.isFile()) {
      result.skipped.push({ rel: display(abs), reason: "not a regular file" });
    } else if (stat.size > maxSize) {
      result.skipped.push({ rel: display(abs), reason: tooLarge(stat.size, maxSize) });
    } else {
      scanFile(abs, stat.size);
    }
  }
  // Too large or unreadable means nobody looked inside: list those by name, so
  // the run cannot call itself clean. Excludes and symlinks are choices, not gaps.
  const listed = new Set(result.unscanned.map((entry) => entry.file));
  for (const { rel, reason } of result.skipped) {
    if (listed.has(rel) || !/^(?:larger than|could not read) /.test(reason)) continue;
    listed.add(rel);
    result.unscanned.push({ file: rel, reason });
  }
  return result;
}

/**
 * `scanPaths` with the files spread over threads when there is enough to scan.
 * The paths are walked twice: once to list the files, and once more, after the
 * threads have checked them, to build the report. The second walk is the plain
 * `scanPaths`, so findings, order and counts are the same by construction, and
 * a file that has no result by then (new, or unreadable) is checked right there.
 * The threads build their rules from `secrets`, so `rules` must come from it too.
 */
export async function scanPathsParallel(
  args: Parameters<typeof scanPaths>,
  /** threads to use for this many bytes and files; injected in tests */
  count?: typeof workerCount,
): Promise<ScanResult> {
  const [paths, cwd, exclude, asArchive, gitignore, onUnsupported, onNotice, rules, decodeDepth, secrets, , maxSize] = args;
  const jobs: ScanJob[] = [];
  const collect = (file: string, size: number) => {
    jobs.push({ key: file, input: size > MAX_FILE_SIZE ? { large: file } : { file }, size });
  };
  scanPaths(paths, cwd, exclude, asArchive, gitignore, undefined, undefined, rules, decodeDepth, secrets, { collect }, maxSize);
  const done = await scanOnThreads(jobs, { secrets, maxBytes: MAX_FILE_SIZE, decodeDepth }, count);
  return scanPaths(paths, cwd, exclude, asArchive, gitignore, onUnsupported, onNotice, rules, decodeDepth, secrets, { done }, maxSize);
}

/**
 * Runs the secret rules on what `git commit` is about to record: the staged
 * content of every added or changed file in the repo, never the files on disk.
 * Like files named directly, staged files are always scanned; only `exclude`
 * leaves some out. `files` lists every staged path, for the baseline.
 */
export function scanStaged(
  cwd: string,
  exclude: readonly string[] = [],
  rules: readonly SecretRule[] = SECRET_RULES,
  decodeDepth?: number,
  secrets?: SecretsConfig,
): { result: ScanResult; files: string[] } {
  let root: string;
  try {
    root = workTreeRoot(cwd);
  } catch (err) {
    if (err instanceof GitError) throw new ConfigError(`--staged needs a git repository (${err.message})`);
    throw err;
  }
  const matcher = createExcludeMatcher(exclude, []);
  const excludedBy = (rel: string) => {
    const parts = rel.split("/");
    for (let i = 1; i <= parts.length; i++) {
      const pattern = matcher.match(parts.slice(0, i).join("/"), i < parts.length, path.basename(root));
      if (pattern) return pattern;
    }
    return null;
  };
  const result: ScanResult = { scanned: 0, skipped: [], secrets: [], unscanned: [], suppressed: 0 };
  const files: string[] = [];
  for (const staged of stagedFiles(cwd)) {
    const abs = path.join(root, staged.path);
    // always relative ("../a.md" from a subfolder): an absolute path would end up in a baseline
    const file = path.relative(cwd, abs);
    files.push(abs);
    const notChecked = (reason: string) => {
      result.skipped.push({ rel: file, reason });
      result.unscanned.push({ file, reason });
    };
    const pattern = excludedBy(staged.path);
    if (pattern) {
      result.skipped.push({ rel: file, reason: `excluded by ${pattern}` });
    } else if (staged.kind === "unmerged") {
      notChecked("unresolved merge conflict");
    } else if (staged.kind !== "file") {
      result.skipped.push({ rel: file, reason: staged.kind });
    } else if (staged.size > MAX_FILE_SIZE) {
      notChecked(tooLarge(staged.size));
    } else {
      const buf = stagedBytes(cwd, staged.path);
      const found = scanBytes(buf, MAX_FILE_SIZE, true, rules, decodeDepth);
      if (isClaudeSettingsPath(staged.path) && !secrets?.disabledRules.includes(CLAUDE_PERMISSION_RULE_ID)) {
        const checked = checkClaudeSettings(buf, {
          allow: allowPatterns(secrets),
          seenDigests: new Set(found.findings.flatMap((f) => (f.digest ? [f.digest] : []))),
        });
        found.findings.push(...checked.findings);
        found.suppressed += checked.suppressed;
      }
      record(result, file, found);
    }
  }
  return { result, files };
}

/** Reads standard input to the end, refusing it as soon as it passes `limit`. */
async function readStdinBounded(input: AsyncIterable<Uint8Array | string>, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of input) {
    const buf = Buffer.from(chunk);
    total += buf.length;
    if (total > limit) {
      throw new ConfigError(`standard input is larger than ${formatSize(limit)}; nothing was scanned`);
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

function sizeOption(value: string): number {
  try {
    return parseSize(value);
  } catch (err) {
    throw new ConfigError(`--max-size: ${(err as Error).message}`);
  }
}

export const scanCommand: Command = {
  name: "scan",
  summary: "Run the secret rules on any folder or file; no config or git repo needed",
  usage: `Usage: vefkit scan [path...] [options]

Scans folders and files for secrets with the same rules "vefkit archive" uses
and reports file, line and rule with the value redacted. Nothing is written.
Without a path the current folder is scanned. A path of "-" reads standard
input (reported as "(stdin)"), e.g. pbpaste | vefkit scan -. Standard input
over 10 MB is refused, and it is not read when nothing is piped in.

Folders are walked with the noise excludes (.git, node_modules, build output,
media, archives) and files over 10 MB (see --max-size) are not checked. .env files, key files,
.npmrc, .netrc, agent login files and raw .jsonl transcripts are scanned. Use --as-archive to skip
them the way "vefkit archive" does, e.g. to preview what archive would block.
A file named directly is always scanned. Symlinks are never followed. Binary
files and files that cannot be read are counted as skipped, not as scanned.
The text inside gzip, tar and ZIP files (.docx, .xlsx) is checked, one level deep.
Files over 10 MB and paths that cannot be read are listed by name, and the
run is then not reported as clean.
A vefkit.config.json in the folder is not read.

--staged scans what "git commit" is about to record instead: the staged content
of every added or changed file in the repo, not the files on disk. Use it in a
git pre-commit hook. It takes no path; -e patterns are matched from the top of
the repo.

The permissions.allow entries in .claude/settings.local.json and
.claude/settings.json are checked as commands in their own right. A command
that embeds a credential is reported by its key path (permissions.allow[0]),
never by printing the command or the credential. These files are only read,
never rewritten.

--gitignore adds each scanned folder's root .gitignore patterns to that
folder's excludes; files they ignore are skipped with the reason
"ignored by .gitignore". It is off by default: an ignored file can still hold
a live secret. Only the root .gitignore is read (not nested or global ones),
no git command runs and no git repo is needed. A file named directly as a path
is always scanned. An explicit -e pattern wins over a .gitignore line; among
.gitignore lines themselves the last match wins (leading "!" re-includes).
Protected credential files such as .env or id_rsa are always scanned, both
when .gitignore names them directly and when a folder containing them is
ignored (e.g. secrets/); git metadata is never walked. Unsupported patterns
(character classes, backslash escapes) are ignored and listed with --verbose.
A .gitignore over 1 MB, or one that cannot be read, is not applied and is
reported in the output.

Options:
  -e, --exclude <pattern>  skip matching files or folders; can be repeated
      --as-archive         also skip secret files and transcripts, as archive does
      --gitignore          apply each folder's root .gitignore as extra excludes
      --staged             scan what is staged in git, not the files on disk
      --max-size <size>    check files up to this size (default: 10MB), e.g. 2GB;
                           over 10 MB only plain text, read a piece at a time
  -v, --verbose            list every skipped file
      --format <text|json|sarif>
                           report for people (default), one JSON document,
                           or SARIF 2.1.0 for code scanning
      --write-baseline     write the findings to .vefkit-baseline.json (rule, path and
                           a fingerprint; no secret, no preview) and exit 0
      --baseline <path>    report only findings not in this baseline file
                           (default: .vefkit-baseline.json when it exists)
      --no-baseline        ignore the baseline file
  -c, --config <path>      apply the "secrets" section of this config file
                           (custom and disabled rules); nothing else is read
  -h, --help               show this help

A baseline hides the findings it lists until the secret is changed or removed;
it does not make them safe. Rotate them. Entries nothing matches any more are
listed as resolved, with a hint to rewrite the baseline. A finding stays hidden
when its file is renamed. Paths in a baseline are relative to the folder scan
runs in, or to the folder of the baseline when that is further up.

Exit codes: 0 clean, 1 secrets found, 2 usage error.`,

  options,
  positionals: "file",

  async run({ argv, cwd, log, stdin }) {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options,
    });
    if (values.help) {
      log(this.usage);
      return 0;
    }
    const format = parseFormat(values.format, ["text", "json", "sarif"]);

    // A config is read only when it is named: scan stays usable in any folder, with no surprises.
    const loaded = values.config ? await loadConfig(cwd, values.config) : undefined;
    const secrets = loaded?.secrets;
    const weakened = disabledRulesNotice(secrets);
    const rules = buildSecretRules(secrets);
    setRedactionRules(rules);
    const mask = (s: string) => redactText(s, rules);
    const unsupported: { where: string; pattern: string }[] = [];
    const notices: { where: string; reason: string }[] = [];
    // "-" is standard input, not a path: it is read below, after the paths.
    const readsStdin = positionals.includes("-");
    let roots = positionals.length ? positionals.filter((p) => p !== "-") : ["."];
    const input = stdin ?? (readsStdin ? (process.stdin as AsyncIterable<Uint8Array | string>) : undefined);
    if (readsStdin && (input as NodeJS.ReadStream | undefined)?.isTTY) {
      throw new ConfigError('"-" reads standard input, but nothing is piped in; try: pbpaste | vefkit scan -');
    }
    const writing = values["write-baseline"] === true;
    if (writing && (format !== "text" || values["no-baseline"])) {
      throw new ConfigError("--write-baseline cannot be combined with --format json|sarif or --no-baseline");
    }
    if (values["no-baseline"] && values.baseline) throw new ConfigError("--baseline and --no-baseline cannot be combined");
    if (values.staged && (positionals.length || values["as-archive"] || values.gitignore)) {
      throw new ConfigError("--staged scans everything that is staged; it cannot be combined with a path, --as-archive or --gitignore");
    }
    if (values["max-size"] !== undefined && (values.staged || readsStdin)) {
      throw new ConfigError('--max-size is for files on disk; it cannot be combined with --staged or "-"');
    }
    const maxSize = values["max-size"] === undefined ? MAX_FILE_SIZE : sizeOption(values["max-size"]);
    const baselinePath = path.resolve(cwd, values.baseline ?? BASELINE_FILE);
    const base = baselineBase(baselinePath, cwd);
    const baselineShown = values.baseline ?? BASELINE_FILE;
    let scanned: ScanResult;
    if (values.staged) {
      const staged = scanStaged(cwd, values.exclude ?? [], rules, loaded?.archive?.decodeDepth, secrets);
      if (staged.files.length === 0 && format === "text") {
        log("✓ Secret scan: nothing to check, no added or changed file is staged.");
        return 0;
      }
      scanned = staged.result;
      roots = staged.files; // the baseline speaks only for the files this run looked at
    } else {
      scanned = await scanPathsParallel([
        roots,
        cwd,
        values.exclude ?? [],
        values["as-archive"] ?? false,
        values.gitignore === true,
        (where, pattern) => {
          unsupported.push({ where, pattern });
        },
        (where, reason) => {
          notices.push({ where, reason });
        },
        rules,
        loaded?.archive?.decodeDepth,
        secrets,
        undefined,
        maxSize,
      ]);
    }
    if (readsStdin && input) {
      const buf = await readStdinBounded(input, MAX_FILE_SIZE);
      record(scanned, STDIN_NAME, scanBytes(buf, MAX_FILE_SIZE, true, rules, loaded?.archive?.decodeDepth));
    }
    if (writing) {
      let entries = baselineEntries(scanned.secrets.map((s) => ({ ...s, file: baselineName(s.file, cwd, base) })));
      let old: BaselineEntry[] | undefined;
      // a partial run keeps the entries for files it did not check
      if (statSync(baselinePath, { throwIfNoEntry: false })?.isFile()) {
        old = readBaseline(baselinePath);
        // entries an older version wrote from this subfolder are replaced by the ones with the full path
        const renamed = new Set(
          base === cwd ? [] : scanned.secrets.flatMap((s) => s.findings.map((f) => baselineFingerprint(f.rule, s.file, f.digest ?? ""))),
        );
        entries = mergeBaseline(old.filter((e) => !renamed.has(e.fingerprint)), entries, roots, scanned.skipped, cwd, base);
      }
      // what is accepted here for the first time; a renamed file or a renamed rule is not
      const added = old && applyBaseline(scanned.secrets, old, roots, scanned.skipped, cwd, base).secrets;
      writeBaseline(baselinePath, entries);
      log(`Wrote ${entries.length} ${entries.length === 1 ? "entry" : "entries"} to ${printablePath(mask(baselineShown))}. It hides these findings until the secret changes or is removed: rotate them.`);
      if (added?.length) {
        log(`! New in the baseline, not accepted before (${added.reduce((n, s) => n + s.findings.length, 0)}):`);
        for (const { file, findings } of added) {
          for (const f of findings) log(`    ${printablePath(mask(file))}  ${findingPlace(f)}  [${f.rule}]`);
        }
      }
      if (scanned.unscanned.length) log(`! ${plural(scanned.unscanned.length, "path")} not checked, so not in the baseline.`);
      return 0;
    }
    let applied: BaselineApplied | undefined;
    if (!values["no-baseline"] && (values.baseline !== undefined || statSync(baselinePath, { throwIfNoEntry: false })?.isFile())) {
      applied = applyBaseline(scanned.secrets, readBaseline(baselinePath), roots, scanned.skipped, cwd, base);
    }
    const result: ScanResult = applied ? { ...scanned, secrets: applied.secrets } : scanned;
    if (format === "sarif") {
      log(scanSarif(result, rules));
      return result.secrets.length ? 1 : 0;
    }
    if (format === "json") {
      const report = scanReport(result, notices, secrets?.disabledRules);
      log(
        toJson(
          applied
            ? { ...report, baseline: { file: portable(mask(baselineShown)), suppressed: applied.suppressed, resolved: applied.resolved.map((e) => ({ rule: e.rule, file: mask(e.path) })), moved: applied.moved.map((e) => ({ rule: e.rule, file: mask(e.file), from: mask(e.from) })) } }
            : report,
        ),
      );
      return result.secrets.length ? 1 : 0;
    }
    if (weakened) log(`! ${weakened}`);
    const counts = `${plural(result.scanned, "file")} scanned, ${result.skipped.length} skipped`;

    if (result.secrets.length) {
      const total = result.secrets.reduce((n, f) => n + f.findings.length, 0);
      log(`✗ Secret scan: ${plural(total, "finding")} in ${plural(result.secrets.length, "file")}. ${counts}.`);
      const seenRotate = new Set<string>();
      for (const file of result.secrets) {
        log(`  ${printablePath(mask(file.file))}`);
        for (const f of file.findings) {
          log(`    ${findingPlace(f)}: ${f.description} [${f.rule}]  ${f.preview}`);
        }
      }
      for (const file of result.secrets) {
        for (const f of file.findings) {
          if (f.rotate && !seenRotate.has(f.rule)) {
            seenRotate.add(f.rule);
            log(`    rotate ${f.description}: ${f.rotate}`);
          }
        }
      }
    } else if (result.unscanned.length) {
      // "clean" would hide the files that were never checked
      log(`! Secret scan: no secrets in the files it could check, but ${plural(result.unscanned.length, "path")} not checked. ${counts}.`);
    } else if (result.scanned === 0) {
      // Nothing was read (every path was binary, empty or skipped), so "clean" would claim a check that never ran
      log(`! Secret scan: nothing was checked. ${counts}.`);
    } else {
      log(`✓ Secret scan: clean. ${counts}.`);
    }
    const letThrough = suppressedNotice(result.suppressed, secrets);
    if (letThrough) log(`  ${letThrough}.`);
    // A .gitignore we could not apply is a blind spot, so say so without
    // --verbose and without changing the summary line above.
    for (const { where, reason } of notices) {
      log(`! ${printablePath(mask(where))} was not applied (${mask(reason)}); its patterns were ignored.`);
    }
    if (applied) {
      log(`  ${plural(applied.suppressed, "finding")} suppressed by baseline ${printablePath(mask(baselineShown))}.`);
      if (applied.resolved.length) {
        log(`  Resolved, no longer found (${applied.resolved.length}):`);
        for (const e of applied.resolved) log(`    ${printablePath(mask(e.path))}  [${e.rule}]`);
      }
      if (applied.moved.length) {
        log(`  In a renamed file, still suppressed (${applied.moved.length}):`);
        for (const e of applied.moved) log(`    ${printablePath(mask(e.from))} -> ${printablePath(mask(e.file))}  [${e.rule}]`);
      }
      if (applied.resolved.length || applied.moved.length) {
        const how = !applied.moved.length ? "without them" : !applied.resolved.length ? "with the new names" : "without the resolved ones, with the new names";
        const option = values.baseline === undefined ? "" : ` --baseline ${printablePath(mask(values.baseline))}`;
        log(`  Run vefkit scan --write-baseline${option} to rewrite the baseline ${how}.`);
        if (result.secrets.length) log("  Fix the findings above first: rewriting the baseline accepts them too.");
      }
    }
    if (result.unscanned.length) {
      log(`  Not checked for secrets (listed by name):`);
      for (const file of result.unscanned) log(`    ${printablePath(mask(file.file))}  (${mask(file.reason)})`);
      // a file that is over the limit and not plain text stays unchecked with any limit
      const larger = result.unscanned.some(({ reason }) => /^larger than [^,]*$/.test(reason));
      if (larger && !values.staged) log(`  To check large text files too, such as transcripts, raise the limit: --max-size 2GB`);
    }
    if (result.skipped.length) {
      log(formatSkippedSummary(result.skipped));
      if (values.verbose) for (const entry of result.skipped) log(`    - ${printablePath(mask(entry.rel))}  (${mask(entry.reason)})`);
    }
    if (values.verbose && unsupported.length) {
      log("  .gitignore patterns not applied (unsupported by vefkit):");
      for (const { where, pattern } of unsupported) log(`    - ${printablePath(mask(where))}: ${printable(mask(pattern))}`);
    }
    if (result.secrets.length) {
      log("");
      log("  Remove or rotate the secret. For a false positive, add vefkit-allow to the line.");
    }
    return result.secrets.length ? 1 : 0;
  },
};
