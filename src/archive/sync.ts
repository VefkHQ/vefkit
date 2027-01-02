import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  rmdirSync,
  utimesSync,
  writeFileSync,
  type Stats,
} from "node:fs";
import path from "node:path";
import { ConfigError, type ArchiveConfig, type ArchiveSource } from "../config.js";
import { createExcludeMatcher, formatSize, isProtectedPath, type ExcludeMatcher } from "./exclude.js";
import type { PageJob, ScanJob } from "../scan-pool.js";
import { scanFile, scanText, SECRET_RULES, type FileScan, type SecretFinding, type SecretRule } from "./secrets.js";
import type { SessionCoverage } from "./session-coverage.js";
import type { SessionCache } from "./session-cache.js";
import { pageJobs, pagePath, planSessions, type SessionInput } from "./session-plan.js";
import type { PageResult } from "./session-render.js";

/** An archive destination passes through a symlink. Not a ConfigError: the CLI maps it to exit code 3. */
export class SymlinkError extends Error {
  override name = "SymlinkError";
}

export type PlannedFile = {
  /** path relative to the archive repo, `/`-separated */
  rel: string;
  dest: string;
  size: number;
} & ({ src: string; content?: never } | { content: Buffer; src?: never });

export interface SkippedEntry {
  /** path relative to the source root */
  rel: string;
  reason: string;
  /** A selected session failed to convert, distinct from a walk exclusion. */
  conversion?: true;
}

export interface SourcePlan {
  source: ArchiveSource;
  missing: boolean;
  add: PlannedFile[];
  modify: PlannedFile[];
  /** Only present for a Markdown source that was actually visited. */
  coverage?: SessionCoverage;
  /** files to delete from the archive (mirror mode), relative to the repo */
  remove: string[];
  /** the part of `remove` that comes back under a name git may take for the same file, e.g. `a.md` as `A.md` */
  renamed?: string[];
  /** files mirror mode left alone because the source has no file at all */
  keptForEmptySource?: number;
  /** files mirror mode left for one more run because git has no copy of them, relative to the repo */
  keptUncommitted?: string[];
  unchanged: number;
  skipped: SkippedEntry[];
  /** new and changed session pages with masked values (`onSecret: "redact"`), and how many each rule found */
  redacted?: {
    rel: string;
    rules: Record<string, number>;
    /** the archive held this page with a value in it, and Git history still does */
    wasArchived?: true;
  }[];
}

export interface FileFindings {
  /** path relative to the archive repo */
  rel: string;
  /** where the content was read from */
  file: string;
  findings: SecretFinding[];
}

function isInside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** Like lstat, but a path below a regular file is simply not there. */
function lstatIfAny(file: string): Stats | undefined {
  try {
    return lstatSync(file, { throwIfNoEntry: false });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOTDIR") return undefined;
    throw err;
  }
}

/** Equal for names that a file system may treat as one: macOS and Windows ignore case, macOS also Unicode form. */
const foldName = (rel: string) => rel.normalize("NFC").toLowerCase();

function sameContent(a: string, b: string): boolean {
  return readFileSync(a).equals(readFileSync(b));
}

/** The error for a path the walk cannot get at, with the system's code kept for callers that look at it. */
function unreadable(abs: string, err: NodeJS.ErrnoException): NodeJS.ErrnoException {
  const code = err.code ?? "error";
  const why = code === "EACCES" || code === "EPERM" ? "this user is not allowed in; check the permissions of the folder" : err.message;
  const out: NodeJS.ErrnoException = new Error(`cannot read ${abs} (${code}): ${why}, or leave the path out with "exclude"`);
  out.code = code;
  return out;
}

