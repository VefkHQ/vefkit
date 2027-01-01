import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { ConfigError, JS_CONFIG_FILENAMES, loadConfig } from "../config.js";
import { discover } from "../lint/discover.js";
import { runRules } from "../lint/engine.js";
import { applyFixes, unifiedDiff, withText } from "../lint/fix.js";
import { formatJson, formatText, totals, type LintReport } from "../lint/report.js";
import { defaultSeverity, type LintConfig, type LintRule } from "../lint/types.js";
import { closest } from "../closest.js";
import { LINT_RULES } from "../lint/rules/index.js";
import { parseFormat } from "../output.js";
import { lintSarif } from "../sarif.js";
import type { Command, OptionSpec } from "./types.js";

const options = {
  format: { type: "string", value: ["text", "json", "sarif"] },
  "max-warnings": { type: "string" },
  fix: { type: "boolean" },
  "dry-run": { type: "boolean", short: "n" },
  config: { type: "string", short: "c", value: "file" },
  explain: { type: "string" },
  help: { type: "boolean", short: "h" },
} as const satisfies Readonly<Record<string, OptionSpec>>;

function usageError(message: string): Error {
  return Object.assign(new Error(message), { code: "ERR_PARSE_ARGS_INVALID_OPTION_VALUE" });
}

/** The `lint` section of the config, or the defaults when the folder has no config file. */
async function lintConfig(cwd: string, explicit?: string): Promise<LintConfig> {
  try {
    return (await loadConfig(cwd, explicit)).lint ?? { rules: {} };
  } catch (err) {
    // lint works without a config. Only a file that was named, or one that is broken, is an error.
    const missing = err instanceof ConfigError && err.message.startsWith("no vefkit.config.json");
    if (explicit || !missing) throw err;
    return { rules: {} };
  }
}

/** What `vefkit lint --explain <rule>` prints: what the rule checks, why, and what it is based on. */
export function explainRule(rule: LintRule): string[] {
  const lines = [
    rule.id,
    `  ${rule.description}`,
    "",
    `  Why:      ${rule.rationale}`,
    `  Default:  ${defaultSeverity(rule)}${rule.advisory ? ` (advisory; "${rule.severity}" is the usual setting)` : ""}`,
    `  Files:    ${rule.kinds.join(", ")}`,
  ];
  if (rule.advisory) {
    lines.push("  Source:   none. This is advice, not something a vendor document requires.");
    lines.push(`  Enable:   { "lint": { "rules": { "${rule.id}": "${rule.severity}" } } }`);
  } else {
    lines.push(`  Source:   ${rule.source}`);
    lines.push(`  Checked:  ${rule.checkedAt}`);
  }
  return lines;
}

