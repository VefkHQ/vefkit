import { existsSync, lstatSync } from "node:fs";
import path from "node:path";
import { ConfigError, type ArchiveConfig, type ArchiveSource } from "../config.js";
import { ArchiveIndex, INDEX, reportIndex } from "./catalog.js";
import { CLAUDE_PERMISSION_RULE_ID, scanClaudePermissions } from "./claude-settings.js";
import { createExcludeMatcher } from "./exclude.js";
import * as git from "./git.js";
import { printablePath } from "../printable.js";
import { batches, pagesOnThreads, scanOnThreads, type PageJob, type ScanJob, type workerCount } from "../scan-pool.js";
import { SessionCache } from "./session-cache.js";
import type { SessionInput } from "./session-plan.js";
import type { PageResult } from "./session-render.js";
import { acquireLock } from "./lock.js";
import { allowPatterns, buildSecretRules, disabledRulesNotice, findingPlace, redactText, scanFile, setRedactionRules, suppressedNotice, type FileScan, type SecretsConfig, type SecretRule } from "./secrets.js";
import { sessionNames } from "./session-page.js";
import {
  applyPlan,
  createAllowMatcher,
  planJobs,
  planSteps,
  scanNames,
  scanPlan,
  type FileFindings,
  type PlannedFile,
  type SkippedEntry,
  type SourcePlan,
} from "./sync.js";

export interface ArchiveOptions {
  dryRun?: boolean;
  index?: boolean;
  push?: boolean;
  /** run `git pull --rebase` in the archive repo before planning (a dry run only announces it) */
  pull?: boolean;
  /** overrides the generated commit message */
  message?: string;
  verbose?: boolean;
  /** Keep commit and push lines, session rewrite warnings and blocked-run reports. */
  quiet?: boolean;
  /** run only the sources whose `area` or `to` is one of these names */
  only?: readonly string[];
  /** path of the config file, named in messages that tell the user what to edit */
  configFile?: string;
  /** true when the sources are still the ones `vefkit init` wrote */
  starterConfig?: boolean;
  /** custom and disabled secret rules (the `secrets` section of the config) */
  secrets?: SecretsConfig;
  /** test seam: runs after the pre-copy scan and before any file is copied */
  beforeCopy?: () => void;
}

export type ArchiveStatus = "committed" | "no-changes" | "dry-run" | "blocked";

export interface ArchiveResult {
  status: ArchiveStatus;
  plans: SourcePlan[];
  secrets: FileFindings[];
  /** repo-relative paths that skipped the secret scan (`archive.allowSecrets`) */
  allowed: string[];
  /** files archived without a readable scan (binary, not UTF-8 text, or gzip, tar or ZIP not read in full), with the reason */
  unscanned: { rel: string; reason: string }[];
  /** findings dropped by the built-in sample filter or `secrets.allowPatterns` in the final scan */
  suppressed: number;
  commit?: { hash: string; message: string };
  pushed: boolean;
}

export type Logger = (line: string) => void;

const LIST_LIMIT = 8;

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function printList(log: Logger, sign: string, items: readonly string[], verbose: boolean): void {
  const shown = verbose ? items : items.slice(0, LIST_LIMIT);
  // Mirror removals list archive paths that were never checked by scanNames.
  for (const item of shown) log(`    ${sign} ${printablePath(redactText(item))}`);
  if (items.length > shown.length) log(`    … ${items.length - shown.length} more (use --verbose)`);
}

const REASON_LIMIT = 4;

/** One line that explains what was left out, the most common reason first. */
export function formatSkippedSummary(skipped: readonly SkippedEntry[]): string {
  const counts = new Map<string, number>();
  for (const entry of skipped) {
    // oversize reasons carry each file's own size; group them under the limit
    const reason = entry.reason.startsWith("larger than ")
      ? entry.reason.replace(/ \([^)]*\)$/, "")
      : entry.reason.replace(/^excluded /, "");
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const parts = sorted.slice(0, REASON_LIMIT).map(([reason, count]) => `${count} ${reason}`);
  const rest = sorted.length - REASON_LIMIT;
  if (rest > 0) parts.push(`… ${plural(rest, "more reason")}`);
  return `    excluded: ${parts.join(", ")}`;
}

