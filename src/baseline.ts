import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { SecretFinding } from "./archive/secrets.js";
import { ConfigError } from "./config.js";
import { portable } from "./printable.js";

/** Default baseline file, looked up in the folder `vefkit scan` runs in. */
export const BASELINE_FILE = ".vefkit-baseline.json";

/** How standard input is named in a report; not a path. */
export const STDIN_NAME = "(stdin)";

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

/** A path below `dir`, or `dir` itself, seen from `dir`; null for anything else. */
function below(dir: string, file: string): string | null {
  const rel = path.relative(dir, file);
  return rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel) ? null : rel;
}

/**
 * The folder the paths in a baseline are relative to: the one the command runs
 * in, or the folder of the baseline when that lies outside it. So a run in a
 * subfolder with `--baseline ../.vefkit-baseline.json` reads the same paths as
 * a run from the top.
 */
export function baselineBase(baseline: string, cwd: string): string {
  const dir = path.dirname(baseline);
  return below(cwd, dir) === null ? dir : cwd;
}

/** The name of a scanned file in a baseline with this base; a file outside the base keeps the printed one. */
export function baselineName(file: string, cwd: string, base: string): string {
  if (base === cwd || file === STDIN_NAME) return file;
  return below(base, path.resolve(cwd, file)) ?? file;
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
  base: string = cwd,
): boolean {
  const abs = path.resolve(base, entry.path);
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
  base: string = cwd,
): BaselineEntry[] {
  const byFingerprint = new Map<string, BaselineEntry>();
  for (const e of old) if (!wasChecked(e, roots, skipped, cwd, base)) byFingerprint.set(e.fingerprint, e);
  for (const e of fresh) byFingerprint.set(e.fingerprint, e);
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return [...byFingerprint.values()].sort(
    (a, b) => cmp(a.path, b.path) || cmp(a.rule, b.rule) || cmp(a.fingerprint, b.fingerprint),
  );
}

export interface MovedEntry {
  rule: string;
  /** the file that has the finding now, and the one in the baseline */
  file: string;
  from: string;
}

export interface BaselineApplied {
  /** findings that are not in the baseline */
  secrets: { file: string; findings: SecretFinding[] }[];
  suppressed: number;
  /** entries nothing matches any more, among the files this run looked at */
  resolved: BaselineEntry[];
  /** suppressed findings whose file was renamed since the baseline was written */
  moved: MovedEntry[];
}

/**
 * Drops the findings the baseline lists. An entry for a file this run did not
 * check (outside `roots`, or in `skipped`) is not called resolved.
 *
 * An entry also covers the same secret in another file when its own file is
 * gone (a rename), and the same secret in its own file under another rule (an
 * update of vefkit can give a value a more exact rule). It covers one file
 * only: a second copy of the secret is a new finding.
 */
export function applyBaseline(
  secrets: readonly { file: string; findings: SecretFinding[] }[],
  entries: readonly BaselineEntry[],
  roots: readonly string[],
  skipped: readonly { rel: string }[],
  cwd: string,
  base: string = cwd,
): BaselineApplied {
  const known = new Set(entries.map((e) => e.fingerprint));
  const matched = new Set<string>();
  // First the exact matches, so that no entry is taken for a rename while it still has its own finding.
  const direct = (rule: string, file: string, digest: string) => {
    // a baseline written by an older version from a subfolder has paths relative to that folder
    const names = new Set([baselineName(file, cwd, base), file]);
    return [...names].map((name) => baselineFingerprint(rule, name, digest)).find((print) => known.has(print));
  };
  for (const { file, findings } of secrets) {
    for (const f of findings) {
      const print = direct(f.rule, file, f.digest ?? "");
      if (print) matched.add(print);
    }
  }
  const open = entries.filter((e) => !matched.has(e.fingerprint)).map((e) => ({ ...e, gone: !existsSync(path.resolve(base, e.path)) }));
  /** fingerprint of a renamed entry -> the one file it now stands for */
  const takenBy = new Map<string, string>();
  const moved: MovedEntry[] = [];
  const related = (name: string, digest: string) =>
    open.find((e) => {
      const same = e.path === portable(name);
      if (!same && (!e.gone || (takenBy.get(e.fingerprint) ?? name) !== name)) return false;
      return baselineFingerprint(e.rule, e.path, digest) === e.fingerprint;
    });
  let suppressed = 0;
  const kept: { file: string; findings: SecretFinding[] }[] = [];
  for (const { file, findings } of secrets) {
    const name = baselineName(file, cwd, base);
    const fresh = findings.filter((f) => {
      const digest = f.digest ?? "";
      if (!direct(f.rule, file, digest)) {
        const entry = digest ? related(name, digest) : undefined;
        if (!entry) return true;
        if (entry.path !== portable(name) && !takenBy.has(entry.fingerprint)) {
          moved.push({ rule: f.rule, file: portable(file), from: entry.path });
          takenBy.set(entry.fingerprint, name);
        }
        matched.add(entry.fingerprint);
      }
      suppressed++;
      return false;
    });
    if (fresh.length) kept.push({ file, findings: fresh });
  }
  const resolved = entries.filter((e) => !matched.has(e.fingerprint) && wasChecked(e, roots, skipped, cwd, base));
  return { secrets: kept, suppressed, resolved, moved };
}
