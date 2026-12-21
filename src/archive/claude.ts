import { isRecord, SessionPage, sessionHeaders, sessionRecords, SessionSkip } from "./session-page.js";
import { closeSync, openSync, readSync } from "node:fs";

export const MAX_SESSION_BYTES = 1024 * 1024 * 1024;
const MAX_RECORD_BYTES = 16 * 1024 * 1024;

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

function resultText(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value.flatMap((item: unknown) =>
    isRecord(item) && item.type === "text" && typeof item.text === "string" ? [item.text] : [],
  ).join("\n");
}

/** Pure conversion. Only explicitly supported content blocks enter the document. */
export function renderSession(lines: Iterable<string>, maxBytes: number, toolResultLines = 20): Buffer {
  const page = new SessionPage("claude-code", maxBytes);
  for (const row of sessionRecords(lines)) {
    if (!isRecord(row) || row.isMeta || row.isCompactSummary || row.isSidechain) continue;
    if ((row.type !== "user" && row.type !== "assistant") || !isRecord(row.message)) continue;
    if (typeof row.timestamp === "string") page.start(row.timestamp);
    const role = row.type === "user" ? "User" : "Assistant";
    const content = row.message.content;
    if (typeof content === "string") page.append(role, content);
    if (!Array.isArray(content)) continue;
    // A user record may contain both a tool result and the next instruction.
    // Separate assistant blocks may share an id. Preserve their order.
    for (const block of content as unknown[]) {
      if (!isRecord(block)) continue;
      if (block.type === "text" && typeof block.text === "string") page.append(role, block.text);
      if (block.type === "tool_use" && typeof block.name === "string") page.append("Tool", block.name);
      if (block.type === "tool_result") {
        const text = resultText(block.content).replace(/\r\n?/g, "\n").replace(/\n$/, "");
        const rows = text ? text.split("\n") : [];
        const omitted = rows.length - toolResultLines;
        const note = omitted > 0 ? `*Omitted ${omitted} ${omitted === 1 ? "line" : "lines"}.*` : "";
        page.append("Tool result", rows.slice(0, toolResultLines).join("\n"), note);
      }
    }
  }
  return page.finish();
}

export interface SessionEntry {
  name: string;
  date: string;
  title: string;
  size: number;
}

/** The same metadata comes from a new page or a retained copy after source cleanup. */
export function sessionEntry(name: string, content: Buffer, header = sessionHeaders().page): SessionEntry {
  const text = content.toString("utf8");
  const start = text.slice(header.length, header.length + 24);
  const date = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(start) ? start : "Undated";
  const prompt = /^## User\n\n(?:    [ \t]*\n)*    (.+)$/m.exec(text)?.[1]?.trim() || "Untitled session";
  return { name, date, title: [...prompt.slice(0, 240)].slice(0, 120).join(""), size: content.length };
}

export function renderIndex(entries: SessionEntry[], header = sessionHeaders().index): Buffer {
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
  return Buffer.from(header + "| Start (UTC) | First prompt | Bytes |\n| --- | --- | ---: |\n" + rows.join("\n") + "\n");
}