/** Walks a folder in name order, reporting kept files to `onFile` and everything left out to `skipped`. */
export function walkSource(
  root: string,
  matcher: ExcludeMatcher,
  maxFileSize: number,
  onFile: (rel: string, abs: string, size: number, mtimeMs: number) => void,
  skipped: SkippedEntry[],
  /**
   * When given, a folder that cannot be listed, or a file in a folder that can
   * be listed but not entered (`kind` "file"), is reported here and the walk
   * goes on; otherwise it throws an error that names the path.
   */
  onUnreadableDir?: (rel: string, err: NodeJS.ErrnoException, kind: "dir" | "file") => void,
  /**
   * Enforce the hard excludes that config cannot override (see HARD_EXCLUDES).
   * On by default: any caller that walks a folder has to opt out deliberately,
   * so a new command cannot accidentally archive or copy a protected file.
   * Only `scan` opts out, letting `!` re-includes bring names like `.env` or
   * `*.pem` back into a folder walk.
   */
  enforceProtected = true,
  /**
   * Optional override for the skip reason of an ordinary exclude match. The
   * default is `excluded by <pattern>`; callers that layer another source of
   * patterns on top (such as scan's `--gitignore`) can label those matches
   * differently, e.g. `ignored by .gitignore`.
   */
  reasonForExclude?: (pattern: string) => string,
  /**
   * Called for a directory left out by an ordinary exclude match, so a caller
   * can inspect it without changing the walk. `scan --gitignore` uses this to
   * look for protected credential files inside an ignored folder. The normal
   * behaviour (prune it) is unchanged when this is not supplied.
   */
  onExcludedDir?: (rel: string, abs: string, pattern: string) => void,
): void {
  const rootName = path.basename(path.resolve(root));
  const visit = (dir: string, relDir: string) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch (err) {
      if (!onUnreadableDir) throw unreadable(dir, err as NodeJS.ErrnoException);
      onUnreadableDir(relDir, err as NodeJS.ErrnoException, "dir");
      return;
    }
    for (const entry of entries) {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      const abs = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        skipped.push({ rel, reason: "symlink" });
        continue;
      }
      const isDir = entry.isDirectory();
      if (!isDir && !entry.isFile()) continue;
      // Hard excludes are on by default: they are checked first, override any
      // user pattern and can never be negated. Only callers that opt out (the
      // secret scan) skip them to look at `.env`, `*.pem`, `id_rsa*`, etc.
      if (enforceProtected) {
        const protectedBy = matcher.matchProtected(rel, isDir, rootName);
        if (protectedBy) {
          skipped.push({ rel: isDir ? `${rel}/` : rel, reason: `protected (${protectedBy})` });
          continue;
        }
      }
      const pattern = matcher.match(rel, isDir, rootName);
      if (pattern) {
        const reason = reasonForExclude ? reasonForExclude(pattern) : `excluded by ${pattern}`;
        skipped.push({ rel: isDir ? `${rel}/` : rel, reason });
        if (isDir) onExcludedDir?.(rel, abs, pattern);
        continue;
      }
      if (isDir) {
        visit(abs, rel);
        continue;
      }
      let stat;
      try {
        stat = lstatSync(abs);
      } catch (err) {
        // the folder lists its names but does not let this user in (mode 644, say)
        if (!onUnreadableDir) throw unreadable(abs, err as NodeJS.ErrnoException);
        onUnreadableDir(rel, err as NodeJS.ErrnoException, "file");
        continue;
      }
      if (stat.size > maxFileSize) {
        skipped.push({ rel, reason: `larger than ${formatSize(maxFileSize)} (${formatSize(stat.size)})` });
        continue;
      }
      onFile(rel, abs, stat.size, stat.mtimeMs);
    }
  };
  visit(root, "");
}

function listFiles(root: string): string[] {
  const out: string[] = [];
  const visit = (dir: string, relDir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) visit(path.join(dir, entry.name), rel);
      else out.push(rel);
    }
  };
  if (existsSync(root)) visit(root, "");
  return out;
}

/** Works out what a run would copy and delete. Does not touch the disk. */
export function planArchive(config: ArchiveConfig, secretRules?: readonly SecretRule[]): SourcePlan[] {
  const steps = planSteps(config, secretRules);
  let step = steps.next();
  while (!step.done) step = steps.next(undefined);
  return step.value;
}

/** `planArchive` that stops at every session source, so the caller can make its pages on threads. */
export function* planSteps(
  config: ArchiveConfig,
  secretRules?: readonly SecretRule[],
  cache?: SessionCache,
): Generator<{ pages: PageJob<SessionInput>[] }, SourcePlan[], { pages?: Map<SessionInput, PageResult> } | undefined> {
  const plans: SourcePlan[] = [];
  for (const source of config.sources) {
    const plan = yield* planSource(config, source, secretRules, cache);
    if (plan.remove.length && isEmptySource(source.from)) {
      plan.keptForEmptySource = plan.remove.length;
      plan.remove = [];
    }
    plans.push(plan);
  }
  return plans;
}

