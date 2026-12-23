import { portable, printable, printablePath } from "../printable.js";
import type { LintFinding } from "./types.js";

export interface LintReport {
  /** every file that was checked, as printed */
  files: string[];
  findings: LintFinding[];
  /** files that were found but not read, with the reason */
  skipped: { rel: string; reason: string }[];
}

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function totals(findings: readonly LintFinding[]): { errors: number; warnings: number } {
  let errors = 0;
  for (const finding of findings) if (finding.severity === "error") errors++;
  return { errors, warnings: findings.length - errors };
}

/** Lines for people: findings grouped by file, then one summary line. */
export function formatText(report: LintReport): string[] {
  const lines: string[] = [];
  const { errors, warnings } = totals(report.findings);
  let current = "";
  const width = Math.max(0, ...report.findings.map((f) => `${f.line}:${f.column}`.length));
  for (const finding of report.findings) {
    if (finding.file !== current) {
      current = finding.file;
      lines.push(printablePath(current));
    }
    const where = `${finding.line}:${finding.column}`.padEnd(width);
    lines.push(`  ${where}  ${finding.severity.padEnd(7)}  ${printable(finding.message)}  ${finding.rule}`);
  }
  for (const entry of report.skipped) lines.push(`! ${printablePath(entry.rel)} was not checked (${entry.reason})`);
  const checked = count(report.files.length, "file");
  if (report.findings.length === 0) {
    lines.push(`✓ Lint: no findings in ${checked}.`);
  } else {
    const withFindings = new Set(report.findings.map((f) => f.file)).size;
    const mark = errors ? "✗" : "!";
    lines.push(`${mark} Lint: ${count(errors, "error")}, ${count(warnings, "warning")} in ${withFindings} of ${checked}.`);
  }
  return lines;
}

/** The `--format json` document. Its shape is part of the public interface: see README "Lint output". */
export function formatJson(report: LintReport, fixed?: number): string {
  const { errors, warnings } = totals(report.findings);
  return JSON.stringify(
    {
      version: 1,
      files: report.files,
      findings: report.findings.map((f) => ({
        file: portable(f.file),
        line: f.line,
        column: f.column,
        severity: f.severity,
        rule: f.rule,
        message: f.message,
        fixable: f.fix !== undefined,
      })),
      skipped: report.skipped.map((s) => ({ file: portable(s.rel), reason: s.reason })),
      errors,
      warnings,
      // present only for a --fix run: the number of findings that were repaired
      ...(fixed === undefined ? {} : { fixed }),
    },
    null,
    2,
  );
}
