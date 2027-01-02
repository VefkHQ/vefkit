import { redactText } from "../../archive/secrets.js";
import { closest } from "../../closest.js";
import { parseFrontmatter, type Frontmatter, type FrontmatterEntry } from "../frontmatter.js";
import { misspelledTool } from "../tools.js";
import type { LintFile, LintRule, RuleFinding } from "../types.js";
import { PERMISSION_MODES } from "./settings.js";

/**
 * Rules for subagents: Markdown files below `.claude/agents/`.
 *
 * The fields, their types and the reasons why Claude Code skips a file come from
 * https://code.claude.com/docs/en/sub-agents ("Frontmatter reference" and
 * "Subagent files Claude Code skips"), checked on 2027-01-02.
 */
export const AGENT_NAME_MAX = 256;

/** Used only to recognise a misspelling: fields are added often, so a name that is not close to one of these is left alone. */
export const AGENT_FIELDS: readonly string[] = [
  "name",
  "description",
  "tools",
  "disallowedTools",
  "model",
  "permissionMode",
  "maxTurns",
  "autoCompactWindow",
  "skills",
  "mcpServers",
  "hooks",
  "memory",
  "background",
  "omitClaudeMd",
  "effort",
  "isolation",
  "color",
  "initialPrompt",
  "experimental",
];

const REQUIRED = ["name", "description"] as const;
const TOOL_LISTS = ["tools", "disallowedTools"] as const;
/** Fields with a fixed set of values. `model` also takes full model ids, so only a typo of a short name is reported. */
const VALUES: Readonly<Record<string, readonly string[]>> = {
  memory: ["user", "project", "local"],
  effort: ["low", "medium", "high", "xhigh", "max"],
  isolation: ["worktree"],
  color: ["red", "blue", "green", "yellow", "purple", "orange", "pink", "cyan"],
};
const MODELS: readonly string[] = ["sonnet", "opus", "haiku", "fable", "inherit"];

const find = (fm: Frontmatter, key: string) => fm.entries.find((entry) => entry.key === key);

/** The known field that `key` is a typo of, or undefined when that is not clear. */
function meant(key: string, fm: Frontmatter): string | undefined {
  if (AGENT_FIELDS.includes(key)) return undefined;
  // a short name is only taken for a required field that is missing: "mode" may be somebody's own field
  const known = key.length >= 5 ? closest(key, AGENT_FIELDS, 2) : closest(key, REQUIRED, 1);
  return known && !fm.keys.has(known) ? known : undefined;
}