/** Files the system puts in a folder by itself. */
const SYSTEM_FILES = new Set([".DS_Store", ".localized", "Thumbs.db", "desktop.ini"]);

/**
 * True when there is no file at all below `dir`. That is what a disk that is not
 * connected or a folder that is not synced yet looks like, so mirror mode must
 * not take it for a folder whose files were deleted.
 */
function isEmptySource(dir: string): boolean {
  return readdirSync(dir, { withFileTypes: true }).every((entry) =>
    entry.isDirectory() ? isEmptySource(path.join(dir, entry.name)) : SYSTEM_FILES.has(entry.name));
}

function* planSource(
  config: ArchiveConfig,
  source: ArchiveSource,
  secretRules?: readonly SecretRule[],
  cache?: SessionCache,
): Generator<{ pages: PageJob<SessionInput>[] }, SourcePlan, { pages?: Map<SessionInput, PageResult> } | undefined> {
  const matcher = createExcludeMatcher(config.exclude);
  const plan: SourcePlan = {
    source,
    missing: false,
    add: [],
    modify: [],
    remove: [],
    unchanged: 0,
    skipped: [],
  };
  if (!existsSync(source.from) || !lstatSync(source.from).isDirectory()) {
    plan.missing = true;
    return plan;
  }
  // Refuse a source whose path contains a git/SSH metadata folder at any
  // depth, even if a config reached here without parseArchiveConfig's
  // validation (the hard excludes only protect entries below the root).
  if (isProtectedPath(source.from)) {
    throw new ConfigError(`source must not contain a .git or .ssh folder: ${source.from}`);
  }

  const destRoot = path.join(config.repo, source.to);
  if (isInside(destRoot, source.from) || isInside(source.from, destRoot)) {
    throw new Error(
      `source "${source.from}" and its archive target "${destRoot}" contain each other; ` +
        `move the archive repo outside the source folder`,
    );
  }

  if (source.sessions === "markdown") {
    let target = config.repo;
    for (const segment of source.to.split("/")) {
      target = path.join(target, segment);
      const stat = lstatSync(target, { throwIfNoEntry: false });
      if (stat && !stat.isDirectory()) throw new Error("Expected a session directory at " + target);
    }
    let inputs: SessionInput[] = [];
    // Opt in before applying user exclusions. Only the rendered size is
    // subject to maxFileSize. The session reader bounds raw input separately.
    const format = source.sessionFormat ?? "claude-code";
    const exports = format === "muse" || format === "opencode";
    const rules = createExcludeMatcher(exports ? config.exclude : ["!*.jsonl", ...config.exclude]);
    // Prune everything except the fixed Antigravity log path. A brain
    // folder also contains artifacts, media and nested agent transcripts.
    const sessions: ExcludeMatcher = {
      ...rules,
      match(rel, directory, rootName) {
        if (directory && format === "antigravity" &&
            !/^[^/]+(?:\/\.system_generated(?:\/logs)?)?$/.test(rel)) return "outside the transcript path";
        // ~/.gemini/tmp/<project> also holds tool output, checkpoints and shell history.
        if (directory && format === "gemini" && !/^(?:[^/]+|[^/]+\/chats)$/.test(rel)) return "outside the chats folder";
        if (directory && exports && rel.includes("/")) return "outside the export folder";
        return rules.match(rel, directory, rootName);
      },
    };
    walkSource(source.from, sessions, Infinity, (rel, abs, size) => {
      if (format === "antigravity") {
        if (/^[^/]+\/\.system_generated\/logs\/transcript\.jsonl$/.test(rel)) inputs.push({ rel, abs, size });
        else plan.skipped.push({ rel, reason: "not an Antigravity transcript" });
      } else if (format === "codex") {
        if (/^\d{4}\/\d\d\/\d\d\/rollout-[^/]+\.jsonl(?:\.zst)?$/.test(rel)) inputs.push({ rel, abs, size });
        else plan.skipped.push({ rel, reason: "not a Codex session" });
      } else if (format === "gemini") {
        // `from` can be the tmp folder, one project in it or its chats folder.
        if (/^(?:(?:[^/]+\/)?chats\/)?session-[^/]+\.jsonl?$/.test(rel)) inputs.push({ rel, abs, size });
        else plan.skipped.push({ rel, reason: "not a Gemini CLI session" });
      } else if (exports) {
        if (rel.endsWith(".json")) inputs.push({ rel, abs, size });
        else plan.skipped.push({ rel, reason: "not a session export" });
      } else if (rel.split("/").includes("subagents") || /^agent-[^/]+\.jsonl$/.test(path.posix.basename(rel))) {
        plan.skipped.push({ rel, reason: rel.endsWith("/journal.jsonl") ? "workflow journal" : "subagent file" });
      } else if (/^(?:[^/]+\/)?[^/]+\.jsonl$/.test(rel)) {
        inputs.push({ rel, abs, size });
      } else {
        plan.skipped.push({ rel, reason: "not a top-level session" });
      }
    }, plan.skipped);
    if (format === "codex") {
      // Codex compresses a session it has not used for a while and then removes the .jsonl file.
      const plain = new Set(inputs.map(({ rel }) => rel));
      inputs = inputs.filter(({ rel }) => {
        const copy = rel.endsWith(".zst") && plain.has(rel.slice(0, -".zst".length));
        if (copy) plan.skipped.push({ rel, reason: "compressed copy of the .jsonl session" });
        return !copy;
      });
    }
    if (format === "gemini") {
      // Resuming an old .json session copies it to a .jsonl file beside it.
      const current = new Set(inputs.map(({ rel }) => rel));
      inputs = inputs.filter(({ rel }) => {
        const migrated = rel.endsWith(".json") && current.has(rel + "l");
        if (migrated) plan.skipped.push({ rel, reason: "older copy of the .jsonl session" });
        return !migrated;
      });
    }
    const pages = new Map<SessionInput, PageResult>();
    const jobs = pageJobs(config, source, inputs).filter(({ key, task }) => {
      const page = cache?.find(source.to, task, path.join(destRoot, pagePath(source.sessionFormat, key.rel)));
      if (page) pages.set(key, page);
      return !page;
    });
    const done = yield { pages: jobs };
    for (const [input, page] of done?.pages ?? []) pages.set(input, page);
    planSessions(config, plan, destRoot, inputs, listFiles(destRoot), secretRules, pages, cache);
    return plan;
  }

  const kept = new Set<string>();
  const unchanged = new Map<string, PlannedFile>();
  walkSource(
    source.from,
    matcher,
    config.maxFileSize,
    (rel, abs, size, mtimeMs) => {
      kept.add(rel);
      const dest = path.join(destRoot, rel);
      const file: PlannedFile = { rel: `${source.to}/${rel}`, src: abs, dest, size };
      const destStat = lstatIfAny(dest);
      if (!destStat) {
        plan.add.push(file);
      } else if (!destStat.isFile()) {
        plan.modify.push(file);
      } else if (
        destStat.size === size &&
        (Math.abs(destStat.mtimeMs - mtimeMs) < 2 || sameContent(abs, dest))
      ) {
        unchanged.set(file.rel, file);
      } else {
        plan.modify.push(file);
      }
    },
    plan.skipped,
    undefined, // archive never tolerates an unreadable source folder: throw instead
    // enforceProtected is left at its safe default: archive must never copy a
    // protected file, whatever the config says.
  );

  if (config.mirror) {
    const present = new Set(listFiles(destRoot));
    const renames = new Map([...kept].filter((rel) => !present.has(rel)).map((rel) => [foldName(rel), rel]));
    for (const old of present) {
      if (kept.has(old)) continue;
      plan.remove.push(`${source.to}/${old}`);
      // Where the file system ignores case, a file renamed from `a.md` to
      // `A.md` was found under its old name above. Deleting that name would
      // delete the file, so it is copied again under the new one.
      const rel = renames.get(foldName(old));
      if (rel === undefined || !lstatIfAny(path.join(destRoot, rel))) continue;
      const now = `${source.to}/${rel}`;
      const file = unchanged.get(now) ?? plan.modify.find((f) => f.rel === now);
      if (!file) continue;
      unchanged.delete(now);
      plan.modify = plan.modify.filter((f) => f !== file);
      plan.add.push(file);
      (plan.renamed ??= []).push(`${source.to}/${old}`);
    }
    plan.remove.sort();
  }
  plan.unchanged = unchanged.size;
  return plan;
}

