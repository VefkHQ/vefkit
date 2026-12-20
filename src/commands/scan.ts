import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { createExcludeMatcher, DEFAULT_EXCLUDES, formatSize, NOISE_EXCLUDES, parseSize } from "../archive/exclude.js";
import { formatSkippedSummary } from "../archive/run.js";
import { scanFile as scanBytes, type SecretFinding } from "../archive/secrets.js";
import { walkSource, type SkippedEntry } from "../archive/sync.js";
import { ConfigError, expandHome } from "../config.js";
import type { Command } from "./types.js";

const MAX_FILE_SIZE = parseSize("10MB");

export interface ScanResult {
  /** text files whose content was read and checked; binary and unreadable files are in `skipped` */
  scanned: number;
  skipped: SkippedEntry[];
  /** files with at least one finding; `file` is the path as it is printed */
  secrets: { file: string; findings: SecretFinding[] }[];
  /** files that were read but could not be checked, such as a gzip that is corrupt or too large once unpacked; also in `skipped` */
  unscanned: { file: string; reason: string }[];
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/**
 * Runs the secret rules on folders and files. Needs no config and no git repo.
 * Folders are walked with the noise excludes plus `exclude`; with `asArchive`
 * the secret group is skipped too, as `vefkit archive` would skip it. A regular
 * file that is named directly is always scanned. Symlinks are never followed,
 * and what could not be read is reported as skipped.
 */
export function scanPaths(
  paths: readonly string[],
  cwd: string,
  exclude: readonly string[] = [],
  asArchive = false,
): ScanResult {
  const matcher = createExcludeMatcher(exclude, asArchive ? DEFAULT_EXCLUDES : NOISE_EXCLUDES);
  const result: ScanResult = { scanned: 0, skipped: [], secrets: [], unscanned: [] };
  const seen = new Set<string>();
  const display = (abs: string) => {
    const rel = path.relative(cwd, abs);
    return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel : abs;
  };
  const unreadable = (err: unknown) => `could not read (${(err as NodeJS.ErrnoException).code ?? "error"})`;
  const scanFile = (abs: string) => {
    if (seen.has(abs)) return;
    seen.add(abs);
    let buf: Buffer;
    try {
      buf = readFileSync(abs);
    } catch (err) {
      result.skipped.push({ rel: display(abs), reason: unreadable(err) });
      return;
    }
    // the same check `vefkit archive` runs: gzip is unpacked in memory first
    const found = scanBytes(buf, MAX_FILE_SIZE);
    if (found.unscanned !== null) {
      result.skipped.push({ rel: display(abs), reason: found.unscanned });
      if (found.unscanned !== "binary") result.unscanned.push({ file: display(abs), reason: found.unscanned });
      return;
    }
    result.scanned++;
    if (found.findings.length) result.secrets.push({ file: display(abs), findings: found.findings });
  };

  for (const given of paths) {
    const abs = path.resolve(cwd, expandHome(given));
    // lstat on purpose: like `vefkit archive`, scan never follows a symlink
    const stat = lstatSync(abs, { throwIfNoEntry: false });
    if (!stat) throw new ConfigError(`path does not exist: ${given}`);
    if (stat.isSymbolicLink()) {
      result.skipped.push({ rel: display(abs), reason: "symlink" });
    } else if (stat.isDirectory()) {
      const skipped: SkippedEntry[] = [];
      // The only caller that opts out of walkSource's protection: a scanner
      // must look at `.env`, `*.pem`, `id_rsa*` and similar names, otherwise a
      // folder holding a leaked key could report a clean scan. By default they
      // are walked; `--as-archive` puts the secret group back on the skip list.
      walkSource(
        abs,
        matcher,
        MAX_FILE_SIZE,
        (_rel, file) => scanFile(file),
        skipped,
        (rel, err) => skipped.push({ rel: rel ? `${rel}/` : ".", reason: unreadable(err) }),
        false,
      );
      for (const entry of skipped) result.skipped.push({ ...entry, rel: display(path.join(abs, entry.rel)) });
    } else if (!stat.isFile()) {
      result.skipped.push({ rel: display(abs), reason: "not a regular file" });
    } else if (stat.size > MAX_FILE_SIZE) {
      result.skipped.push({
        rel: display(abs),
        reason: `larger than ${formatSize(MAX_FILE_SIZE)} (${formatSize(stat.size)})`,
      });
    } else {
      scanFile(abs);
    }
  }
  return result;
}

export const scanCommand: Command = {
  name: "scan",
  summary: "Run the secret rules on any folder or file; no config or git repo needed",
  usage: `Usage: vefkit scan [path...] [options]

Scans folders and files for secrets with the same rules "vefkit archive" uses
and reports file, line and rule with the value redacted. Nothing is written.
Without a path the current folder is scanned.

Folders are walked with the noise excludes (.git, node_modules, build output,
media, archives) and files over 10 MB are skipped. .env files, key files,
.npmrc, .netrc and raw .jsonl transcripts are scanned. Use --as-archive to skip
them the way "vefkit archive" does, e.g. to preview what archive would block.
A file named directly is always scanned. Symlinks are never followed. Binary
files and files that cannot be read are counted as skipped, not as scanned.
A vefkit.config.json in the folder is not read.

Options:
  -e, --exclude <pattern>  skip matching files or folders; can be repeated
  --as-archive             also skip secret files and transcripts, as archive does
  -v, --verbose            list every skipped file
  -h, --help               show this help

Exit codes: 0 clean, 1 secrets found, 2 usage error.`,

  async run({ argv, cwd, log }) {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        exclude: { type: "string", short: "e", multiple: true },
        "as-archive": { type: "boolean" },
        verbose: { type: "boolean", short: "v" },
        help: { type: "boolean", short: "h" },
      },
    });
    if (values.help) {
      log(this.usage);
      return 0;
    }

    const result = scanPaths(
      positionals.length ? positionals : ["."],
      cwd,
      values.exclude ?? [],
      values["as-archive"] ?? false,
    );
    const counts = `${plural(result.scanned, "file")} scanned, ${result.skipped.length} skipped`;

    if (result.secrets.length) {
      const total = result.secrets.reduce((n, f) => n + f.findings.length, 0);
      log(`✗ Secret scan: ${plural(total, "finding")} in ${plural(result.secrets.length, "file")}. ${counts}.`);
      for (const file of result.secrets) {
        log(`  ${file.file}`);
        for (const f of file.findings) log(`    line ${f.line}: ${f.description} [${f.rule}]  ${f.preview}`);
      }
    } else if (result.unscanned.length) {
      // "clean" would hide the files that were never checked
      log(`! Secret scan: no secrets in the files it could check, but ${plural(result.unscanned.length, "file")} not checked. ${counts}.`);
    } else {
      log(`✓ Secret scan: clean. ${counts}.`);
    }
    if (result.unscanned.length) {
      log(`  Not checked for secrets (listed by name):`);
      for (const file of result.unscanned) log(`    ${file.file}  (${file.reason})`);
    }
    if (result.skipped.length) {
      log(formatSkippedSummary(result.skipped));
      if (values.verbose) for (const entry of result.skipped) log(`    - ${entry.rel}  (${entry.reason})`);
    }
    if (result.secrets.length) {
      log("");
      log("  Remove or rotate the secret. For a false positive, add vefkit-allow to the line.");
    }
    return result.secrets.length ? 1 : 0;
  },
};
