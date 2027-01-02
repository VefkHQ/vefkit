import path from "node:path";
import { closest } from "../../closest.js";
import { parseFrontmatter, type Frontmatter } from "../frontmatter.js";
import { codeSpans, markdownLines, relativeLinks, resolveFrom, SKILL_DIR } from "../markdown.js";
import type { LintFile, LintRule, RuleFinding } from "../types.js";
import { limit } from "./memory.js";

/**
 * Rules for skills (SKILL.md).
 *
 * Limits come from the published skill format:
 * - Agent Skills specification: https://agentskills.io/specification
 *   (`name` and `description` required; name 1-64 characters, lowercase
 *   letters, digits and hyphens, no leading, trailing or double hyphen, equal
 *   to the folder name; description 1-1024 characters)
 * - Skill authoring best practices:
 *   https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices
 *   (keep the SKILL.md body under 500 lines)
 * Checked against both pages on 2026-12-22. Claude Code itself treats both
 * fields as optional (https://code.claude.com/docs/en/skills); a skill that
 * leaves them out works there and fails to upload elsewhere.
 */
export const SKILL_NAME_MAX = 64;
export const SKILL_DESCRIPTION_MAX = 1024;
export const SKILL_COMPATIBILITY_MAX = 500;
export const SKILL_LISTING_MAX = 1536;

/**
 * Frontmatter fields of the Agent Skills specification and of Claude Code
 * (https://code.claude.com/docs/en/skills, frontmatter reference), checked on
 * 2026-12-26. Used only to recognise a misspelling of one of them: other tools
 * add fields of their own, so a name that is not close to any of these is left alone.
 */
export const SKILL_FIELDS: readonly string[] = [
  "name",
  "description",
  "license",
  "compatibility",
  "metadata",
  "allowed-tools",
  "when_to_use",
  "argument-hint",
  "arguments",
  "disable-model-invocation",
  "user-invocable",
  "disallowed-tools",
  "model",
  "effort",
  "context",
  "agent",
  "background",
  "hooks",
  "paths",
  "shell",
];
export const SKILL_BODY_LINES = 500;
export const SKILL_DESCRIPTION_MIN = 40;

const SKILL = ["skill"] as const;
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const RESERVED_NAME_WORDS = ["anthropic", "claude"] as const;
const XML_TAG = /<\/?[A-Za-z][A-Za-z0-9_.:-]*(?:\s+[^<>]*)?\/?>/;

const fieldColumn = (text: string, range?: { start: number; end: number }): number =>
  range ? range.start - text.lastIndexOf("\n", range.start - 1) : 1;

const value = (fm: Frontmatter, key: string) => fm.entries.find((entry) => entry.key === key);