export interface ScanResult {
  secrets: FileFindings[];
  /** repo-relative paths that skipped the scan because of `allowSecrets` */
  allowed: string[];
  /** repo-relative paths that could not be read by the scanner, with the reason */
  unscanned: { rel: string; reason: string }[];
}

/** Matches repo-relative paths against `archive.allowSecrets`. */
export function createAllowMatcher(config: ArchiveConfig): (repoRel: string) => boolean {
  if (config.allowSecrets.length === 0) return () => false;
  const matcher = createExcludeMatcher(config.allowSecrets, []);
  return (repoRel) => {
    const source = config.sources.find((s) => repoRel.startsWith(`${s.to}/`));
    return source !== undefined && !source.sessions && matcher.match(repoRel.slice(source.to.length + 1), false) !== null;
  };
}

/** The files `scanPlan` checks, as jobs that threads can do for it. */
export function planJobs(plans: readonly SourcePlan[], isAllowed: (repoRel: string) => boolean = () => false): ScanJob<PlannedFile>[] {
  return plans.flatMap((plan) =>
    [...plan.add, ...plan.modify]
      .filter((file) => !isAllowed(file.rel))
      .map((file) => ({
        key: file,
        size: file.size,
        input: file.content ? { content: file.content } : { file: file.src! },
        honorMarkers: !plan.source.sessions,
      })),
  );
}

