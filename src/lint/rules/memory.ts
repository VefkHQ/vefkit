import path from "node:path";
import { scanText } from "../../archive/secrets.js";
import { codeSpans, headings, markdownLines, relativeLinks, resolveFrom, withoutCodeSpans } from "../markdown.js";
import type { LintFile, LintRule, RuleContext, RuleFinding } from "../types.js";

/**
 * Rules for memory files: CLAUDE.md, CLAUDE.local.md and AGENTS.md.
 *
 * Import syntax and the places an import is not evaluated follow the Claude
 * Code memory docs: https://code.claude.com/docs/en/memory
 */

const MEMORY = ["memory"] as const;

/** A whole number option, or the default when it is missing or not a positive integer. */
export function limit(options: Record<string, unknown>, key: string, fallback: number): number {
  const value = options[key];
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : fallback;
}

/**
 * `@path` imports outside code. Only text that reads as a file path counts:
 * it starts with `./` or `../`, or its last segment has an extension. That
 * keeps `@someone`, `@scope/package` and email addresses out.
 */
const IMPORT = /(^|[\s(])@((?:\.{1,2}\/)?[A-Za-z0-9_.\-/]+)/g;

function imports(file: LintFile): { line: number; column: number; target: string }[] {
  const out: { line: number; column: number; target: string }[] = [];
  for (const entry of markdownLines(file.lines)) {
    if (entry.fenced) continue;
    for (const match of withoutCodeSpans(entry.text).matchAll(IMPORT)) {
      const target = match[2]!.replace(/[.,;:!?]+$/, "");
      const after = entry.text[match.index + match[0].length];
      if (after === "@") continue; // name@version
      const last = target.split("/").pop()!;
      const looksLikeFile = target.startsWith("./") || target.startsWith("../") || /[^.]\.[A-Za-z0-9]+$/.test(last);
      if (!looksLikeFile) continue;
      out.push({ line: entry.line, column: match.index + match[1]!.length + 1, target });
    }
  }
  return out;
}

export const brokenReference: LintRule = {
  id: "memory/broken-reference",
  severity: "error",
  description: "An @import or a relative link points to a file that does not exist",
  rationale:
    "Claude Code imports @path files relative to the importing file; an import that points nowhere silently drops the instructions it was meant to add.",
  source: "https://code.claude.com/docs/en/memory",
  checkedAt: "2026-12-22",
  kinds: MEMORY,
  check(file, ctx) {
    const findings: RuleFinding[] = [];
    for (const found of imports(file)) {
      if (!ctx.exists(resolveFrom(file, found.target))) {
        findings.push({
          line: found.line,
          column: found.column,
          message: `@${found.target} does not exist (imports resolve from this file's folder)`,
        });
      }
    }
    for (const link of relativeLinks(markdownLines(file.lines))) {
      if (!ctx.exists(resolveFrom(file, link.path))) {
        findings.push({ line: link.line, column: link.column, message: `link target ${link.target} does not exist` });
      }
    }
    return findings;
  },
};

export const DEFAULT_MEMORY_LINES = 400;

export const tooLong: LintRule = {
  id: "memory/too-long",
  severity: "warning",
  description: "The file is longer than maxLines (default 400): long memory files are followed less reliably",
  rationale:
    "The memory documentation recommends short files (it targets under 200 lines) because long ones are followed less reliably; the default limit here is a looser 400.",
  source: "https://code.claude.com/docs/en/memory",
  checkedAt: "2026-12-22",
  kinds: MEMORY,
  check(file, ctx) {
    const max = limit(ctx.options, "maxLines", DEFAULT_MEMORY_LINES);
    // a final newline does not start a line
    const count = file.lines.length - (file.lines.at(-1) === "" ? 1 : 0);
    if (count <= max) return [];
    return [{ line: max + 1, message: `${count} lines, over the limit of ${max}; move detail into files it imports or links` }];
  },
};

export const memoryNoSecrets: LintRule = {
  id: "memory/no-secrets",
  severity: "error",
  description: "A credential is written in a memory file, which every session loads",
  rationale:
    "A memory file is loaded at the start of every session and committed with the project, so a credential in it reaches every reader of both.",
  source: "https://cwe.mitre.org/data/definitions/798.html",
  checkedAt: "2026-12-22",
  kinds: MEMORY,
  check(file) {
    return scanText(file.text).map((finding) => ({
      line: finding.line,
      message: `${finding.description} [${finding.rule}] ${finding.preview}; remove it from the file and rotate it`,
    }));
  },
};

export const duplicateHeading: LintRule = {
  id: "memory/duplicate-heading",
  severity: "warning",
  description: "The same heading appears twice at one level of the same section",
  rationale:
    "Two sections with the same heading usually mean an instruction was pasted twice and the copies have started to differ.",
  advisory: true,
  kinds: MEMORY,
  check(file) {
    const findings: RuleFinding[] = [];
    // the open heading at each level above; a heading is compared with its siblings only
    const parents: number[] = [];
    const seen = new Map<string, number>();
    for (const heading of headings(markdownLines(file.lines))) {
      parents.length = heading.level - 1;
      const key = `${Array.from(parents, (line) => line ?? 0).join(".")}|${heading.level}|${heading.text.toLowerCase()}`;
      const first = seen.get(key);
      if (first !== undefined) {
        findings.push({
          line: heading.line,
          message: `heading "${heading.text}" repeats line ${first}; merge the two sections or rename one`,
        });
      } else {
        seen.set(key, heading.line);
      }
      parents[heading.level - 1] = heading.line;
    }
    return findings;
  },
};

const SHELL_LANGUAGES = new Set(["", "sh", "bash", "zsh", "shell", "console", "shellscript", "fish", "powershell", "pwsh", "cmd", "bat"]);
const RUN = /(?:^|[\s;&|(])(npm|pnpm|yarn|bun)\s+(?:(run|run-script)\s+([A-Za-z0-9:_.\-/]+)|(test)\b)/g;
// The script is looked up in another package, or somewhere this rule cannot follow.
const ELSEWHERE = /(?:^|\s)(?:cd|pushd)\s|\s(?:-w|--workspace|--workspaces|--prefix|-C|--cwd|--filter|-F|-r|--recursive|--if-present)(?:[\s=]|$)/;

/** The scripts of the nearest package.json at or above the file, or null when there is none to read. */
function nearestScripts(file: LintFile, ctx: RuleContext): { scripts: Set<string>; where: string } | null {
  let dir = path.dirname(file.abs);
  for (let depth = 0; depth < 32; depth++) {
    const candidate = path.join(dir, "package.json");
    const text = ctx.read(candidate);
    if (text !== null) {
      try {
        const parsed = JSON.parse(text.replace(/^\uFEFF/, "")) as { scripts?: unknown };
        const scripts = parsed.scripts && typeof parsed.scripts === "object" ? Object.keys(parsed.scripts) : [];
        return { scripts: new Set(scripts), where: candidate };
      } catch {
        return null;
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

export const deadCommand: LintRule = {
  id: "memory/dead-command",
  severity: "warning",
  description: "A command names an npm script that the nearest package.json does not have",
  rationale:
    "An instruction that names a script package.json does not have sends the agent to a command that fails, because npm run only runs names from the scripts object.",
  source: "https://docs.npmjs.com/cli/commands/npm-run",
  checkedAt: "2026-12-22",
  kinds: MEMORY,
  check(file, ctx) {
    const commands: { line: number; column: number; text: string }[] = [];
    for (const entry of markdownLines(file.lines)) {
      if (entry.fenced) {
        if (SHELL_LANGUAGES.has(entry.language)) commands.push({ line: entry.line, column: 1, text: entry.text });
      } else {
        for (const span of codeSpans(entry.text)) commands.push({ line: entry.line, column: span.column, text: span.text });
      }
    }
    const findings: RuleFinding[] = [];
    let known: ReturnType<typeof nearestScripts> | undefined;
    for (const command of commands) {
      if (ELSEWHERE.test(command.text)) continue;
      for (const match of command.text.matchAll(RUN)) {
        const script = match[3] ?? match[4]!;
        known ??= nearestScripts(file, ctx);
        if (!known) return [];
        if (known.scripts.has(script)) continue;
        const start = match.index + match[0].indexOf(match[1]!);
        findings.push({
          line: command.line,
          column: command.column + start,
          message: `"${match[1]} ${match[2] ? `${match[2]} ` : ""}${script}": package.json has no "${script}" script`,
        });
      }
    }
    return findings;
  },
};

export const MEMORY_RULES: readonly LintRule[] = [brokenReference, tooLong, memoryNoSecrets, duplicateHeading, deadCommand];