export const lintCommand: Command = {
  name: "lint",
  summary: "Check the files that steer coding agents (CLAUDE.md, AGENTS.md, skills, .mcp.json, .cursor/mcp.json)",
  usage: `Usage: vefkit lint [path...] [options]

Checks agent instruction and config files and reports file, line, rule and
message. Nothing is written unless --fix is given. Without a path the current folder is checked.

Files: CLAUDE.md, CLAUDE.local.md, AGENTS.md and GEMINI.md at any depth,
.github/copilot-instructions.md, .github/instructions/**/*.instructions.md,
every SKILL.md, every .mcp.json and .cursor/mcp.json, and below a .claude folder settings.json,
settings.local.json and Markdown files; hooks/hooks.json of a Claude Code plugin. Folders are walked with the
noise excludes (.git, node_modules, build output); symlinks are never followed; files over 1 MB are
skipped and listed. A file named directly must be one of these.

Rules are switched off or changed under "lint.rules" in vefkit.config.json:
  { "lint": { "rules": { "no-secrets": "warning", "some-rule": "off" } } }
The config file is optional; ${JS_CONFIG_FILENAMES.join(" and ")} are read only with --config.

Options:
      --format <text|json|sarif>
                            report for people (default), one JSON document,
                            or SARIF 2.1.0 for code scanning
      --max-warnings <n>    exit 1 when there are more than n warnings
      --fix                 repair the findings that have exactly one correct fix,
                            then report what is left
  -n, --dry-run             with --fix: print the changes as a diff, write nothing
  -c, --config <path>       config file (default: ./vefkit.config.json, if present)
      --explain <rule>      print why a rule exists, the document it enforces and
                            the day it was last compared with it; checks nothing
  -h, --help                show this help

Exit codes: 0 no errors, 1 an error finding or too many warnings,
            2 usage or config error.`,

  options,
  positionals: "file",

  async run({ argv, cwd, log }) {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options,
    });
    if (values.help) {
      log(this.usage);
      return 0;
    }
    if (values.explain !== undefined) {
      const rule = LINT_RULES.find((candidate) => candidate.id === values.explain);
      if (!rule) {
        const suggestion = closest(values.explain, LINT_RULES.map((candidate) => candidate.id));
        throw new ConfigError(
          `--explain: no rule "${values.explain}"${suggestion ? `; did you mean "${suggestion}"?` : ""}\n  "vefkit rules --lint" lists them`,
        );
      }
      for (const line of explainRule(rule)) log(line);
      return 0;
    }
    const format = parseFormat(values.format, ["text", "json", "sarif"]);
    let maxWarnings = Infinity;
    if (values["max-warnings"] !== undefined) {
      if (!/^\d+$/.test(values["max-warnings"])) {
        throw usageError(`--max-warnings must be a whole number (got "${values["max-warnings"]}")`);
      }
      maxWarnings = Number(values["max-warnings"]);
    }

    if (values["dry-run"] && !values.fix) throw usageError("--dry-run needs --fix");
    if (values["dry-run"] && format !== "text") throw usageError("--fix --dry-run prints a diff; use it without --format");

    const config = await lintConfig(cwd, values.config);
    let found;
    try {
      found = discover(positionals.length ? positionals : ["."], cwd);
    } catch (err) {
      throw new ConfigError((err as Error).message);
    }
    let files = found.files;
    let findings = runRules(files, config);
    let fixed: number | undefined;
    if (values.fix) {
      const repaired = applyFixes(files, findings);
      fixed = repaired.reduce((n, entry) => n + entry.fixed, 0);
      for (const entry of repaired) {
        if (values["dry-run"]) for (const line of unifiedDiff(entry.file.rel, entry.before, entry.after)) log(line);
        // only files that discovery found are ever written, each in place
        else writeFileSync(entry.file.abs, entry.after);
      }
      // one more run on the repaired text says what is left
      const after = new Map(repaired.map((entry) => [entry.file.abs, entry.after]));
      files = files.map((file) => (after.has(file.abs) ? withText(file, after.get(file.abs)!) : file));
      findings = runRules(files, config);
    }
    const report: LintReport = { files: files.map((file) => file.rel), findings, skipped: found.skipped };

    if (format === "json") {
      log(formatJson(report, fixed));
    } else if (format === "sarif") {
      log(lintSarif(report, LINT_RULES));
    } else if (report.files.length === 0 && report.skipped.length === 0) {
      log("Nothing to lint: no CLAUDE.md, AGENTS.md, GEMINI.md, Copilot instructions, SKILL.md, .mcp.json, .cursor/mcp.json or .claude files here.");
    } else {
      for (const line of formatText(report)) log(line);
      if (fixed !== undefined) {
        const fixable = findings.filter((finding) => finding.fix !== undefined).length;
        log(
          `${values["dry-run"] ? "Dry run, nothing written: would fix" : "fixed"} ${fixed}, remaining ${findings.length}` +
            (fixable ? ` (${fixable} more can be fixed by running --fix again or after the file parses)` : "") +
            ".",
        );
      } else {
        const fixable = findings.filter((finding) => finding.fix !== undefined && !findings.some((f) => f.file === finding.file && f.unparseable)).length;
        if (fixable) log(`  ${fixable} of these can be repaired with: vefkit lint --fix`);
      }
    }
    const { errors, warnings } = totals(report.findings);
    if (format === "text" && errors === 0 && warnings > maxWarnings) {
      log(`✗ ${warnings} warning${warnings === 1 ? "" : "s"}, more than --max-warnings ${maxWarnings}.`);
    }
    return errors > 0 || warnings > maxWarnings ? 1 : 0;
  },
};
