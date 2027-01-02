import path from "node:path";
import { withoutClosingHashes } from "../archive/markdown.js";
import type { LintFile } from "./types.js";

/** Markdown helpers shared by the rules. They cover what agent files use, not all of CommonMark. */

export interface MarkdownLine {
  /** 1-based */
  line: number;
  text: string;
  /** inside a fenced code block, or one of its fence lines */
  fenced: boolean;
  /** the info string of the fence this line belongs to, lower case (`bash`), or "" */
  language: string;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

/** Splits a file into lines and marks the ones inside fenced code blocks. */
export function markdownLines(lines: readonly string[], firstLine = 1): MarkdownLine[] {
  const out: MarkdownLine[] = [];
  let open: { char: string; length: number; language: string } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i]!;
    const fence = FENCE.exec(text);
    if (open) {
      out.push({ line: i + firstLine, text, fenced: true, language: open.language });
      if (fence && fence[1]![0] === open.char && fence[1]!.length >= open.length && fence[2]!.trim() === "") open = null;
      continue;
    }
    if (fence && !(fence[1]![0] === "`" && fence[2]!.includes("`"))) {
      open = { char: fence[1]![0]!, length: fence[1]!.length, language: fence[2]!.trim().split(/\s+/)[0]!.toLowerCase() };
      out.push({ line: i + firstLine, text, fenced: true, language: open.language });
      continue;
    }
    out.push({ line: i + firstLine, text, fenced: false, language: "" });
  }
  return out;
}

/** Inline code spans on a line: offsets of the whole span and the length of its backtick fence. */
function spanRanges(text: string): { start: number; end: number; ticks: number }[] {
  const out: { start: number; end: number; ticks: number }[] = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] !== "`") {
      i++;
      continue;
    }
    let run = 1;
    while (text[i + run] === "`") run++;
    // the closer is the next run of exactly the same length
    let close = -1;
    for (let j = i + run; j < text.length; j++) {
      if (text[j] !== "`") continue;
      let length = 1;
      while (text[j + length] === "`") length++;
      if (length === run) {
        close = j;
        break;
      }
      j += length - 1;
    }
    if (close < 0) {
      i += run;
      continue;
    }
    out.push({ start: i, end: close + run, ticks: run });
    i = close + run;
  }
  return out;
}

/** Replaces inline code spans with spaces of the same length, so columns stay valid. */
export function withoutCodeSpans(text: string): string {
  const parts: string[] = [];
  let at = 0;
  for (const span of spanRanges(text)) {
    parts.push(text.slice(at, span.start), " ".repeat(span.end - span.start));
    at = span.end;
  }
  return parts.join("") + text.slice(at);
}

/** The text of every inline code span on a line, with the 1-based column of its first character. */
export function codeSpans(text: string): { text: string; column: number }[] {
  return spanRanges(text).map((span) => {
    const inner = text.slice(span.start + span.ticks, span.end - span.ticks);
    const lead = inner.length - inner.trimStart().length;
    return { text: inner.trim(), column: span.start + span.ticks + lead + 1 };
  });
}

export interface Heading {
  line: number;
  level: number;
  text: string;
}

/** ATX headings (`## Title`) outside code blocks. */
export function headings(lines: readonly MarkdownLine[]): Heading[] {
  const out: Heading[] = [];
  for (const entry of lines) {
    if (entry.fenced) continue;
    const match = /^ {0,3}(#{1,6})[ \t]+(.*)$/.exec(entry.text);
    const text = match && withoutClosingHashes(match[2]!.trim());
    if (text) out.push({ line: entry.line, level: match[1]!.length, text });
  }
  return out;
}

export interface LinkTarget {
  line: number;
  column: number;
  /** the target as written */
  target: string;
  /** the file it points to: the target without title, fragment and query, percent-decoded */
  path: string;
}

/**
 * What follows the `]` of an inline link. The lengths are limited, because a
 * line can hold thousands of these that are never closed.
 */
const DESTINATION = /\(\s{0,99}(<[^>\n]{0,999}>|[^\s)]{1,999})(?:\s{1,99}(?:"[^"]{0,999}"|'[^']{0,999}'))?\s{0,99}\)/y;

/** Every `[text](target` on a line, with the offset of the target. One pass: a text that is never closed is read once. */
function inlineLinks(text: string): { target: string; index: number }[] {
  const out: { target: string; index: number }[] = [];
  let open = false;
  for (let i = 0; i < text.length; i++) {
    if (!open) {
      i = text.indexOf("[", i);
      if (i < 0) break;
      open = true;
    } else if (text[i] === "\\") i++;
    else if (text[i] === "]") {
      open = false;
      DESTINATION.lastIndex = i + 1;
      const match = DESTINATION.exec(text);
      if (!match) continue;
      out.push({ target: match[1]!, index: match.index + match[0].indexOf(match[1]!) });
      i = match.index + match[0].length - 1;
    }
  }
  return out;
}

/** What Claude Code replaces with the folder of the skill, in the text of a SKILL.md. */
export const SKILL_DIR = "${CLAUDE_SKILL_DIR}/";

/** Inline links and images outside code whose target is a relative file path. */
export function relativeLinks(lines: readonly MarkdownLine[]): LinkTarget[] {
  const out: LinkTarget[] = [];
  for (const entry of lines) {
    if (entry.fenced) continue;
    const text = withoutCodeSpans(entry.text);
    for (const link of inlineLinks(text)) {
      let { target } = link;
      if (target.startsWith("<")) target = target.slice(1, -1);
      // a scheme (https:, mailto:), a protocol-relative URL, an anchor, an absolute or home path: not ours to check
      if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target) || /^(?:\/|#|~|\?)/.test(target)) continue;
      // another variable than the skill folder (`${CLAUDE_PROJECT_DIR}/…`) leads to a place this check cannot follow
      if (target.startsWith("$") && !target.startsWith(SKILL_DIR)) continue;
      let file = target.replace(/[#?].*$/, "");
      if (!file) continue;
      try {
        file = decodeURIComponent(file);
      } catch {
        // keep the raw text when it is not valid percent-encoding
      }
      out.push({ line: entry.line, column: link.index + 1, target, path: file });
    }
  }
  return out;
}

/** Resolves a path written in a file against that file's folder. */
export function resolveFrom(file: LintFile, relative: string): string {
  return path.resolve(path.dirname(file.abs), relative);
}
