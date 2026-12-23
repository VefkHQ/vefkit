import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { SecretFinding } from "./archive/secrets.js";
import { ConfigError } from "./config.js";
import { portable } from "./printable.js";

/** Default baseline file, looked up in the folder `vefkit scan` runs in. */
export const BASELINE_FILE = ".vefkit-baseline.json";

export interface BaselineEntry {
  fingerprint: string;
  rule: string;
  path: string;
}

/**
 * SHA-256 of rule id + path + the matched text. The line is left out so a
 * finding survives a move, and the text is in so a changed secret is new.
 * Unlike the SARIF fingerprint (`vefkitSecret/v1`: rule, path and line, for
 * code scanning alerts), this one is meant to be stored and never holds a line.
 */
export function baselineFingerprint(rule: string, file: string, digest: string): string {
  return createHash("sha256").update(`${rule}\0${portable(file)}\0${digest}`).digest("hex");
}

/** One entry per distinct fingerprint, sorted, so writing twice gives the same bytes. */
export function baselineEntries(secrets: readonly { file: string; findings: readonly SecretFinding[] }[]): BaselineEntry[] {
  const byFingerprint = new Map<string, BaselineEntry>();
  for (const { file, findings } of secrets) {
    for (const f of findings) {
      const fingerprint = baselineFingerprint(f.rule, file, f.digest ?? "");
      byFingerprint.set(fingerprint, { fingerprint, rule: f.rule, path: portable(file) });
    }
  }
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return [...byFingerprint.values()].sort(
    (a, b) => cmp(a.path, b.path) || cmp(a.rule, b.rule) || cmp(a.fingerprint, b.fingerprint),
  );
}

export function writeBaseline(file: string, entries: readonly BaselineEntry[]): void {
  writeFileSync(file, JSON.stringify({ version: 1, findings: entries }, null, 2) + "\n");
}

export function readBaseline(file: string): BaselineEntry[] {
  let doc: unknown;
  try {
    doc = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    throw new ConfigError(`cannot read baseline ${file}: ${(err as Error).message}`);
  }
  const list = (doc as { version?: unknown; findings?: unknown } | null)?.findings;
  if ((doc as { version?: unknown } | null)?.version !== 1 || !Array.isArray(list)) {
    throw new ConfigError(`baseline ${file} is not a vefkit baseline (expected version 1)`);
  }
  return list.map((e: unknown) => {
    const { fingerprint, rule, path: p } = (e ?? {}) as Record<string, unknown>;
    if (typeof fingerprint !== "string" || typeof rule !== "string" || typeof p !== "string") {
      throw new ConfigError(`baseline ${file} has an entry without fingerprint, rule and path`);
    }
    return { fingerprint, rule, path: p };
  });
}

/**
 * Whether this run looked at the entry's file: under a scanned path and not skipped
 * (excluded, too large, unreadable, binary, a symlink, ignored). An entry for a file
 * nobody looked at is neither resolved nor dropped when the baseline is rewritten.
 */
export function wasChecked(
  entry: BaselineEntry,
  roots: readonly string[],
  skipped: readonly { rel: string }[],
  cwd: string,
): boolean {
  const abs = path.resolve(cwd, entry.path);
  const inside = roots.some((root) => {
    const rel = path.relative(path.resolve(cwd, root), abs);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  });
  if (!inside) return false;
  return !skipped.some(({ rel }) => {
    const skippedAbs = path.resolve(cwd, rel);
    // a skipped folder is listed without a trailing slash; a file is never a prefix of another path
    const under = path.relative(skippedAbs, abs);
    return under === "" || (!under.startsWith("..") && !path.isAbsolute(under));
  });
}

/** The old entries this run did not check, kept when the baseline is rewritten, plus the new ones. */
export function mergeBaseline(
  old: readonly BaselineEntry[],
  fresh: readonly BaselineEntry[],
  roots: readonly string[],
  skipped: readonly { rel: string }[],
  cwd: string,
): BaselineEntry[] {
  const byFingerprint = new Map<string, BaselineEntry>();
  for (const e of old) if (!wasChecked(e, roots, skipped, cwd)) byFingerprint.set(e.fingerprint, e);
  for (const e of fresh) byFingerprint.set(e.fingerprint, e);
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return [...byFingerprint.values()].sort(
    (a, b) => cmp(a.path, b.path) || cmp(a.rule, b.rule) || cmp(a.fingerprint, b.fingerprint),
  );
}

export interface BaselineApplied {
  /** findings that are not in the baseline */
  secrets: { file: string; findings: SecretFinding[] }[];
  suppressed: number;
  /** entries nothing matches any more, among the files this run looked at */
  resolved: BaselineEntry[];
}

/**
 * Drops the findings the baseline lists. An entry for a file this run did not
 * check (outside `roots`, or in `skipped`) is not called resolved.
 */
export function applyBaseline(
  secrets: readonly { file: string; findings: SecretFinding[] }[],
  entries: readonly BaselineEntry[],
  roots: readonly string[],
  skipped: readonly { rel: string }[],
  cwd: string,
): BaselineApplied {
  const known = new Set(entries.map((e) => e.fingerprint));
  const found = new Set<string>();
  let suppressed = 0;
  const kept: { file: string; findings: SecretFinding[] }[] = [];
  for (const { file, findings } of secrets) {
    const fresh = findings.filter((f) => {
      const fingerprint = baselineFingerprint(f.rule, file, f.digest ?? "");
      found.add(fingerprint);
      if (!known.has(fingerprint)) return true;
      suppressed++;
      return false;
    });
    if (fresh.length) kept.push({ file, findings: fresh });
  }
  return { secrets: kept, suppressed, resolved: entries.filter((e) => !found.has(e.fingerprint) && wasChecked(e, roots, skipped, cwd)) };
}