/** Scans every file that is about to be added or changed. */
export function scanPlan(
  plans: readonly SourcePlan[],
  isAllowed: (repoRel: string) => boolean = () => false,
  maxBytes: number,
  /** Let an index preview use the same bytes without opening sources again. */
  onFile?: (rel: string, content: Buffer) => void,
  rules: readonly SecretRule[] = SECRET_RULES,
  decodeDepth?: number,
  /** results of `planJobs` that are already there; a file without one is checked here */
  done?: ReadonlyMap<PlannedFile, FileScan>,
): ScanResult {
  const result: ScanResult = { secrets: [], allowed: [], unscanned: [] };
  for (const plan of plans) {
    for (const file of [...plan.add, ...plan.modify]) {
      const allowed = isAllowed(file.rel);
      if (allowed) result.allowed.push(file.rel);
      if (allowed && !onFile) continue;
      const ready = done?.get(file);
      const content = ready && !onFile ? undefined : (file.content ?? readFileSync(file.src));
      if (content) onFile?.(file.rel, content);
      if (allowed) continue;
      // A session page is transcript text: a marker in it was not put there by
      // the person who owns the archive, so it cannot accept a finding.
      const scan = ready ?? scanFile(content!, maxBytes, !plan.source.sessions, rules, decodeDepth);
      if (scan.unscanned) result.unscanned.push({ rel: file.rel, reason: scan.unscanned });
      if (scan.findings.length) result.secrets.push({ rel: file.rel, file: file.src ?? file.rel, findings: scan.findings });
    }
  }
  return result;
}

function pruneEmptyDirs(dir: string, stopAt: string): void {
  let current = dir;
  while (current !== stopAt && isInside(current, stopAt)) {
    try {
      rmdirSync(current); // fails when not empty, which ends the walk
    } catch {
      return;
    }
    current = path.dirname(current);
  }
}

/**
 * First existing path component of `target` below `repo` that is a symlink.
 * The repo root itself is not checked: it may legitimately be reached through a
 * symlinked home directory, and only paths *inside* the repo are ours to guard.
 */
function firstSymlinkBelow(repo: string, target: string): string | undefined {
  const rel = path.relative(repo, target);
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) return undefined;
  let current = repo;
  for (const segment of rel.split(path.sep)) {
    if (!segment) continue;
    current = path.join(current, segment);
    if (lstatIfAny(current)?.isSymbolicLink()) return current;
  }
  return undefined;
}