/** Says which preset a source folder came from, so a dry run shows what was resolved. */
const via = (plan: SourcePlan) => (plan.source.preset ? ` (${plan.source.preset})` : "");

function printCoverage(log: Logger, report: Logger, plan: SourcePlan, verbose: boolean): void {
  const c = plan.coverage;
  if (!c) return;
  const name = sessionNames[plan.source.sessionFormat ?? "claude-code"];
  log(`    ${name}: ${plural(c.candidates, "candidate")}, ${c.withReplies} with replies, ` +
    `${c.promptOnly} prompt only, ${c.withoutPrompt} without a prompt, ${c.skipped} skipped`);
  if (c.partial) log(`    ${plural(c.partial, "partial session")} with shortened or omitted messages`);
  if (c.skipped) {
    const reasons = Object.entries(c.skipReasons)
      .sort(([a, countA], [b, countB]) => countB - countA || a.localeCompare(b))
      .map(([reason, count]) => `${count} ${reason}`);
    log("    skipped sessions: " + reasons.join(", "));
    if (c.retained) log(`    keeping ${plural(c.retained, "previous page")} for skipped inputs`);
  }
  if (c.rewritten.length) {
    report(`! Earlier messages changed or disappeared in ${plural(c.rewritten.length, name + " session")}. ` +
      "Check Git history for earlier committed versions.");
    printList(report, "!", c.rewritten, verbose);
  }
}

function printPlans(log: Logger, report: Logger, plans: readonly SourcePlan[], verbose: boolean): void {
  for (const plan of plans) {
    if (plan.missing) {
      log(`- ${printablePath(redactText(plan.source.from))}${redactText(via(plan))} → ${printablePath(redactText(plan.source.to))}/  skipped (${sourceNote(plan.source) ? "source" + sourceNote(plan.source) : "source folder missing"})`);
      continue;
    }
    // Source-side symlinks are counted next to the ordinary excludes so a
    // skipped link is visible even without --verbose (see walkSource).
    const excluded = plan.coverage ? plan.skipped.filter(s => !s.conversion) : plan.skipped;
    const symlinks = excluded.filter((s) => s.reason === "symlink").length;
    log(
      `✓ ${printablePath(redactText(plan.source.from))}${redactText(via(plan))} → ${printablePath(redactText(plan.source.to))}/  ` +
        `+${plan.add.length} ~${plan.modify.length} -${plan.remove.length}, ` +
        `${plan.unchanged} unchanged, ${excluded.length} excluded, ` +
        `${plural(symlinks, "symlink")} skipped`,
    );
    printList(log, "+", plan.add.map((f) => f.rel), verbose);
    printList(log, "~", plan.modify.map((f) => f.rel), verbose);
    printList(log, "-", plan.remove, verbose);
    if (!verbose && excluded.length > 0) log(formatSkippedSummary(excluded));
    if (verbose) {
      for (const s of plan.skipped) log(`    ! ${printablePath(redactText(`${plan.source.to}/${s.rel}`))}  (${redactText(s.reason)})`);
    }
    if (plan.keptForEmptySource) {
      const to = printablePath(redactText(plan.source.to));
      report(`! ${printablePath(redactText(plan.source.from))} is empty, so nothing was deleted from ${to}/ (${plural(plan.keptForEmptySource, "file")}). ` +
        `Is a disk not connected, or a folder not synced? If the files are gone for good, delete ${to}/ in the archive repo yourself.`);
    }
    const gone = plan.source.sessions ? plan.remove.filter((rel) => rel.endsWith(".session.md")).length : 0;
    if (gone) {
      report(`! ${plural(gone, "session page")} in ${printablePath(redactText(plan.source.to))}/ ${gone === 1 ? "has" : "have"} no transcript any more, ` +
        `so mirror mode deletes ${gone === 1 ? "it" : "them"}. To keep such pages, set "mirror": false in "archive". Git history has the deleted ones.`);
    }
    if (plan.keptUncommitted) {
      const [one, to] = [plan.keptUncommitted.length === 1, printablePath(redactText(plan.source.to))];
      report(`! ${plural(plan.keptUncommitted.length, "file")} in ${to}/ ${one ? "is" : "are"} not in the source and not in Git. ` +
        `This run commits ${one ? "it" : "them"}, the next one deletes ${one ? "it" : "them"}. To keep ${one ? "the file, move it" : "a file, move it"} into the source:`);
      printList(report, "!", plan.keptUncommitted, verbose);
    }
    printCoverage(log, report, plan, verbose);
    if (plan.redacted) {
      const values = plan.redacted.reduce((n, page) => n + Object.values(page.rules).reduce((a, b) => a + b, 0), 0);
      report(`! Masked ${plural(values, "secret")} in ${plural(plan.redacted.length, "session page")}. The original transcript still has the value: rotate it if it is real.`);
      printList(report, "!", plan.redacted.map(({ rel, rules }) =>
        `${rel}  (${Object.entries(rules).map(([rule, count]) => `${count} ${rule}`).join(", ")})`), verbose);
      const exposed = plan.redacted.filter((page) => page.wasArchived).length;
      if (exposed) {
        report(`! ${exposed === 1 ? "1 of these pages was" : `${exposed} of these pages were`} already in the archive with the value. Git history keeps that version.`);
      }
    }
  }
}

