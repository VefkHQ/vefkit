import { closeSync, openSync, readSync } from "node:fs";

export const MAX_SESSION_BYTES = 1024 * 1024 * 1024;
const MAX_RECORD_BYTES = 16 * 1024 * 1024;
export const PAGE_HEADER = "<!-- vefkit:claude-session -->\n# Claude Code session\n\n";
export const INDEX_HEADER = "<!-- vefkit:claude-index -->\n# Claude Code sessions\n\n";

/** An incomplete or unsupported input must never replace a good page. */
export class SessionSkip extends Error {}

/** Split bytes before decoding so a chunk boundary can fall inside a UTF-8 character. */
export function* sessionLines(file: string): Generator<string> {
  const fd = openSync(file, "r");
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const decode = (bytes: Buffer) => {
      try {
        return decoder.decode(bytes);
      } catch {
        throw new SessionSkip("invalid UTF-8 in session");
      }
    };
    const chunk = Buffer.allocUnsafe(64 * 1024);
    let parts: Buffer[] = [];
    let size = 0;
    let total = 0;
    for (;;) {
      const n = readSync(fd, chunk);
      if (!n) break;
      total += n;
      if (total > MAX_SESSION_BYTES) throw new SessionSkip("session exceeds 1 GiB");
      const buf = chunk.subarray(0, n);
      let start = 0;
      while (start < n) {
        const newline = buf.indexOf(10, start);
        const part = buf.subarray(start, newline < 0 ? n : newline);
        size += part.length;
        if (size > MAX_RECORD_BYTES) throw new SessionSkip("session record exceeds 16 MiB");
        if (newline < 0) {
          // This fragment must outlive the next read into chunk.
          parts.push(Buffer.from(part));
          break;
        }
        yield decode(parts.length ? Buffer.concat([...parts, part], size) : part);
        parts = [];
        size = 0;
        start = newline + 1;
      }
    }
    if (size) yield decode(Buffer.concat(parts, size));
  } finally {
    closeSync(fd);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function resultText(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value.flatMap((item: unknown) =>
    isRecord(item) && item.type === "text" && typeof item.text === "string" ? [item.text] : [],
  ).join("\n");
}

/** Pure conversion. Only explicitly supported content blocks enter the document. */
export function renderSession(lines: Iterable<string>, maxBytes: number, toolResultLines = 20): Buffer {
  let date = "";
  const sections: string[] = [];
  let bytes = 0;
  const append = (heading: string, text: string, note = "") => {
    if (!text.trim() && !note) return;
    // Indented code keeps pasted Markdown, including arbitrary fences, inert.
    const body = text ? "    " + text.replace(/\r\n?|\n/g, "\n    ") + "\n\n" : "";
    const section = "## " + heading + "\n\n" + body + (note ? note + "\n\n" : "");
    bytes += Buffer.byteLength(section);
    if (bytes > maxBytes) throw new SessionSkip("session Markdown exceeds maxFileSize");
    sections.push(section);
  };

  for (const line of lines) {
    if (!line.trim()) continue;
    let row: unknown;
    try {
      row = JSON.parse(line);
    } catch {
      throw new SessionSkip("invalid or incomplete session JSONL");
    }
    if (!isRecord(row) || row.isMeta || row.isCompactSummary || row.isSidechain) continue;
    if ((row.type !== "user" && row.type !== "assistant") || !isRecord(row.message)) continue;
    // Do not let the machine's local timezone change the output.
    if (!date && typeof row.timestamp === "string" && /(?:Z|[+-]\d\d:\d\d)$/.test(row.timestamp)) {
      const start = Date.parse(row.timestamp);
      if (Number.isFinite(start)) date = new Date(start).toISOString();
    }
    const role = row.type === "user" ? "User" : "Assistant";
    const content = row.message.content;
    if (typeof content === "string") append(role, content);
    if (!Array.isArray(content)) continue;
    // A user record may contain both a tool result and the next instruction.
    // Separate assistant blocks may share an id. Preserve their order.
    for (const block of content as unknown[]) {
      if (!isRecord(block)) continue;
      if (block.type === "text" && typeof block.text === "string") append(role, block.text);
      if (block.type === "tool_use" && typeof block.name === "string") append("Tool", block.name);
      if (block.type === "tool_result") {
        const text = resultText(block.content).replace(/\r\n?/g, "\n").replace(/\n$/, "");
        const rows = text ? text.split("\n") : [];
        const omitted = rows.length - toolResultLines;
        const note = omitted > 0 ? `*Omitted ${omitted} ${omitted === 1 ? "line" : "lines"}.*` : "";
        append("Tool result", rows.slice(0, toolResultLines).join("\n"), note);
      }
    }
  }
  if (!sections.length) throw new SessionSkip("no supported session content");
  const page = PAGE_HEADER + (date || "Undated") + "\n\n" + sections.join("").trimEnd() + "\n";
  const output = Buffer.from(page.replaceAll("\0", ""));
  if (output.length > maxBytes) throw new SessionSkip("session Markdown exceeds maxFileSize");
  return output;
}

export interface SessionEntry {
  name: string;
  date: string;
  title: string;
  size: number;
}

/** The same metadata comes from a new page or a retained copy after source cleanup. */
export function sessionEntry(name: string, content: Buffer): SessionEntry {
  const text = content.toString("utf8");
  const start = text.slice(PAGE_HEADER.length, PAGE_HEADER.length + 24);
  const date = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(start) ? start : "Undated";
  const prompt = /^## User\n\n(?:    [ \t]*\n)*    (.+)$/m.exec(text)?.[1]?.trim() || "Untitled session";
  return { name, date, title: [...prompt.slice(0, 240)].slice(0, 120).join(""), size: content.length };
}

export function renderIndex(entries: SessionEntry[]): Buffer {
  const rows = [...entries].sort((a, b) => {
    if (a.date === b.date) return a.name < b.name ? -1 : a.name === b.name ? 0 : 1;
    if (a.date === "Undated") return 1;
    if (b.date === "Undated") return -1;
    return a.date > b.date ? -1 : 1;
  }).map(({ name, date, title, size }) => {
    // Preserve underscores inside identifiers while escaping Markdown delimiters.
    const label = title.replace(/[\\[\]<>|&*~\x60]|(?<!\w)_|_(?!\w)/g, c => "&#" + c.charCodeAt(0) + ";");
    const href = encodeURIComponent(name).replaceAll("(", "%28").replaceAll(")", "%29");
    return "| " + date + " | [" + label + "](./" + href + ") | " + size + " |";
  });
  return Buffer.from(INDEX_HEADER + "| Start (UTC) | First prompt | Bytes |\n| --- | --- | ---: |\n" + rows.join("\n") + "\n");
}
