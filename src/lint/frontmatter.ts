/**
 * A reader for the frontmatter that agent files use: a `---` block of
 * `key: value` lines at the top of a Markdown file. It is not a YAML parser.
 * It reads plain and quoted one-line values and block scalars (`|`, `>`), and
 * keeps nested maps and lists as raw text. What it cannot read is reported as
 * a problem instead of being guessed.
 */

export interface FrontmatterEntry {
  key: string;
  /** the value as text; null for a nested map or list, which is not read */
  value: string | null;
  /** 1-based line of the key */
  line: number;
  /** offsets of a one-line value in the file text, without quotes; absent for block and nested values */
  range?: { start: number; end: number };
}

export interface Frontmatter {
  entries: FrontmatterEntry[];
  problems: { line: number; message: string }[];
  /** every key that appears, also one whose value could not be read */
  keys: Set<string>;
  /** 1-based line of the closing `---` */
  endLine: number;
  /** offset of the first character after the closing fence line */
  bodyStart: number;
  /** 1-based line where the body starts */
  bodyLine: number;
}

interface Line {
  text: string;
  start: number;
}

function splitLines(text: string): Line[] {
  const out: Line[] = [];
  const re = /\r\n|\r|\n/g;
  let start = 0;
  for (let match = re.exec(text); match; match = re.exec(text)) {
    out.push({ text: text.slice(start, match.index), start });
    start = match.index + match[0].length;
  }
  out.push({ text: text.slice(start), start });
  return out;
}