/**
 * The `archive.exclude` lines that leave out the sessions with a finding. The
 * report names the page, but what has to be excluded is the file it was made from.
 */
function sessionExcludes(result: ArchiveResult): string[] {
  const lines = new Set<string>();
  for (const { rel } of result.secrets) {
    const source = result.plans.find((p) => p.source.sessions && rel.startsWith(p.source.to + "/"))?.source;
    const name = /([^/]+)\.session\.md$/.exec(rel)?.[1];
    if (!source || !name) continue;
    const format = source.sessionFormat ?? "claude-code";
    // an Antigravity page is named after the folder of its conversation; Gemini CLI has written both endings
    lines.add(name + (format === "antigravity" ? "/" : format === "gemini" ? ".json*" : format === "opencode" || format === "muse" ? ".json" : ".jsonl"));
  }
  return [...lines];
}

/** The same for files that are copied as they are: a pattern starts at the source folder, not at the archive repo. */
function fileExcludes(result: ArchiveResult): string[] {
  return result.secrets.flatMap(({ rel }) => {
    const source = result.plans.find((p) => rel.startsWith(p.source.to + "/"))?.source;
    return source && !source.sessions ? [rel.slice(source.to.length)] : [];
  });
}

function printExcludes(log: Logger, lines: readonly string[], limit = lines.length): void {
  const shown = lines.slice(0, limit);
  shown.forEach((line, i) => log(`    ${printablePath(redactText(JSON.stringify(line)))}${i < shown.length - 1 ? "," : ""}`));
  if (lines.length > shown.length) log(`    … ${lines.length - shown.length} more`);
}

function printSecrets(log: Logger, result: ArchiveResult, afterCopy: boolean): void {
  const { secrets } = result;
  const total = secrets.reduce((n, f) => n + f.findings.length, 0);
  log("");
  log(`✗ Secret scan blocked the commit: ${plural(total, "finding")} in ${plural(secrets.length, "file")}.`);
  const seenRotate = new Set<string>();
  for (const file of secrets) {
    log(`  ${printablePath(redactText(file.file))}`);
    for (const f of file.findings) {
      log(`    ${findingPlace(f)}: ${f.description} [${f.rule}]  ${f.preview}`);
    }
  }
  for (const file of secrets) {
    for (const f of file.findings) {
      if (f.rotate && !seenRotate.has(f.rule)) {
        seenRotate.add(f.rule);
        log(`    rotate ${f.description}: ${f.rotate}`);
      }
    }
  }
  log("");
  if (secrets.some((s) => s.rel === INDEX)) {
    log(afterCopy ? "  Nothing was committed." : "  Nothing was copied or committed.");
    log("  Remove the sensitive text from the indexed heading or file name.");
    return;
  }
  if (afterCopy) {
    log("  Nothing was committed. These files changed between the scan and the copy, and the");
    log("  copies already written to the working tree stay there, unstaged. To fix it:");
  } else {
    log("  Nothing was copied or committed. To fix it:");
  }
  log("    - remove or rotate the secret in the source file, or");
  log(`    - add the file to "archive.exclude" in your config, or`);
  if (!result.plans.some((p) => p.source.sessions)) {
    log(`    - to archive it anyway, add the file to "archive.allowSecrets", or`);
    log(`    - if it is a false positive, put "vefkit-allow" on that line or "vefkit-allow-next-line" on the line above.`);
    const files = fileExcludes(result);
    if (files.length) {
      log(`  In either list, write ${files.length === 1 ? "the file" : "the files"} like this:`);
      printExcludes(log, files, LIST_LIMIT); // all of them are named above
    }
  } else {
    log(`    - in an ordinary note, put "vefkit-allow" on a false-positive line; markers inside session transcripts are ignored.`);
    const excludes = sessionExcludes(result);
    if (excludes.length) {
      log(`  To archive these sessions with the values masked, set "onSecret": "redact" on their source.`);
      log(`  To archive the other sessions now, add ${excludes.length === 1 ? "this line" : "these lines"} to "archive.exclude":`);
      printExcludes(log, excludes);
    }
  }
}

