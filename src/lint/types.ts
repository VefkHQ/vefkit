/**
 * `vefkit lint` checks the files that steer coding agents. A rule is a small
 * object; the engine decides which files it sees, applies the configured
 * severity and turns its findings into a report.
 */

export type Severity = "error" | "warning";

/**
 * What a linted file is, which decides the rules that run on it:
 * - `memory`: CLAUDE.md, CLAUDE.local.md, AGENTS.md
 * - `gemini`: GEMINI.md
 * - `copilot`: .github/copilot-instructions.md and NAME.instructions.md within or below .github/instructions
 * - `skill`: SKILL.md
 * - `mcp`: .mcp.json
 * - `cursor-mcp`: .cursor/mcp.json
 * - `settings`: .claude/settings.json and .claude/settings.local.json
 * - `plugin-hooks`: hooks/hooks.json of a Claude Code plugin (a folder with .claude-plugin/plugin.json)
 * - `agent`: Markdown files below .claude/agents/ (subagents)
 * - `doc`: any other Markdown file below a .claude folder (commands, rules)
 */
export type FileKind = "memory" | "gemini" | "copilot" | "skill" | "mcp" | "cursor-mcp" | "settings" | "plugin-hooks" | "agent" | "doc";

export const FILE_KINDS: readonly FileKind[] = ["memory", "gemini", "copilot", "skill", "mcp", "cursor-mcp", "settings", "plugin-hooks", "agent", "doc"];

/** Replace the characters from `start` up to `end` (offsets into the file text) with `text`. */
export interface TextEdit {
  start: number;
  end: number;
  text: string;
}

export interface LintFile {
  /** absolute path */
  abs: string;
  /** path as printed: relative to the folder lint runs in, `/`-separated */
  rel: string;
  kind: FileKind;
  /** size of the file on disk, before decoding */
  bytes?: number;
  text: string;
  /** `text` split on \n, \r\n or \r */
  lines: string[];
}

/** What a rule returns. The engine adds the rule id, the severity and the file. */
export interface RuleFinding {
  /** 1-based */
  line: number;
  /** 1-based, defaults to 1 */
  column?: number;
  message: string;
  /** the one correct repair, when there is exactly one */
  fix?: TextEdit;
  /** never report this one above a warning: the rule can not be sure of it */
  atMost?: "warning";
  /** the file could not be read as what it is (broken JSON, broken frontmatter): --fix leaves it alone */
  unparseable?: boolean;
}

export interface RuleContext {
  /** the rule's options from the `lint.rules` config, `{}` when none are set */
  options: Record<string, unknown>;
  /** true when the path exists on disk (injected, so rules stay pure in tests) */
  exists(abs: string): boolean;
  /** reads a small text file, or null when it is missing or unreadable */
  read(abs: string): string | null;
  /** environment for rules that look at PATH (injected in tests) */
  env: Record<string, string | undefined>;
  platform: string;
}

/**
 * Where a rule comes from. A rule enforces something a vendor document or a
 * specification says, and names it; or it is advice with no such document
 * behind it, says so, and is off unless the config switches it on. There is
 * no third kind: a rule with neither does not compile.
 */
export type RuleProvenance =
  | {
      /** URL of the vendor document or specification the rule enforces */
      source: string;
      /** the day the rule was last compared with `source`, as YYYY-MM-DD */
      checkedAt: string;
      advisory?: false;
    }
  | {
      /** style advice without a vendor source: off by default */
      advisory: true;
      source?: undefined;
      checkedAt?: undefined;
    };

export type LintRule = RuleProvenance & {
  /** kebab-case, optionally with a group prefix: `memory/too-long` */
  id: string;
  /** default severity; the config can change it or switch the rule off. an advisory rule runs only when the config gives it a severity */
  severity: Severity;
  description: string;
  /** one sentence: why the rule exists */
  rationale: string;
  /** the file kinds this rule runs on */
  kinds: readonly FileKind[];
  check(file: LintFile, ctx: RuleContext): RuleFinding[];
};

/** What a rule does when the config does not mention it. */
export function defaultSeverity(rule: LintRule): Severity | "off" {
  return rule.advisory ? "off" : rule.severity;
}

export interface LintFinding {
  rule: string;
  severity: Severity;
  /** same as LintFile.rel */
  file: string;
  line: number;
  column: number;
  message: string;
  fix?: TextEdit;
  unparseable?: boolean;
}

export type RuleSetting = { severity: Severity | "off"; options: Record<string, unknown> };

/** The `lint` section of vefkit.config.json, after validation. */
export interface LintConfig {
  rules: Record<string, RuleSetting>;
}

/** 1-based line and column of an offset into `text`. */
export function positionAt(text: string, offset: number): { line: number; column: number } {
  let line = 1;
  let lineStart = 0;
  for (let i = 0; i < offset && i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 10 || (c === 13 && text.charCodeAt(i + 1) !== 10)) {
      line++;
      lineStart = i + 1;
    }
  }
  return { line, column: offset - lineStart + 1 };
}