function unquote(raw: string): { value: string; quoted: boolean } | null {
  const quote = raw[0];
  if (quote !== '"' && quote !== "'") return { value: raw, quoted: false };
  if (raw.length < 2 || raw[raw.length - 1] !== quote) return null;
  const inner = raw.slice(1, -1);
  if (quote === "'") return inner.replace(/''/g, "").includes("'") ? null : { value: inner.replace(/''/g, "'"), quoted: true };
  if (/(^|[^\\])(\\\\)*"/.test(inner)) return null;
  return { value: inner.replace(/\\(["\\/])/g, "$1").replace(/\\n/g, "\n").replace(/\\t/g, "\t"), quoted: true };
}

/** The text in the lines below a key without a value of its own: "" when there is none, null when they hold a map or list. */
function textBelow(block: readonly string[]): string | null {
  const lines = block.map((line) => line.trim()).filter((line) => line !== "" && !line.startsWith("#"));
  if (lines.length === 0) return "";
  if (/^["']/.test(lines[0]!)) return unquote(lines.join(" "))?.value ?? null;
  if (/^(?:[[{|>&*!%@`?]|-(?:\s|$))/.test(lines[0]!) || lines.some((line) => /:(?:\s|$)/.test(line))) return null;
  return lines.map((line) => line.replace(/\s#.*$/, "").trimEnd()).join(" ");
}

/** Reads the frontmatter of a Markdown file, or returns null when the file does not start with `---`. */
export function parseFrontmatter(text: string): Frontmatter | null {
  const lines = splitLines(text.replace(/^\uFEFF/, " "));
  if (lines[0]!.text.trim() !== "---" || lines[0]!.text.replace(/^ /, "").startsWith(" ")) return null;
  const result: Frontmatter = { entries: [], problems: [], keys: new Set(), endLine: 0, bodyStart: text.length, bodyLine: lines.length + 1 };
  const end = lines.findIndex((line, i) => i > 0 && /^(?:---|\.\.\.)\s*$/.test(line.text));
  if (end < 0) {
    result.problems.push({ line: 1, message: "the frontmatter is not closed: add a line with --- after the last key" });
    return result;
  }
  result.endLine = end + 1;
  result.bodyLine = end + 2;
  result.bodyStart = end + 1 < lines.length ? lines[end + 1]!.start : text.length;

  const seen = new Map<string, number>();
  let i = 1;
  while (i < end) {
    const { text: line, start } = lines[i]!;
    const lineNumber = i + 1;
    if (line.trim() === "" || /^\s*#/.test(line)) {
      i++;
      continue;
    }
    if (line.includes("\t") && /^\s*\t/.test(line)) {
      result.problems.push({ line: lineNumber, message: "a tab is used for indentation: YAML needs spaces" });
      i++;
      continue;
    }
    const match = /^([A-Za-z_][A-Za-z0-9_-]*)[ \t]*:(?:[ \t]+(.*))?$/.exec(line);
    if (!match) {
      const message = /^\s/.test(line)
        ? "indented line without a key above it"
        : `not a "key: value" line: ${JSON.stringify(line.length > 40 ? `${line.slice(0, 40)}…` : line)}`;
      result.problems.push({ line: lineNumber, message });
      i++;
      continue;
    }
    const key = match[1]!;
    if (seen.has(key)) {
      result.problems.push({ line: lineNumber, message: `"${key}" is set twice (first on line ${seen.get(key)})` });
    }
    seen.set(key, lineNumber);
    result.keys.add(key);
    // the indented lines that belong to this key; the items of a list may also start at the margin
    const nested = /^[ \t]*(?:#.*)?$/.test(match[2] ?? "");
    let next = i + 1;
    while (next < end && (lines[next]!.text.trim() === "" || /^[ \t]/.test(lines[next]!.text) || (nested && /^-(?:[ \t]|$)/.test(lines[next]!.text)))) next++;
    const block = lines.slice(i + 1, next).map((entry) => entry.text);
    block.forEach((entry, offset) => {
      if (/^ *\t/.test(entry) && entry.trim()) {
        result.problems.push({ line: lineNumber + 1 + offset, message: "a tab is used for indentation: YAML needs spaces" });
      }
    });
    while (block.length && block[block.length - 1]!.trim() === "") block.pop();
    // one \s and not \s+: with many spaces in a row that would take quadratic time
    let rest = nested ? "" : (match[2] ?? "").replace(/\s#.*$/, (comment) => (/^["']/.test(match[2]!) ? comment : "")).trimEnd();

    if (/^[|>][+-]?\d?$/.test(rest)) {
      const indent = Math.min(...block.filter((entry) => entry.trim()).map((entry) => /^ */.exec(entry)![0].length));
      const body = block.map((entry) => entry.slice(Number.isFinite(indent) ? indent : 0));
      const value = rest[0] === "|" ? body.join("\n") : body.join(" ").replace(/ {2,}/g, "\n");
      result.entries.push({ key, value: value.trim(), line: lineNumber });
    } else if (rest === "") {
      // text that starts on the next line, or a nested map or list (allowed-tools, metadata, hooks): kept, not read
      result.entries.push({ key, value: textBelow(block), line: lineNumber });
    } else if (/^[[{]/.test(rest)) {
      result.entries.push({ key, value: null, line: lineNumber });
    } else {
      let parsed = unquote(rest);
      if (!parsed) {
        // a comment after the closing quote
        const uncommented = /^("(?:\\.|[^"\\])*"|'(?:''|[^'])*')\s+#/.exec(rest)?.[1];
        parsed = uncommented ? unquote(uncommented) : null;
        if (uncommented && parsed) rest = uncommented;
      }
      // or the quote closes on a later indented line
      const folded = parsed === null && block.length > 0;
      if (folded) parsed = unquote([rest, ...block.map((entry) => entry.trim())].join(" "));
      if (!parsed) {
        result.problems.push({ line: lineNumber, message: `the quoted value of "${key}" is not closed on its line` });
      } else if (!parsed.quoted && /^[&*!%@`]|: /.test(rest)) {
        result.problems.push({
          line: lineNumber,
          message: `the value of "${key}" has YAML syntax this reader does not handle (": " or a leading special character); put it in quotes`,
        });
      } else {
        // a plain value may continue on indented lines
        const continued = parsed.quoted ? [] : block.map((entry) => entry.trim()).filter(Boolean);
        const valueStart = start + line.indexOf(rest, match[1]!.length + 1) + (parsed.quoted ? 1 : 0);
        const entry: FrontmatterEntry = { key, value: [parsed.value, ...continued].join(" "), line: lineNumber };
        if (!continued.length && !folded) entry.range = { start: valueStart, end: valueStart + rest.length - (parsed.quoted ? 2 : 0) };
        result.entries.push(entry);
      }
    }
    i = next;
  }
  result.problems.sort((a, b) => a.line - b.line);
  return result;
}