/**
 * Refuse to write or delete through a symlink inside the archive repo. Called
 * at the start of applyPlan, before any mkdir/copy/rm, so a link left behind by
 * an earlier manual setup cannot redirect a write or a mirror deletion outside
 * the repo. Both the target folders and every planned file/removal are checked.
 */
export function assertNoDestSymlinks(config: ArchiveConfig, plans: readonly SourcePlan[]): void {
  for (const plan of plans) {
    if (plan.missing) continue;
    const destRoot = path.join(config.repo, plan.source.to);
    const targets = [destRoot, ...plan.remove.map((rel) => path.join(config.repo, rel))];
    targets.push(...[...plan.add, ...plan.modify].map((file) => file.dest));
    for (const target of targets) {
      const symlink = firstSymlinkBelow(config.repo, target);
      if (symlink) {
        throw new SymlinkError(
          `archive destination passes through a symlink: ${symlink}\n` +
            `  remove that symlink and run vefkit archive again; ` +
            `vefkit never writes or deletes through a symlink inside the archive repo`,
        );
      }
    }
  }
}

/** Copies and deletes files according to the plan. */
export function applyPlan(config: ArchiveConfig, plans: readonly SourcePlan[]): void {
  // Whole-run pre-flight: one bad link aborts before a single byte is written.
  assertNoDestSymlinks(config, plans);
  for (const plan of plans) {
    if (plan.missing) continue;
    const destRoot = path.join(config.repo, plan.source.to);
    mkdirSync(destRoot, { recursive: true });

    for (const rel of plan.remove) {
      const abs = path.join(config.repo, rel);
      rmSync(abs, { force: true });
      pruneEmptyDirs(path.dirname(abs), destRoot);
    }
    for (const file of [...plan.add, ...plan.modify]) {
      const destStat = lstatIfAny(file.dest);
      if (destStat && !destStat.isFile()) rmSync(file.dest, { recursive: true, force: true });
      // a file whose name is a folder in the source now; without mirror it is still there
      for (let dir = path.dirname(file.dest); dir !== destRoot && isInside(dir, destRoot); dir = path.dirname(dir)) {
        if (lstatIfAny(dir)?.isFile()) rmSync(dir);
      }
      mkdirSync(path.dirname(file.dest), { recursive: true });
      if (file.content) {
        // Use exactly the bytes that passed the scan, even if a live session grew.
        writeFileSync(file.dest, file.content, { mode: 0o600 });
        continue;
      }
      copyFileSync(file.src, file.dest);
      const srcStat = lstatSync(file.src);
      if (process.platform !== "win32") {
        // The archive stores notes and logs, not programs: never carry over
        // executable bits. Private sources (no read bit for group or others)
        // stay 0600; everything else becomes 0644.
        chmodSync(file.dest, (srcStat.mode & 0o044) === 0 ? 0o600 : 0o644);
      }
      utimesSync(file.dest, srcStat.atime, srcStat.mtime);
    }
  }
}

/**
 * Secrets in the names of files that are about to be added or changed. A path
 * is committed and pushed like content, so it is checked like content. `file`
 * holds the path with every match masked, safe to print. Allow markers do not
 * apply to a name.
 */
export function scanNames(
  plans: readonly SourcePlan[],
  isAllowed: (repoRel: string) => boolean = () => false,
  rules: readonly SecretRule[] = SECRET_RULES,
): FileFindings[] {
  const out: FileFindings[] = [];
  for (const plan of plans) {
    for (const file of [...plan.add, ...plan.modify]) {
      if (isAllowed(file.rel)) continue;
      const name = file.rel.replace(/[\r\n]+/g, " ");
      const findings = scanText(name, rules, false);
      if (findings.length === 0) continue;
      let masked = name;
      for (const rule of rules) masked = masked.replace(rule.regex, "********");
      // line 0 marks a finding in the name; the masked path stands in for the real one everywhere
      out.push({ rel: masked, file: masked, findings: findings.map((f) => ({ ...f, line: 0 })) });
    }
  }
  return out;
}