/** Builds the default `<area>: <what>` commit message from what was staged. */
export function buildCommitMessage(
  config: ArchiveConfig,
  changes: readonly Pick<git.StagedChange, "status" | "path">[],
): string {
  const counts = { A: 0, M: 0, D: 0 };
  const areas: string[] = [];
  for (const change of changes) {
    counts[change.status]++;
    // The root page belongs to the areas being archived.
    if (change.path === INDEX && changes.length > 1) continue;
    const source = config.sources.find((s) => change.path.startsWith(`${s.to}/`));
    const area = source?.area ?? "archive";
    if (!areas.includes(area)) areas.push(area);
  }
  const stats = `(+${counts.A} ~${counts.M} -${counts.D})`;
  if (areas.length === 1) return `${areas[0]}: sync ${plural(changes.length, "file")} ${stats}`;
  return `archive: sync ${areas.join(", ")} ${stats}`;
}

/** Same missing-source test planSteps uses, available before any git command runs. */
function missingSource(source: ArchiveSource): boolean {
  return !existsSync(source.from) || !lstatSync(source.from).isDirectory();
}

/** Why a source is left out, when "does not exist" is not the reason or not all of it. */
function sourceNote({ from }: ArchiveSource): string {
  const entry = lstatSync(from, { throwIfNoEntry: false });
  if (!entry) return /\$\{?\w+|%\w+%/.test(from) ? " (a variable is not filled in here: write ~ for your home folder, or the whole path)" : "";
  if (entry.isFile()) return " is a file: name the folder it is in";
  if (!entry.isSymbolicLink()) return "";
  return existsSync(from) ? " is a symlink, which is never followed: name the folder it points to" : " is a symlink to a folder that does not exist";
}

function noSourcesMessage(config: ArchiveConfig, options: ArchiveOptions): string {
  const where = options.configFile ?? "your config";
  const lines = [
    `none of the source folders in ${where} exist:`,
    ...config.sources.map((source) => `    ${source.from}${sourceNote(source)}`),
  ];
  if (options.starterConfig) lines.push("  this looks like the unedited starter config from \"vefkit init\"");
  lines.push(
    "  edit \"archive.sources\" so that every \"from\" points at a folder that exists,",
    "  then run: vefkit archive --dry-run",
  );
  return lines.join("\n");
}

/**
 * The sources that `--only` names. A name matches a source's `area` or its
 * `to`. Everything after this sees only those sources, so the others are not
 * planned, scanned, copied, staged or pruned by mirror mode.
 */
export function selectSources(sources: readonly ArchiveSource[], only: readonly string[]): ArchiveSource[] {
  const unknown = only.filter((name) => !sources.some((s) => s.area === name || s.to === name));
  if (unknown.length) {
    const names = [...new Set(sources.flatMap((s) => [s.area, s.to]))];
    throw new ConfigError(
      `--only ${unknown.map((name) => `"${name}"`).join(", ")} matches no source\n  valid names: ${names.join(", ")}`,
    );
  }
  return sources.filter((s) => only.includes(s.area) || only.includes(s.to));
}

/**
 * An archive run that stops wherever there are files to check. It hands out the
 * jobs and goes on with the results it is given; a file without a result is
 * checked in place. So there is one run, with or without threads, and its
 * report cannot depend on which of the two it was.
 */
type Work = { scan: ScanJob<PlannedFile | git.StagedChange>[] } | { pages: PageJob<SessionInput>[] };
type Done = { scans?: Scans; pages?: Map<SessionInput, PageResult> };
type Steps<T> = Generator<Work, T, Done | undefined>;
type Scans = ReadonlyMap<PlannedFile | git.StagedChange, FileScan>;

/** Archives on this thread alone. */
export function runArchive(config: ArchiveConfig, options?: ArchiveOptions, report?: Logger): ArchiveResult {
  const steps = archiveSteps(config, options, report);
  let step = steps.next();
  while (!step.done) step = steps.next(undefined);
  return step.value;
}

/** `runArchive` with sessions read and files checked on several threads when there is enough to do. */
export async function runArchiveParallel(
  config: ArchiveConfig,
  options?: ArchiveOptions,
  report?: Logger,
  /** threads to use for this many bytes and files; injected in tests */
  count?: typeof workerCount,
): Promise<ArchiveResult> {
  const setup = { secrets: options?.secrets, maxBytes: config.maxFileSize, decodeDepth: config.decodeDepth, repo: config.repo };
  const steps = archiveSteps(config, options, report);
  let step = steps.next();
  while (!step.done) {
    const work = step.value;
    let done: Done;
    try {
      done = "pages" in work ? { pages: await pagesOnThreads(work.pages, setup, count) } : { scans: await scanOnThreads(work.scan, setup, count) };
    } catch (err) {
      // ends the run where it stands, and lets it release its lock
      step = steps.throw(err);
      continue;
    }
    step = steps.next(done);
  }
  return step.value;
}

function* archiveSteps(
  config: ArchiveConfig,
  options: ArchiveOptions = {},
  /** receives every line that must be seen even with --quiet */
  report: Logger = console.log,
): Steps<ArchiveResult> {
  const log: Logger = options.quiet ? () => {} : report;
  setRedactionRules(buildSecretRules(options.secrets));
  if (options.only?.length) config = { ...config, sources: selectSources(config.sources, options.only) };
  // Nothing to archive is a configuration problem: say what to edit, before any git command runs.
  if (config.sources.every(missingSource)) throw new ConfigError(noSourcesMessage(config, options));

  if (!git.isGitRepo(config.repo)) {
    throw new git.GitError(
      `archive repo is not a git repository: ${config.repo}\n  create it with: git init "${config.repo}"`,
    );
  }

  // Before anything is pulled or copied. A failed pull also aborts the rebase it finds, which must be its own.
  const busy = git.operationInProgress(config.repo);
  if (busy) {
    const wayOut = `(git ${busy} --continue) or drop it (git ${busy} --abort)`;
    if (!options.dryRun) {
      throw new git.GitError(
        `a git ${busy} is in progress in ${config.repo}; nothing was copied.\n` +
          `  finish it ${wayOut}, then run vefkit archive again`,
      );
    }
    report(`! A git ${busy} is in progress in the archive repo. A run without --dry-run stops until you finish it ${wayOut}.`);
  }

  // Two runs must not pull, copy, stage or commit in the same repo at once. Dry runs only read.
  const lock = options.dryRun ? null : acquireLock(config.repo, log);
  try {
    // Pull before planning: the plan, including mirror deletions, must see the
    // files another machine pushed. A dry run only announces the pull.
    let pulled = false;
    if (options.pull) {
      if (options.dryRun) {
        log(`Dry run: would run git pull --rebase in ${config.repo} (nothing pulled).`);
        pulled = true;
      } else {
        const targets = config.sources.map((s) => s.to);
        const dirty = git.dirtyPaths(config.repo, targets);
        if (dirty.length) {
          throw new git.GitError(
            `archive repo ${config.repo} has uncommitted changes in the folders vefkit archives (${targets.join(", ")}):\n` +
              dirty.map((line) => `    ${line}`).join("\n") +
              "\n  commit or stash them, then retry: vefkit archive --pull",
          );
        }
        let upstream: string | null;
        try {
          upstream = git.findUpstream(config.repo);
        } catch (err) {
          throw new git.GitError(`git fetch failed in ${config.repo}: ${(err as Error).message}\n  Nothing was changed.`);
        }
        if (!upstream) {
          log(`! archive repo ${config.repo} has no upstream; skipping git pull --rebase.`);
        } else {
          try {
            git.pullRebase(config.repo);
            pulled = true;
            log(`✓ pulled in ${config.repo}`);
          } catch (err) {
            const stopped = git.isRebasing(config.repo);
            if (stopped) git.abortRebase(config.repo);
            throw new git.GitError(
              `git pull --rebase failed in ${config.repo}: ${(err as Error).message}\n` +
                `  ${stopped ? "The rebase was aborted and nothing was changed." : "Nothing was changed."} ` +
                `Resolve or stash your local changes, or run "git pull --rebase" by hand in that repo, then retry: vefkit archive --pull`,
            );
          }
        }
      }
    }
    const cache = config.sources.some((source) => source.sessions) ? new SessionCache(git.gitDir(config.repo), options.secrets) : undefined;
    const plans = yield* planSteps(config, buildSecretRules(options.secrets), cache);
    if (!options.dryRun) cache?.save();
    keepUncommitted(config, plans);
    return yield* archiveRepo(config, options, log, plans, pulled, report);
  } finally {
    lock?.release();
  }
}

/**
 * Mirror mode deletes what the source does not have. A file that was put into the
 * archive folder by hand, or brought back there from an old commit, would be gone
 * for good, so it is committed first and deleted by the next run. That does not
 * hold for a file the archive never takes in (protected or excluded), and not
 * for one that makes way for another.
 */
function keepUncommitted(config: ArchiveConfig, plans: readonly SourcePlan[]): void {
  const mirrored = plans.filter((plan) => plan.remove.length);
  const untracked = new Set(git.untrackedFiles(config.repo, mirrored.map((plan) => plan.source.to)));
  if (!untracked.size) return;
  const matcher = createExcludeMatcher(config.exclude);
  for (const plan of mirrored) {
    const { source } = plan;
    const root = path.basename(source.from);
    const leftOut = (rel: string, isDirectory: boolean) =>
      matcher.match(rel, isDirectory, root) !== null || matcher.matchProtected(rel, isDirectory, root) !== null;
    const copied = new Set([...plan.add, ...plan.modify].map((file) => file.rel));
    const inTheWay = new Set([...[...copied].flatMap(parents), ...(plan.renamed ?? [])]);
    const keep = new Set(plan.remove.filter((rel) => {
      if (!untracked.has(rel) || inTheWay.has(rel) || parents(rel).some((dir) => copied.has(dir))) return false;
      const inner = rel.slice(source.to.length + 1);
      return !leftOut(inner, false) && !parents(inner).some((dir) => leftOut(dir, true));
    }));
    if (!keep.size) continue;
    plan.keptUncommitted = [...keep];
    plan.remove = plan.remove.filter((rel) => !keep.has(rel));
  }
}

/** The folders above a `/`-separated path. */
function parents(rel: string): string[] {
  const parts = rel.split("/").slice(0, -1);
  return parts.map((_, i) => parts.slice(0, i + 1).join("/"));
}

/** Checks staged content that has no result yet, a batch of objects at a time. */
function scanStagedHere(
  jobs: readonly ScanJob<git.StagedChange>[],
  config: ArchiveConfig,
  rules: readonly SecretRule[],
  done?: Scans,
): Map<git.StagedChange, FileScan> {
  const scans = new Map<git.StagedChange, FileScan>();
  const left = jobs.filter(({ key }) => {
    const ready = done?.get(key);
    if (ready) scans.set(key, ready);
    return !ready;
  });
  for (const batch of batches(left)) {
    const blobs = git.readBlobs(config.repo, batch.map((job) => job.key.blob));
    for (const { key, honorMarkers } of batch) {
      scans.set(key, scanFile(blobs.get(key.blob)!, config.maxFileSize, honorMarkers, rules, config.decodeDepth));
    }
  }
  return scans;
}

function* archiveRepo(
  config: ArchiveConfig,
  options: ArchiveOptions,
  log: Logger,
  plans: SourcePlan[],
  pulled: boolean,
  report: Logger,
): Steps<ArchiveResult> {
  const result: ArchiveResult = { status: "no-changes", plans, secrets: [], allowed: [], unscanned: [], suppressed: 0, pushed: false };
  if (options.dryRun) log("Dry run: nothing will be copied, committed or pushed.");
  if (pulled && config.mirror && (options.dryRun || plans.some((plan) => plan.remove.length))) {
    log('! "mirror": true removes files that exist only on the other machine; use "mirror": false or per-machine "to" folders (see README "Two machines").');
  }
  // 0. A file or folder name is committed too. Check the names first, so the
  //    plan below never prints one that holds a secret.
  const rules = buildSecretRules(options.secrets);
  // a weakened scan stays visible in every run
  const weakened = disabledRulesNotice(options.secrets);
  if (weakened) log(`! ${weakened}`);
  const named = scanNames(plans, createAllowMatcher(config), rules);
  if (named.length) {
    report("");
    report(`✗ Secret scan blocked the commit: ${plural(named.length, "file")} with a secret in the file or folder name.`);
    for (const file of named.slice(0, LIST_LIMIT)) {
      report(`  ${printablePath(redactText(file.file))}`);
      for (const f of file.findings) report(`    name: ${f.description} [${f.rule}]  ${f.preview}`);
    }
    if (named.length > LIST_LIMIT) report(`  … ${named.length - LIST_LIMIT} more`);
    report("");
    report("  Nothing was copied or committed. Rename the file or folder in the source,");
    report(`  or add it to "archive.exclude" in your config. Rotate the secret if it is real.`);
    result.secrets = named;
    result.status = "blocked";
    return result;
  }
  printPlans(log, report, plans, options.verbose ?? false);

  // 1. Scan what is about to enter the archive, before a single byte is written.
  const isAllowed = createAllowMatcher(config);
  const index = options.index ? new ArchiveIndex(config, plans, rules) : undefined;
  const done = (yield { scan: planJobs(plans, isAllowed) })?.scans;
  const scan = scanPlan(plans, isAllowed, config.maxFileSize, index?.capture, rules, config.decodeDepth, done as ReadonlyMap<PlannedFile, FileScan> | undefined);
  result.secrets = scan.secrets;
  result.allowed = scan.allowed;
  result.unscanned = scan.unscanned;

  // Claude Code saves "Don't ask again" approvals as command strings. The
  // ordinary scan above applies the secret rules to these JSON files; this
  // dedicated check also catches approved commands that embed a credential
  // those rules do not recognise. Each permissions.allow entry is its own unit
  // and is reported by key path, never by printing the command or credential.
  if (!options.secrets?.disabledRules.includes(CLAUDE_PERMISSION_RULE_ID)) {
    for (const plan of plans) {
      if (plan.missing) continue;
      // Only the settings files this plan would copy can block the commit: a
      // file excluded by `archive.exclude` never enters the archive.
      const toCopy = new Set([...plan.add, ...plan.modify].map((file) => file.rel));
      const scannedSettings = scanClaudePermissions(plan.source.from, {
        allow: allowPatterns(options.secrets),
        seenDigests: (rel) =>
          new Set(
            scan.secrets
              .find((s) => s.rel === path.posix.join(plan.source.to, rel))
              ?.findings.map((f) => f.digest)
              .filter((d): d is string => Boolean(d)) ?? [],
          ),
      });
      result.suppressed += scannedSettings.suppressed;
      for (const group of scannedSettings.groups) {
        // `rel` in a plan is `/`-separated on every system
        const rel = path.posix.join(plan.source.to, group.file);
        if (!toCopy.has(rel) || isAllowed(rel)) continue;
        result.secrets.push({
          rel,
          file: path.join(plan.source.from, group.file),
          findings: group.findings,
        });
      }
    }
  }

  if (result.allowed.length) {
    log(`! Secret scan skipped for ${plural(result.allowed.length, "file")} (archive.allowSecrets):`);
    printList(log, "!", result.allowed, options.verbose ?? false);
  }
  if (result.unscanned.length) {
    log(`! ${plural(result.unscanned.length, "file")} archived without a full secret scan:`);
    printList(log, "!", result.unscanned.map((u) => `${u.rel}  (${u.reason})`), options.verbose ?? false);
  }
  const preview = result.secrets.length ? undefined : index?.render(true);
  if (preview?.findings.length) result.secrets.push({ rel: INDEX, file: INDEX, findings: preview.findings });
  if (result.secrets.length) {
    printSecrets(report, result, false);
    result.status = "blocked";
    return result;
  }

  if (options.dryRun) {
    if (preview) reportIndex(preview, log);
    const pending = plans.reduce((n, p) => n + p.add.length + p.modify.length + p.remove.length + (p.keptUncommitted?.length ?? 0), preview?.changed ? 1 : 0);
    log(pending ? `Secret scan: clean. ${plural(pending, "change")} would be committed.` : "Secret scan: clean. No changes.");
    result.status = "dry-run";
    return result;
  }

  // 2. Copy, then stage only the configured target folders.
  options.beforeCopy?.();
  applyPlan(config, plans);
  const targets = plans.filter((p) => !p.missing).map((p) => p.source.to);
  if (index) {
    // A source may have changed since the preview. Index the actual copies.
    const page = index.render();
    if (page.findings.length) {
      result.secrets.push({ rel: INDEX, file: INDEX, findings: page.findings });
      printSecrets(report, result, true);
      result.status = "blocked";
      return result;
    }
    index.write(page);
    reportIndex(page, log);
    targets.push(INDEX);
  }
  const staged = git.stage(config.repo, targets, plans.flatMap((p) => p.renamed ?? []));

  // 3. Scan the bytes that will be committed: the index, not the working tree, and
  //    planned files too. A source file can change between step 1 and the copy.
  const toCheck = staged.filter((change) => change.status !== "D" && !isAllowed(change.path));
  const sizes = git.blobSizes(config.repo, toCheck.map((change) => change.blob));
  const jobs = toCheck.map((change, i) => ({
    key: change,
    size: sizes[i]!,
    input: { blob: change.blob },
    honorMarkers: !config.sources.some((s) => s.sessions && change.path.startsWith(`${s.to}/`)),
  }));
  const checked = scanStagedHere(jobs, config, rules, (yield { scan: jobs })?.scans);
  for (const change of toCheck) {
    const file = path.join(config.repo, change.path);
    const scan = checked.get(change)!;
    result.suppressed += scan.suppressed;
    result.unscanned = result.unscanned.filter((u) => u.rel !== change.path);
    if (scan.unscanned) result.unscanned.push({ rel: change.path, reason: scan.unscanned });
    if (scan.findings.length) result.secrets.push({ rel: change.path, file, findings: scan.findings });
  }
  if (result.secrets.length) {
    git.unstage(config.repo, targets);
    printSecrets(report, result, true);
    result.status = "blocked";
    return result;
  }
  const letThrough = suppressedNotice(result.suppressed, options.secrets);
  if (letThrough) log(`${letThrough}.`);

  // Shown with --quiet too: these files look archived and are not in git.
  const ignored = git.ignoredFiles(config.repo, targets);
  if (ignored.length) {
    report(`! ${plural(ignored.length, "file")} copied but not committed, because a .gitignore rule matches:`);
    printList(report, "!", ignored, options.verbose ?? false);
    report('  Change the ignore rule in the archive repo, or add the files to "archive.exclude".');
  }

  if (staged.length === 0) {
    log("No changes to commit.");
  } else {
    const message = options.message?.trim() || buildCommitMessage(config, staged);
    const hash = git.commit(config.repo, message, targets, index?.commitTime);
    result.commit = { hash, message };
    result.status = "committed";
    report(`✓ commit ${hash}  ${message}`);
    // a push says so itself
    if (!options.push && !git.currentBranch(config.repo)) {
      report(`! HEAD is detached, so this commit is on no branch and is lost from view once you switch. Keep it with: git switch -c <name>`);
    }
  }

  if (options.push) {
    git.push(config.repo);
    result.pushed = true;
    report("✓ pushed");
  }
  return result;
}
