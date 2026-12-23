import { existsSync, readFileSync } from "node:fs";
import { LINT_RULES } from "./rules/index.js";
import { defaultSeverity, type LintConfig, type LintFile, type LintFinding, type LintRule, type RuleContext } from "./types.js";

export interface LintEnvironment {
  exists?: (abs: string) => boolean;
  read?: (abs: string) => string | null;
  env?: Record<string, string | undefined>;
  platform?: string;
}

function readSmall(abs: string): string | null {
  try {
    return readFileSync(abs, "utf8");
  } catch {
    return null;
  }
}

/** Runs every enabled rule on the files of its kinds. Findings are sorted by file, line, column and rule. */
export function runRules(
  files: readonly LintFile[],
  config: LintConfig = { rules: {} },
  rules: readonly LintRule[] = LINT_RULES,
  environment: LintEnvironment = {},
): LintFinding[] {
  const findings: LintFinding[] = [];
  for (const rule of rules) {
    const setting = config.rules[rule.id];
    const severity = setting?.severity ?? defaultSeverity(rule);
    if (severity === "off") continue;
    const ctx: RuleContext = {
      options: setting?.options ?? {},
      exists: environment.exists ?? existsSync,
      read: environment.read ?? readSmall,
      env: environment.env ?? process.env,
      platform: environment.platform ?? process.platform,
    };
    for (const file of files) {
      if (!rule.kinds.includes(file.kind)) continue;
      for (const found of rule.check(file, ctx)) {
        findings.push({
          rule: rule.id,
          severity,
          file: file.rel,
          line: found.line,
          column: found.column ?? 1,
          message: found.message,
          ...(found.fix ? { fix: found.fix } : {}),
          ...(found.unparseable ? { unparseable: true } : {}),
        });
      }
    }
  }
  const order = new Map(files.map((file, i) => [file.rel, i]));
  return findings.sort(
    (a, b) =>
      order.get(a.file)! - order.get(b.file)! ||
      a.line - b.line ||
      a.column - b.column ||
      (a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0),
  );
}
