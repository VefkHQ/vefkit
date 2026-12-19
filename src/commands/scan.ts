import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { createExcludeMatcher, formatSize, parseSize } from "../archive/exclude.js";
import { formatSkippedSummary } from "../archive/run.js";
import { scanBuffer, type SecretFinding } from "../archive/secrets.js";
import { walkSource, type SkippedEntry } from "../archive/sync.js";
import { ConfigError, expandHome } from "../config.js";
import type { Command } from "./types.js";

const MAX_FILE_SIZE = parseSize("10MB");

export interface ScanResult {
  /** files whose content was read and checked */
  scanned: number;
  skipped: SkippedEntry[];
  /** files with at least one finding; `file` is the path as it is printed */
  secrets: { file: string; findings: SecretFinding[] }[];
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/**
 * Runs the secret rules on folders and files. Needs no config and no git repo.
 * Folders are walked with the built-in excludes plus `exclude`; a file that is
 * named directly is always scanned, whatever its name.
 */
export function scanPaths(paths: readonly string[], cwd: string, exclude: readonly string[] = []): ScanResult {
  const matcher = createExcludeMatcher(exclude);
  const result: ScanResult = { scanned: 0, skipped: [], secrets: [] };
  const seen = new Set<string>();
  const display = (abs: string) => {
    const rel = path.relative(cwd, abs);
    return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel : abs;
  };
  const scanFile = (abs: string) => {
    if (seen.has(abs)) return;
    seen.add(abs);
    result.scanned++;
    const findings = scanBuffer(readFileSync(abs));
    if (findings.length) result.secrets.push({ file: display(abs), findings });
  };

  for (const given of paths) {
    const abs = path.resolve(cwd, expandHome(given));
    if (!existsSync(abs)) throw new ConfigError(`path does not exist: ${given}`);
    const stat = statSync(abs);
    if (stat.isDirectory()) {
      const skipped: SkippedEntry[] = [];
      walkSource(abs, matcher, MAX_FILE_SIZE, (_rel, file) => scanFile(file), skipped);
      for (const entry of skipped) result.skipped.push({ ...entry, rel: display(path.join(abs, entry.rel)) });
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

Folders are walked with the built-in excludes (.git, node_modules, .env files,
key files, raw .jsonl transcripts, media, files over 10 MB). A file given as a
path is always scanned. A vefkit.config.json in the folder is not read.

Options:
  -e, --exclude <pattern>  skip matching files or folders; can be repeated
                           ("!pattern" re-includes a built-in exclude)
  -v, --verbose            list every skipped file
  -h, --help               show this help

Exit codes: 0 clean, 1 secrets found, 2 usage error.`,

  async run({ argv, cwd, log }) {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        exclude: { type: "string", short: "e", multiple: true },
        verbose: { type: "boolean", short: "v" },
        help: { type: "boolean", short: "h" },
      },
    });
    if (values.help) {
      log(this.usage);
      return 0;
    }

    const result = scanPaths(positionals.length ? positionals : ["."], cwd, values.exclude ?? []);
    const counts = `${plural(result.scanned, "file")} scanned, ${result.skipped.length} skipped`;

    if (result.secrets.length) {
      const total = result.secrets.reduce((n, f) => n + f.findings.length, 0);
      log(`✗ Secret scan: ${plural(total, "finding")} in ${plural(result.secrets.length, "file")}. ${counts}.`);
      for (const file of result.secrets) {
        log(`  ${file.file}`);
        for (const f of file.findings) log(`    line ${f.line}: ${f.description} [${f.rule}]  ${f.preview}`);
      }
    } else {
      log(`✓ Secret scan: clean. ${counts}.`);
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
