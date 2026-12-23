import { createHash } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { ArchiveResult } from "./archive/run.js";
import type { SecretFinding, SecretRule } from "./archive/secrets.js";
import type { ScanResult } from "./commands/scan.js";
import type { LintReport } from "./lint/report.js";
import type { LintRule } from "./lint/types.js";
import { version } from "./version.js";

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

/** Stable across runs while rule, file and line stay the same, so a re-run does not open a second alert. */
export function fingerprint(rule: string, file: string, line: number): string {
  return createHash("sha256").update(`${rule}\0${file.replace(/\\/g, "/")}\0${line}`).digest("hex").slice(0, 32);
}

function log(rules: SarifRule[], results: SarifResult[]): string {
  const index = new Map(rules.map((rule, i) => [rule.id, i]));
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
          tool: { driver: { name: "vefkit", informationUri: INFORMATION_URI, version: version(), rules } },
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

function secretResult(file: string, finding: SecretFinding): SarifResult {
  const inName = finding.line < 1;
  return {
    ruleId: finding.rule,
    level: "error",
    message: {
      text: inName
        ? `${finding.description} in the file or folder name: ${finding.preview}. Rename the file and rotate the credential.`
        : `${finding.description}: ${finding.preview}. Remove it from the file and rotate the credential.`,
    },
    locations: [
      {
        physicalLocation: {
          artifactLocation: artifactUri(file),
          // a finding in a name has no line; SARIF lines start at 1
          ...(inName ? {} : { region: { startLine: finding.line } }),
        },
      },
    ],
    partialFingerprints: { "vefkitSecret/v1": fingerprint(finding.rule, file, finding.line) },
  };
}

/** `vefkit scan --format sarif`. Paths are the ones the text report prints. */
export function scanSarif(result: ScanResult, rules: readonly SecretRule[]): string {
  return log(
    secretRules(rules),
    result.secrets.flatMap((file) => file.findings.map((finding) => secretResult(file.file, finding))),
  );
}

/** `vefkit archive --format sarif`. Paths are relative to the archive repo, which is what gets pushed. */
export function archiveSarif(result: ArchiveResult, rules: readonly SecretRule[]): string {
  return log(
    secretRules(rules),
    result.secrets.flatMap((file) => file.findings.map((finding) => secretResult(file.rel, finding))),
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