/** What a tool list is when it is neither text nor a list, or null when it is fine. */
function wrongToolsType(file: LintFile, entry: FrontmatterEntry): string | null {
  if (entry.value === null) {
    // a nested value is not read, but its first character tells a list from a map
    const inline = file.lines[entry.line - 1]!.replace(/^[^:]*:\s*/, "").replace(/^#.*$/, "");
    const first = inline || file.lines.slice(entry.line).find((line) => line.trim() !== "" && !/^\s*#/.test(line)) || "";
    return /^\s*(?:\[|-(?:\s|$))/.test(first) ? null : "a map";
  }
  // a quoted value is text, whatever it says
  if (entry.range && /["']/.test(file.text[entry.range.start - 1] ?? "")) return null;
  if (/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(entry.value)) return "a number";
  return /^(?:true|false)$/i.test(entry.value) ? "true or false" : null;
}

/** The names in a tool list with their lines, without what is in parentheses: `Bash(git *)` is `Bash`. */
function toolNames(file: LintFile, entry: FrontmatterEntry, end: number): { name: string; line: number }[] {
  const names: { name: string; line: number }[] = [];
  for (let line = entry.line; line < end; line++) {
    let text = file.lines[line - 1]!;
    if (line === entry.line) text = text.slice(text.indexOf(":") + 1);
    else if (!/^(?:\s|-(?:\s|$)|$)/.test(text)) break;
    for (const part of text.replace(/(?:^|\s)#.*$/, "").replace(/\([^()]*\)/g, "").split(",")) {
      const name = part.replace(/[[\]"']/g, "").trim().replace(/^-\s+/, "");
      if (name.length <= 40 && /^[A-Za-z][\w* -]*$/.test(name)) names.push({ name, line });
    }
  }
  return names;
}

export const agentFrontmatter: LintRule = {
  id: "agent/frontmatter",
  severity: "error",
  description: "The frontmatter of a subagent needs a name and a description, and known fields need a value Claude Code accepts",
  rationale:
    "Claude Code skips a subagent file without a name or a description and ignores a field it does not recognise, in both cases without an error in the session.",
  source: "https://code.claude.com/docs/en/sub-agents#supported-frontmatter-fields",
  checkedAt: "2027-01-02",
  kinds: ["agent"],
  check(file) {
    const fm = parseFrontmatter(file.text);
    if (!fm) {
      // Markdown without frontmatter is documentation kept beside the agents, unless the block only starts too late
      const blank = /^\uFEFF?(?:[ \t]*(?:\r\n|\r|\n))+/.exec(file.text)?.[0];
      const late = blank ? parseFrontmatter(file.text.slice(blank.length)) : null;
      if (!blank || !late || !REQUIRED.some((key) => late.keys.has(key))) return [];
      return [{ line: blank.split(/\r\n|\r|\n/).length, message: "the opening --- must be the first line of the file; Claude Code reads this file as having no frontmatter" }];
    }
    // Only the first problem: one unquoted ": " in a long description turns the lines after it into more of them.
    // The text of the line is left out, because it can be anything.
    const findings: RuleFinding[] = fm.problems.slice(0, 1).map((problem) => ({
      line: problem.line,
      message: redactText(problem.message.replace(/^(not a "key: value" line): [^]*$/, "$1")),
      unparseable: true,
    }));
    if (fm.endLine === 0) return findings;

    const typos = new Map<string, FrontmatterEntry>();
    for (const entry of fm.entries) {
      const known = meant(entry.key, fm);
      if (known && !typos.has(known)) typos.set(known, entry);
    }
    // frontmatter with no field of a subagent, such as a page title, also belongs to documentation
    if (typos.size === 0 && !AGENT_FIELDS.some((key) => fm.keys.has(key))) return [];

    for (const key of REQUIRED) {
      const entry = find(fm, key);
      const typo = typos.get(key);
      if (typo) findings.push({ line: typo.line, message: `frontmatter has no "${key}": "${typo.key}" is not a known field; did you mean "${key}"?` });
      // a key whose value could not be read is already reported above
      else if (!entry) {
        if (!fm.keys.has(key)) findings.push({ line: 1, message: `frontmatter has no "${key}"` });
      } else if (entry.value === null) findings.push({ line: entry.line, message: `"${key}" must be text, not a list or map` });
      else if (/^\s*(?:~|null)?\s*$/.test(entry.value)) findings.push({ line: entry.line, message: `"${key}" is empty` });
    }
    for (const [known, entry] of typos) {
      if ((REQUIRED as readonly string[]).includes(known)) continue;
      findings.push({ line: entry.line, message: `"${entry.key}" is not a known field; did you mean "${known}"?`, atMost: "warning" });
    }

    const name = find(fm, "name");
    if (name?.value) {
      if (name.value.length > AGENT_NAME_MAX) findings.push({ line: name.line, message: `name is ${name.value.length} characters, over the limit of ${AGENT_NAME_MAX}` });
      else if (name.value.startsWith("-")) findings.push({ line: name.line, message: 'name starts with "-"; Claude Code skips the file' });
      else if (name.value.includes(":")) findings.push({ line: name.line, message: 'name contains ":", which is reserved for plugin agents; Claude Code skips the file' });
    }
    for (const key of TOOL_LISTS) {
      const entry = find(fm, key);
      const wrong = entry && wrongToolsType(file, entry);
      if (wrong) findings.push({ line: entry.line, message: `"${key}" must be a comma-separated text or a list, not ${wrong}` });
      if (!entry || wrong) continue;
      const meantTool = new Map<string, string | undefined>();
      for (const { name, line } of toolNames(file, entry, fm.endLine)) {
        if (!meantTool.has(name)) meantTool.set(name, misspelledTool(name));
        const tool = meantTool.get(name);
        if (tool) findings.push({ line, message: `"${key}" names "${redactText(name)}", which is not a tool; did you mean "${tool}"?`, atMost: "warning" });
      }
    }
    for (const [key, values] of Object.entries(VALUES)) {
      const entry = find(fm, key);
      if (!entry?.value || values.includes(entry.value.toLowerCase()) || /^(?:~|null)$/.test(entry.value)) continue;
      findings.push({ line: entry.line, message: `"${key}" is not a documented value (${values.join(", ")})`, atMost: "warning" });
    }
    const model = find(fm, "model");
    if (model?.value && /^[a-z]{4,}$/.test(model.value) && !MODELS.includes(model.value)) {
      const meantModel = closest(model.value, MODELS, 1);
      if (meantModel) findings.push({ line: model.line, message: `"model" is not a known model; did you mean "${meantModel}"?`, atMost: "warning" });
    }
    const mode = find(fm, "permissionMode");
    if (mode && mode.value !== "" && !(PERMISSION_MODES as readonly (string | null)[]).includes(mode.value)) {
      findings.push({ line: mode.line, message: `"permissionMode" is not a documented mode (${PERMISSION_MODES.join(", ")})` });
    }
    return findings.sort((a, b) => a.line - b.line);
  },
};

export const AGENT_RULES: readonly LintRule[] = [agentFrontmatter];
