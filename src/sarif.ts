import { createHash } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { ArchiveResult } from "./archive/run.js";
import { redactText, type SecretFinding, type SecretRule } from "./archive/secrets.js";
import type { ScanResult } from "./commands/scan.js";
import type { LintReport } from "./lint/report.js";
import type { LintRule } from "./lint/types.js";
import { printable } from "./printable.js";
import { version } from "./version.js";
import { CLAUDE_PERMISSION_DESCRIPTION, CLAUDE_PERMISSION_RULE_ID } from "./archive/claude-settings.js";

/**
 * SARIF 2.1.0 output, the format GitHub code scanning and most CI dashboards
 * read: https://docs.oasis-open.org/sarif/sarif/v2.1.0/sarif-v2.1.0.html
 *
 * A result never holds a secret value: the message carries the redacted
 * preview only, like every other vefkit report.
 */

export const SARIF_SCHEMA = "https://docs.oasis-open.org/sarif/sarif/v2.1.0/errata01/os/schemas/sarif-schema-2.1.0.json";
const INFORMATION_URI = "https://github.com/VefkHQ/vefkit";

interface SarifRule {
  id: string;
  shortDescription: { text: string };
  helpUri?: string;
  defaultConfiguration?: { level: "error" | "warning" };
}

interface SarifResult {
  ruleId: string;
  ruleIndex?: number;
  level: "error" | "warning";
  message: { text: string };
  locations: {
    physicalLocation: {
      artifactLocation: { uri: string; uriBaseId?: string };
      region?: { startLine: number; startColumn?: number };
    };
  }[];
  partialFingerprints: Record<string, string>;
}

/**
 * A URI for a file: relative and `/`-separated when the file is inside the
 * scanned folder (resolved by the viewer against the checkout), a `file:` URI
 * otherwise. Each path segment is percent-encoded.
 */
export function artifactUri(file: string): { uri: string; uriBaseId?: string } {
  if (path.isAbsolute(file)) return { uri: pathToFileURL(file).href };
  const uri = file.split(/[\\/]/).map(encodeURIComponent).join("/");
  return { uri, uriBaseId: "%SRCROOT%" };
}

/** Stable across runs while rule, file, line and entry stay the same, so a re-run does not open a second alert. */
export function fingerprint(rule: string, file: string, line: number, entry?: string): string {
  const key = `${rule}\0${file.replace(/\\/g, "/")}\0${line}${entry !== undefined ? `\0${entry}` : ""}`;
  return createHash("sha256").update(key).digest("hex").slice(0, 32);
}

function log(rules: SarifRule[], results: SarifResult[]): string {
  const all = [...rules];
  const index = new Map(all.map((rule, i) => [rule.id, i]));
  if (results.some((r) => r.ruleId === CLAUDE_PERMISSION_RULE_ID) && !index.has(CLAUDE_PERMISSION_RULE_ID)) {
    index.set(CLAUDE_PERMISSION_RULE_ID, all.length);
    all.push({
      id: CLAUDE_PERMISSION_RULE_ID,
      shortDescription: { text: CLAUDE_PERMISSION_DESCRIPTION },
      defaultConfiguration: { level: "error" },
    });
  }
  for (const result of results) {
    const at = index.get(result.ruleId);
    if (at !== undefined) result.ruleIndex = at;
  }
  return JSON.stringify(
    {
      $schema: SARIF_SCHEMA,
      version: "2.1.0",
      runs: [
        {
          tool: { driver: { name: "vefkit", informationUri: INFORMATION_URI, version: version(), rules: all } },
          results,
        },
      ],
    },
    null,
    2,
  );
}

function secretRules(rules: readonly SecretRule[]): SarifRule[] {
  return rules.map((rule) => ({
    id: rule.id,
    shortDescription: { text: rule.description },
    ...(rule.rotate ? { helpUri: rule.rotate } : {}),
    defaultConfiguration: { level: "error" as const },
  }));
}

function secretResult(file: string, finding: SecretFinding, rules: readonly SecretRule[]): SarifResult {
  const inEntry = Boolean(finding.entry);
  // the line is one inside the member, not in the file a viewer would open
  const member = finding.member === undefined ? undefined : redactText(finding.member, rules);
  const inName = !inEntry && finding.line < 1;
  // Mask before percent-encoding the URI: encoding would hide a token from a rule.
  const safeFile = redactText(file, rules);
  return {
    ruleId: finding.rule,
    level: "error",
    message: {
      text: inEntry
        ? `${finding.description} (${finding.entry}): ${finding.preview}. Remove the entry from the approved commands and rotate the credential.`
        : inName
          ? `${finding.description} in the file or folder name: ${finding.preview}. Rename the file and rotate the credential.`
          : member !== undefined
            ? `${finding.description} in ${printable(member)}, line ${finding.line}: ${finding.preview}. Remove it from the document and rotate the credential.`
            : `${finding.description}: ${finding.preview}. Remove it from the file and rotate the credential.`,
    },
    locations: [
      {
        physicalLocation: {
          artifactLocation: artifactUri(safeFile),
          // a finding in a name or key path has no line; SARIF lines start at 1
          ...(finding.line > 0 && member === undefined ? { region: { startLine: finding.line } } : {}),
        },
      },
    ],
    partialFingerprints: { "vefkitSecret/v1": fingerprint(finding.rule, safeFile, finding.line, finding.entry ?? member) },
  };
}

/** `vefkit scan --format sarif`. Paths are the ones the text report prints. */
export function scanSarif(result: ScanResult, rules: readonly SecretRule[]): string {
  return log(
    secretRules(rules),
    result.secrets.flatMap((file) => file.findings.map((finding) => secretResult(file.file, finding, rules))),
  );
}

/** `vefkit archive --format sarif`. Paths are relative to the archive repo, which is what gets pushed. */
export function archiveSarif(result: ArchiveResult, rules: readonly SecretRule[]): string {
  return log(
    secretRules(rules),
    result.secrets.flatMap((file) => file.findings.map((finding) => secretResult(file.rel, finding, rules))),
  );
}

/** `vefkit lint --format sarif`. */
export function lintSarif(report: LintReport, rules: readonly LintRule[]): string {
  return log(
    rules.map((rule) => ({
      id: rule.id,
      shortDescription: { text: rule.description },
      // the document the rule enforces; an advisory rule has none
      ...(rule.source ? { helpUri: rule.source } : {}),
      defaultConfiguration: { level: rule.severity },
    })),
    report.findings.map((finding) => ({
      ruleId: finding.rule,
      level: finding.severity,
      message: { text: finding.message },
      locations: [
        {
          physicalLocation: {
            artifactLocation: artifactUri(finding.file),
            region: { startLine: finding.line, startColumn: finding.column },
          },
        },
      ],
      partialFingerprints: { "vefkitLint/v1": fingerprint(finding.rule, finding.file, finding.line) },
    })),
  );
}
