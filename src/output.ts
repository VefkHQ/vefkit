import type { ArchiveResult } from "./archive/run.js";
import { redactText, type SecretFinding } from "./archive/secrets.js";
import type { ScanResult } from "./commands/scan.js";
import { portable } from "./printable.js";

/**
 * Machine-readable output. With `--format json` a command prints exactly one
 * JSON document on stdout and nothing else; errors stay text on stderr and the
 * exit codes do not change. The shapes are documented in docs/output-formats.md and pinned
 * by tests: changing one is a visible decision, not a side effect.
 */

/** Validates a `--format` value. An unknown one is a usage error (exit code 2). */
export function parseFormat<T extends string>(value: string | undefined, allowed: readonly T[]): T {
  const format = value ?? allowed[0]!;
  if ((allowed as readonly string[]).includes(format)) return format as T;
  const list = allowed.map((name) => `"${name}"`);
  const choices = list.length > 1 ? `${list.slice(0, -1).join(", ")} or ${list.at(-1)}` : list[0];
  throw Object.assign(new Error(`--format must be ${choices} (got "${format}")`), {
    code: "ERR_PARSE_ARGS_INVALID_OPTION_VALUE",
  });
}

export interface SecretRow {
  file: string;
  /** 1-based; 0 when the secret is in the file or folder name */
  line: number;
  rule: string;
  description: string;
  /** redacted, safe to log */
  preview: string;
  /** key path for a finding in a structured config (e.g. `permissions.allow[0]`) */
  entry?: string;
  /** name of the file inside a ZIP container; `line` is a line of that file */
  member?: string;
}

function rows(file: string, findings: readonly SecretFinding[]): SecretRow[] {
  return findings.map((f) => ({
    file: portable(redactText(file)),
    line: f.line,
    rule: f.rule,
    description: f.description,
    preview: f.preview,
    ...(f.entry ? { entry: f.entry } : {}),
    ...(f.member !== undefined ? { member: redactText(f.member) } : {}),
  }));
}

/** The `vefkit archive --format json` document, built from the same result the text report prints. */
export function archiveReport(result: ArchiveResult, disabledRules: readonly string[] = []) {
  return {
    status: result.status,
    sources: result.plans.map((plan) => ({
      from: portable(redactText(plan.source.from)),
      to: redactText(plan.source.to),
      missing: plan.missing,
      added: plan.add.length,
      modified: plan.modify.length,
      removed: plan.remove.length,
      unchanged: plan.unchanged,
      ...(plan.keptForEmptySource && { keptForEmptySource: plan.keptForEmptySource }),
      ...(plan.keptUncommitted && { keptUncommitted: plan.keptUncommitted.length }),
      excluded: plan.skipped.length - (plan.coverage?.skipped ?? 0),
      // Report counts only, including when a file name blocked the scan.
      ...(plan.coverage && { coverage: { ...plan.coverage, rewritten: plan.coverage.rewritten.length } }),
      ...(plan.redacted && { redacted: plan.redacted.map(({ rel, rules, wasArchived }) => ({
        file: portable(redactText(rel)), rules, ...(wasArchived && { wasArchived }),
      })) }),
    })),
    secrets: result.secrets.flatMap((file) => rows(file.file, file.findings).map((row) => ({ ...row, archivePath: portable(redactText(file.rel)) }))),
    allowed: result.allowed.map((file) => portable(redactText(file))),
    unscanned: result.unscanned.map((entry) => ({ file: portable(redactText(entry.rel)), reason: redactText(entry.reason) })),
    disabledRules: [...disabledRules],
    suppressed: result.suppressed,
    commit: result.commit ?? null,
    pushed: result.pushed,
  };
}

/** The `vefkit scan --format json` document. */
export function scanReport(
  result: ScanResult,
  notices: readonly { where: string; reason: string }[] = [],
  disabledRules: readonly string[] = [],
) {
  return {
    status: result.secrets.length ? "findings" : result.unscanned.length ? "unchecked" : "clean",
    scanned: result.scanned,
    skipped: result.skipped.length,
    secrets: result.secrets.flatMap((file) => rows(file.file, file.findings)),
    unscanned: result.unscanned.map((entry) => ({ file: portable(redactText(entry.file)), reason: redactText(entry.reason) })),
    notices: notices.map((notice) => redactText(`${notice.where} was not applied (${notice.reason})`)),
    disabledRules: [...disabledRules],
    suppressed: result.suppressed,
  };
}

export const toJson = (value: unknown): string => JSON.stringify(value, null, 2);
