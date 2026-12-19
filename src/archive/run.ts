import { readFileSync } from "node:fs";
import path from "node:path";
import type { ArchiveConfig } from "../config.js";
import * as git from "./git.js";
import { scanBuffer } from "./secrets.js";
import { applyPlan, planArchive, scanPlan, type FileFindings, type SourcePlan } from "./sync.js";

export interface ArchiveOptions {
  dryRun?: boolean;
  push?: boolean;
  /** overrides the generated commit message */
  message?: string;
  verbose?: boolean;
}

export type ArchiveStatus = "committed" | "no-changes" | "dry-run" | "blocked";

export interface ArchiveResult {
  status: ArchiveStatus;
  plans: SourcePlan[];
  secrets: FileFindings[];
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
  for (const item of shown) log(`    ${sign} ${item}`);
  if (items.length > shown.length) log(`    … ${items.length - shown.length} more (use --verbose)`);
}

function printPlans(log: Logger, plans: readonly SourcePlan[], verbose: boolean): void {
  for (const plan of plans) {
    if (plan.missing) {
      log(`- ${plan.source.from} → ${plan.source.to}/  skipped (source folder missing)`);
      continue;
    }
    log(
      `✓ ${plan.source.from} → ${plan.source.to}/  ` +
        `+${plan.add.length} ~${plan.modify.length} -${plan.remove.length}, ` +
        `${plan.unchanged} unchanged, ${plan.skipped.length} excluded`,
    );
    printList(log, "+", plan.add.map((f) => f.rel), verbose);
    printList(log, "~", plan.modify.map((f) => f.rel), verbose);
    printList(log, "-", plan.remove, verbose);
    if (verbose) {
      for (const s of plan.skipped) log(`    ! ${plan.source.to}/${s.rel}  (${s.reason})`);
    }
  }
}

function printSecrets(log: Logger, secrets: readonly FileFindings[]): void {
  const total = secrets.reduce((n, f) => n + f.findings.length, 0);
  log("");
  log(`✗ Secret scan blocked the commit: ${plural(total, "finding")} in ${plural(secrets.length, "file")}.`);
  for (const file of secrets) {
    log(`  ${file.file}`);
    for (const f of file.findings) log(`    line ${f.line}: ${f.description} [${f.rule}]  ${f.preview}`);
  }
  log("");
  log("  Nothing was copied or committed. To fix it:");
  log("    - remove or rotate the secret in the source file, or");
  log(`    - add the file to "archive.exclude" in your config, or`);
  log(`    - if it is a false positive, put "vefkit-allow" on that line or "vefkit-allow-next-line" on the line above.`);
}

/** Builds the default `<area>: <what>` commit message from what was staged. */
export function buildCommitMessage(
  config: ArchiveConfig,
  changes: readonly git.StagedChange[],
): string {
  const counts = { A: 0, M: 0, D: 0 };
  const areas: string[] = [];
  for (const change of changes) {
    counts[change.status]++;
    const source = config.sources.find((s) => change.path.startsWith(`${s.to}/`));
    const area = source?.area ?? "archive";
    if (!areas.includes(area)) areas.push(area);
  }
  const stats = `(+${counts.A} ~${counts.M} -${counts.D})`;
  if (areas.length === 1) return `${areas[0]}: sync ${plural(changes.length, "file")} ${stats}`;
  return `archive: sync ${areas.join(", ")} ${stats}`;
}

export function runArchive(
  config: ArchiveConfig,
  options: ArchiveOptions = {},
  log: Logger = console.log,
): ArchiveResult {
  if (!git.isGitRepo(config.repo)) {
    throw new git.GitError(
      `archive repo is not a git repository: ${config.repo}\n  create it with: git init "${config.repo}"`,
    );
  }

  const plans = planArchive(config);
  const result: ArchiveResult = { status: "no-changes", plans, secrets: [], pushed: false };
  if (options.dryRun) log("Dry run: nothing will be copied, committed or pushed.");
  printPlans(log, plans, options.verbose ?? false);

  if (plans.every((p) => p.missing)) {
    throw new Error("none of the configured source folders exist; check archive.sources in your config");
  }

  // 1. Scan what is about to enter the archive, before a single byte is written.
  result.secrets = scanPlan(plans);
  if (result.secrets.length) {
    printSecrets(log, result.secrets);
    result.status = "blocked";
    return result;
  }

  if (options.dryRun) {
    const pending = plans.reduce((n, p) => n + p.add.length + p.modify.length + p.remove.length, 0);
    log(pending ? `Secret scan: clean. ${plural(pending, "change")} would be committed.` : "Secret scan: clean. No changes.");
    result.status = "dry-run";
    return result;
  }

  // 2. Copy, then stage only the configured target folders.
  applyPlan(config, plans);
  const targets = plans.filter((p) => !p.missing).map((p) => p.source.to);
  const staged = git.stage(config.repo, targets);

  // 3. Anything staged that did not come through the plan (leftovers from an
  //    interrupted run, manual edits inside a target) gets scanned as well.
  const planned = new Set(plans.flatMap((p) => [...p.add, ...p.modify]).map((f) => f.rel));
  for (const change of staged) {
    if (change.status === "D" || planned.has(change.path)) continue;
    const file = path.join(config.repo, change.path);
    const findings = scanBuffer(readFileSync(file));
    if (findings.length) result.secrets.push({ rel: change.path, file, findings });
  }
  if (result.secrets.length) {
    git.unstage(config.repo, targets);
    printSecrets(log, result.secrets);
    result.status = "blocked";
    return result;
  }

  if (staged.length === 0) {
    log("No changes to commit.");
  } else {
    const message = options.message?.trim() || buildCommitMessage(config, staged);
    const hash = git.commit(config.repo, message, targets);
    result.commit = { hash, message };
    result.status = "committed";
    log(`✓ commit ${hash}  ${message}`);
  }

  if (options.push) {
    git.push(config.repo);
    result.pushed = true;
    log("✓ pushed");
  }
  return result;
}