export const skillFrontmatter: LintRule = {
  id: "skill/frontmatter",
  severity: "error",
  description: "SKILL.md needs frontmatter that can be read, with a name and a description",
  rationale:
    "The Agent Skills specification requires YAML frontmatter with a name and a description; without them a skill cannot be listed or chosen.",
  source: "https://platform.claude.com/docs/en/agents-and-tools/agent-skills/overview",
  checkedAt: "2026-12-26",
  kinds: SKILL,
  check(file) {
    const fm = parseFrontmatter(file.text);
    if (!fm) return [{ line: 1, message: "no frontmatter: start the file with ---, name: and description:, then ---" }];
    const findings: RuleFinding[] = fm.problems.map((problem) => ({ line: problem.line, message: problem.message, unparseable: true }));
    if (fm.endLine === 0) return findings;
    for (const key of ["name", "description"]) {
      const entry = value(fm, key);
      if (!entry) {
        // a key whose value could not be read is already reported above
        if (!fm.keys.has(key)) findings.push({ line: 1, message: `frontmatter has no "${key}"` });
      }
      else if (entry.value === null) findings.push({ line: entry.line, message: `"${key}" must be text, not a list or map` });
      else if (entry.value.trim() === "") findings.push({ line: entry.line, message: `"${key}" is empty` });
    }
    const description = value(fm, "description");
    if (description?.value && description.value.length > SKILL_DESCRIPTION_MAX) {
      findings.push({
        line: description.line,
        message: `description is ${description.value.length} characters, over the limit of ${SKILL_DESCRIPTION_MAX}`,
      });
    }
    const nameEntry = value(fm, "name");
    if (nameEntry?.value && nameEntry.value.trim() !== "") {
      const col = fieldColumn(file.text, nameEntry.range);
      if (XML_TAG.test(nameEntry.value)) {
        findings.push({
          line: nameEntry.line,
          column: col,
          message: "name must not contain XML tags",
        });
      } else {
        const lower = nameEntry.value.toLowerCase();
        const reserved = RESERVED_NAME_WORDS.find((word) => lower.includes(word));
        if (reserved) {
          findings.push({
            line: nameEntry.line,
            column: col,
            message: `name "${nameEntry.value}" contains reserved word "${reserved}"`,
          });
        }
      }
    }
    if (description?.value && XML_TAG.test(description.value.replace(/`[^`]*`/g, ""))) {
      findings.push({
        line: description.line,
        column: fieldColumn(file.text, description.range),
        message: "description must not contain XML tags",
      });
    }
        const compatibility = value(fm, "compatibility");
    if (compatibility?.value && compatibility.value.length > SKILL_COMPATIBILITY_MAX) {
      findings.push({
        line: compatibility.line,
        message: `compatibility is ${compatibility.value.length} characters, over the limit of ${SKILL_COMPATIBILITY_MAX}`,
      });
    }
    return findings.sort((a, b) => a.line - b.line);
  },
};

export const listingTruncated: LintRule = {
  id: "skill/listing-truncated",
  severity: "warning",
  description: "The combined description and when_to_use text exceeds 1,536 characters and is truncated in the skill listing",
  rationale:
    "Claude Code truncates the combined description and when_to_use text at 1,536 characters in the skill listing; the end of that text is usually what says when to use the skill.",
  source: "https://code.claude.com/docs/en/skills",
  checkedAt: "2026-12-26",
  kinds: SKILL,
  check(file) {
    const fm = parseFrontmatter(file.text);
    if (!fm || fm.endLine === 0) return [];
    const whenToUse = value(fm, "when_to_use");
    // A skill without when_to_use is already capped by skill/frontmatter.
    if (!whenToUse?.value) return [];
    const description = value(fm, "description");
    // Docs do not specify a separator, so count the sum of both values directly.
    const combined = (description?.value?.length ?? 0) + whenToUse.value.length;
    if (combined <= SKILL_LISTING_MAX) return [];
    return [
      {
        line: whenToUse.line,
        message: `combined description and when_to_use is ${combined} characters, over the skill listing limit of ${SKILL_LISTING_MAX}`,
      },
    ];
  },
};

export const misspelledField: LintRule = {
  id: "skill/misspelled-field",
  severity: "warning",
  description: "A frontmatter field is one or two characters away from a known one, such as allowed_tools for allowed-tools",
  rationale:
    "Claude Code ignores a frontmatter field it does not recognise without reporting an error, so a misspelled field silently does nothing.",
  source: "https://code.claude.com/docs/en/skills",
  checkedAt: "2026-12-26",
  kinds: SKILL,
  check(file) {
    const fm = parseFrontmatter(file.text);
    if (!fm) return [];
    const findings: RuleFinding[] = [];
    for (const entry of fm.entries) {
      if (SKILL_FIELDS.includes(entry.key)) continue;
      // two edits at most, and never for a short name: "mode" is not a typo of "model" we can be sure of
      const known = entry.key.length >= 5 ? closest(entry.key, SKILL_FIELDS, 2) : undefined;
      // a field that is set correctly as well is somebody's own field, not a typo
      if (!known || fm.keys.has(known)) continue;
      findings.push({ line: entry.line, message: `"${entry.key}" is not a known field; did you mean "${known}"?` });
    }
    return findings;
  },
};

export const nameMismatch: LintRule = {
  id: "skill/name-mismatch",
  severity: "error",
  description: "The skill name must be kebab-case and equal to its folder name",
  rationale:
    "The specification limits a name to lowercase letters, digits and single hyphens, at most 64 characters, and requires it to equal the folder name.",
  source: "https://agentskills.io/specification",
  checkedAt: "2026-12-22",
  kinds: SKILL,
  check(file) {
    const entry = (parseFrontmatter(file.text)?.entries ?? []).find((e) => e.key === "name");
    if (!entry?.value) return [];
    const name = entry.value;
    const column = entry.range ? entry.range.start - file.text.lastIndexOf("\n", entry.range.start - 1) : 1;
    const findings: RuleFinding[] = [];
    if (name.length > SKILL_NAME_MAX) {
      findings.push({ line: entry.line, column, message: `name is ${name.length} characters, over the limit of ${SKILL_NAME_MAX}` });
    } else if (!NAME.test(name)) {
      findings.push({
        line: entry.line,
        column,
        message: `name "${name}" is not kebab-case: use lowercase letters, digits and single hyphens`,
      });
    }
    const folder = path.basename(path.dirname(file.abs));
    if (folder === "skills" && name !== folder) {
      findings.push({
        line: entry.line,
        column,
        message: `this SKILL.md is directly in "skills"; a skill needs a folder of its own: skills/${NAME.test(name) ? name : "<name>"}/SKILL.md`,
      });
    } else if (name !== folder) {
      // only case, or _ against -: the folder name is what was meant, and it is the valid spelling
      const sameWord = NAME.test(folder) && name.toLowerCase().replace(/_/g, "-") === folder;
      if (sameWord && entry.range) {
        return [
          {
            line: entry.line,
            column,
            message: `name "${name}" differs from its folder "${folder}" only in case or "_"; write "${folder}"`,
            fix: { start: entry.range.start, end: entry.range.end, text: folder },
          },
        ];
      }
      // one finding for one name: "team:review" in the folder "review" is already reported as not kebab-case,
      // and the valid name to write is the folder's
      const last = findings.at(-1);
      if (last && name.length <= SKILL_NAME_MAX && !NAME.test(name) && NAME.test(folder)) {
        last.message = `name "${name}" is not kebab-case and differs from its folder: write "${folder}"`;
      } else {
        findings.push({ line: entry.line, column, message: `name "${name}" differs from its folder "${folder}"` });
      }
    }
    return findings;
  },
};

// Words that tell the model when to reach for the skill.
const WHEN = /\b(?:when(?:ever)?|use (?:this|it|for|to|if|on|with|before|after)|used (?:for|to|when)|trigger(?:s|ed)?|invoke|before|after|if the|for (?:any|all|every)|asks?)\b/i;

/** Letters of scripts other than Latin; the trigger words above are English and say nothing about such a text. */
const OTHER_SCRIPT = /(?!\p{Script=Latin})\p{L}/gu;
/** Chinese, Japanese and Korean say in one character what takes about two in Latin letters. */
const WIDE_LETTER = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;

export const vagueDescription: LintRule = {
  id: "skill/vague-description",
  severity: "warning",
  description: "The description is short or never says when to use the skill, so the model cannot pick it",
  rationale:
    "The description is all the model sees when it decides whether to load a skill, so it has to say what the skill does and when to use it.",
  source: "https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices",
  checkedAt: "2026-12-22",
  kinds: SKILL,
  check(file, ctx) {
    const fm = parseFrontmatter(file.text);
    const entry = fm?.entries.find((e) => e.key === "description");
    if (!fm || !entry?.value) return [];
    const min = limit(ctx.options, "minLength", SKILL_DESCRIPTION_MIN);
    const text = entry.value.trim();
    if (text.length + (text.match(WIDE_LETTER)?.length ?? 0) < min) {
      return [{ line: entry.line, message: `description is ${text.length} characters; say what the skill does and when to use it (at least ${min})` }];
    }
    const other = text.match(OTHER_SCRIPT)?.length ?? 0;
    if (other * 2 > (text.match(/\p{L}/gu)?.length ?? 0)) return [];
    // Claude Code has a separate field for the trigger
    const whenToUse = fm.entries.find((e) => e.key === "when_to_use")?.value;
    if (!WHEN.test(text) && !whenToUse) {
      return [{ line: entry.line, message: `description never says when to use the skill; add a "Use when …" sentence` }];
    }
    return [];
  },
};

const BUNDLED = /^(?:\.\/)?(?:scripts|references|reference|assets|templates|examples)\/[^\s*?<>|"'`$]+\.[A-Za-z0-9]+$/;

/** `[Title](URL)`: the word that stands for a link in a template of an answer, not a file of the skill. */
const PLACEHOLDER_TARGET = /^(?:url|uri|link|href)$/i;

/** "Example: `scripts/rotate_pdf.py`" names a file to show the idea, as a skill about writing skills does. */
const EXAMPLE_LABEL = /\bexamples?:|\be\.g\./i;

/** `scripts/foo.py`: a name that programmers use for "any file". */
const ANY_FILE = /(?:^|\/)(?:foo|bar|baz|qux)\.[A-Za-z0-9]+$/;

/** A build step writes `references/x.md` from `references/x.md.j2`; the file is there once the skill is built. */
const TEMPLATE_SUFFIXES = [".j2", ".jinja", ".jinja2", ".tmpl"] as const;
const withTemplates = (exists: (abs: string) => boolean) => (abs: string) => exists(abs) || TEMPLATE_SUFFIXES.some((s) => exists(abs + s));

/** `results/thread-N.md`: N stands for a number, so the name is one of several files that a run writes. */
const NUMBERED = /[-_.]N\.[A-Za-z0-9]+$/;

/** One path with an extension and nothing else, as opposed to a command line or a pattern. */
const NAMED_FILE = /^[^\s*?<>|"'`$]+\.[A-Za-z0-9]+$/;
const inSkill = (target: string) => (target.startsWith(SKILL_DIR) ? target.slice(SKILL_DIR.length) : target);

/**
 * True when `target` exists in the skill folder or in a folder above it, up to
 * the folder that is linted. A skill of a project often names the scripts of
 * that project (`scripts/release.mjs` at the root), not files of its own.
 */
function existsAtOrAbove(file: LintFile, target: string, exists: (abs: string) => boolean): boolean {
  let dir = path.dirname(file.abs);
  const levels = file.rel.split(/[\\/]/).length;
  for (let i = 0; i < levels; i++) {
    if (exists(path.join(dir, target))) return true;
    dir = path.dirname(dir);
  }
  return false;
}

export const brokenLink: LintRule = {
  id: "skill/broken-link",
  severity: "error",
  description: "A relative link or a bundled file named in the skill does not exist",
  rationale:
    "A skill refers to its bundled files by relative path; a path that does not exist leaves the agent without the detail the skill promised.",
  source: "https://agentskills.io/specification",
  checkedAt: "2026-12-22",
  kinds: SKILL,
  check(file, ctx) {
    const lines = markdownLines(file.lines);
    const findings: RuleFinding[] = [];
    const exists = withTemplates((abs) => ctx.exists(abs));
    for (const link of relativeLinks(lines)) {
      if (PLACEHOLDER_TARGET.test(link.target)) continue;
      if (!exists(resolveFrom(file, inSkill(link.path)))) {
        findings.push({ line: link.line, column: link.column, message: `link target ${link.target} does not exist` });
      }
    }
    for (const entry of lines) {
      if (entry.fenced) continue;
      for (const span of codeSpans(entry.text)) {
        if (span.text.startsWith(SKILL_DIR)) {
          const named = inSkill(span.text);
          if (NAMED_FILE.test(named) && !exists(resolveFrom(file, named))) {
            findings.push({ line: entry.line, column: span.column, message: `bundled file ${span.text} does not exist in the skill folder` });
          }
          continue;
        }
        if (EXAMPLE_LABEL.test(entry.text.slice(0, span.column - 1))) continue;
        if (NUMBERED.test(span.text) || ANY_FILE.test(span.text)) continue;
        if (BUNDLED.test(span.text) && !existsAtOrAbove(file, span.text, exists)) {
          findings.push({ line: entry.line, column: span.column, message: `bundled file ${span.text} does not exist in the skill folder or the project` });
        }
      }
    }
    return findings.sort((a, b) => a.line - b.line || (a.column ?? 1) - (b.column ?? 1));
  },
};

export const skillTooLong: LintRule = {
  id: "skill/too-long",
  severity: "warning",
  description: "The SKILL.md body is longer than maxLines (default 500): move detail into bundled files",
  rationale:
    "The specification advises keeping SKILL.md under 500 lines and moving detail into files that are loaded only when needed.",
  source: "https://agentskills.io/specification",
  checkedAt: "2026-12-22",
  kinds: SKILL,
  check(file: LintFile, ctx) {
    const max = limit(ctx.options, "maxLines", SKILL_BODY_LINES);
    const fm = parseFrontmatter(file.text);
    const first = fm && fm.endLine ? fm.bodyLine : 1;
    const total = file.lines.length - (file.lines.at(-1) === "" ? 1 : 0);
    const count = Math.max(0, total - first + 1);
    if (count <= max) return [];
    return [{ line: first + max, message: `body is ${count} lines, over the limit of ${max}; move detail into files the skill links to` }];
  },
};

export const frontmatterWhitespace: LintRule = {
  id: "skill/frontmatter-whitespace",
  severity: "warning",
  description: "Trailing whitespace in the SKILL.md frontmatter, or no newline at the end of the file",
  rationale:
    "Trailing whitespace and a missing final newline change nothing for the agent; they only make diffs noisier.",
  advisory: true,
  kinds: SKILL,
  check(file) {
    const fm = parseFrontmatter(file.text);
    if (!fm || fm.endLine === 0) return [];
    const findings: RuleFinding[] = [];
    let offset = 0;
    const breaks = file.text.match(/\r\n|\r|\n/g) ?? [];
    for (let i = 0; i < fm.endLine; i++) {
      const line = file.lines[i]!;
      const trimmed = line.replace(/[ \t]+$/, "");
      if (trimmed.length !== line.length) {
        findings.push({
          line: i + 1,
          column: trimmed.length + 1,
          message: "trailing whitespace in the frontmatter",
          fix: { start: offset + trimmed.length, end: offset + line.length, text: "" },
        });
      }
      offset += line.length + (breaks[i]?.length ?? 0);
    }
    if (file.text.length > 0 && !/[\r\n]$/.test(file.text)) {
      findings.push({
        line: file.lines.length,
        column: file.lines.at(-1)!.length + 1,
        message: "no newline at the end of the file",
        fix: { start: file.text.length, end: file.text.length, text: breaks[0] ?? "\n" },
      });
    }
    return findings;
  },
};

export const SKILL_RULES: readonly LintRule[] = [skillFrontmatter, listingTruncated, misspelledField, nameMismatch, vagueDescription, brokenLink, skillTooLong, frontmatterWhitespace];
