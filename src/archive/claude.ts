import { isRecord, type PageHeading, SessionPage, sessionHeaders, sessionRecords, SessionSkip } from "./session-page.js";
import { closeSync, openSync, readFileSync, readSync } from "node:fs";
import { markdownLabel, relativeLink } from "./markdown.js";
import { canUnpackZstd, unpack } from "./unpack.js";

export const MAX_SESSION_BYTES = 1024 * 1024 * 1024;
const MAX_RECORD_BYTES = 16 * 1024 * 1024;
/** A compressed session is unpacked in memory, so less of it is allowed. */
const MAX_UNPACKED_BYTES = 256 * 1024 * 1024;

/** The bytes of a session, a chunk at a time. A chunk is overwritten by the next one. */
function* sessionChunks(file: string): Generator<Buffer> {
  if (file.endsWith(".zst")) {
    if (!canUnpackZstd) throw new SessionSkip("compressed session (.zst) needs Node 22.15 or later");
    const { data, problem } = unpack("zstd", readFileSync(file), MAX_UNPACKED_BYTES);
    if (problem) throw new SessionSkip(problem === "corrupt" ? "incomplete or damaged .zst session" : "session exceeds 256 MiB once unpacked");
    yield Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    return;
  }
  const fd = openSync(file, "r");
  try {
    const chunk = Buffer.allocUnsafe(64 * 1024);
    for (let n; (n = readSync(fd, chunk)); ) yield chunk.subarray(0, n);
  } finally {
    closeSync(fd);
  }
}

/** Split bytes before decoding so a chunk boundary can fall inside a UTF-8 character. */
export function* sessionLines(file: string): Generator<string> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const decode = (bytes: Buffer) => {
    try {
      return decoder.decode(bytes);
    } catch {
      throw new SessionSkip("invalid UTF-8 in session");
    }
  };
  let parts: Buffer[] = [];
  let size = 0;
  let total = 0;
  for (const buf of sessionChunks(file)) {
    const n = buf.length;
    total += n;
    if (total > MAX_SESSION_BYTES) throw new SessionSkip("session exceeds 1 GiB");
    let start = 0;
    while (start < n) {
      const newline = buf.indexOf(10, start);
      const part = buf.subarray(start, newline < 0 ? n : newline);
      size += part.length;
      if (size > MAX_RECORD_BYTES) throw new SessionSkip("session record exceeds 16 MiB");
      if (newline < 0) {
        // This fragment must outlive the next chunk.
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
}

function resultText(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value.flatMap((item: unknown) =>
    isRecord(item) && item.type === "text" && typeof item.text === "string" ? [item.text] : [],
  ).join("\n");
}

/**
 * Claude Code injects `<system-reminder>` blocks (instruction files, memory,
 * environment notes) into user messages. They are setup context, not something
 * the user typed. An unclosed tag is kept. One pass with indexOf, so a record
 * full of opening tags stays linear.
 */
function withoutReminders(text: string): string {
  const open = "<system-reminder>";
  const close = "</system-reminder>";
  let out = "";
  let at = 0;
  for (;;) {
    const start = text.indexOf(open, at);
    const end = start < 0 ? -1 : text.indexOf(close, start + open.length);
    if (end < 0) return out + text.slice(at);
    out += text.slice(at, start);
    at = end + close.length;
    while (at < text.length && /\s/.test(text[at]!)) at++;
  }
}

const COMMAND_TAGS = ["command-name", "command-message", "command-args"];
const NOTICE_TAGS = ["local-command-stdout", "local-command-stderr", "local-command-caveat", "task-notification", "side-sessions-event", "ide_opened_file", "ide_selection"];
// `!command` typed at the prompt, with what it printed
const SHELL_TAGS = ["bash-input", "bash-stdout", "bash-stderr"];
const INTERRUPTED = /^\[Request interrupted by user(?: for tool use)?\]$/;
// One block with attributes around text that is worth keeping, but that the person did not type here.
const SENT = /^<(scheduled-task|cross-session-message)((?: [\w-]{1,40}="[^"]{0,1000}")*)>/;

/**
 * Reads a message that consists of nothing but closed `<tag>…</tag>` blocks
 * from `tags`, with only whitespace between them, and returns each block's
 * content by tag. Returns null for anything else, so a message that merely
 * mentions a tag inside ordinary text, or holds an unclosed tag, is kept as
 * written. One indexOf per block: an input full of opening tags stays linear.
 */
function onlyBlocks(text: string, tags: readonly string[]): Map<string, string> | null {
  const found = new Map<string, string>();
  let at = 0;
  for (;;) {
    while (at < text.length && /\s/.test(text[at]!)) at++;
    if (at >= text.length) return found.size ? found : null;
    const tag = tags.find((name) => text.startsWith(`<${name}>`, at));
    if (!tag) return null;
    const start = at + tag.length + 2;
    const end = text.indexOf(`</${tag}>`, start);
    if (end < 0) return null;
    if (!found.has(tag)) found.set(tag, text.slice(start, end));
    at = end + tag.length + 3;
  }
}

/**
 * Claude Code writes slash commands, local command output and background task
 * notices as user records. None of them is something the user typed as a
 * prompt: a command becomes one line under its own heading, the prompt of a
 * scheduled task and a message from another session get theirs, the rest is left out.
 */
function harnessRecord(text: string): { heading: PageHeading; text: string } | "skip" | null {
  const command = onlyBlocks(text, COMMAND_TAGS);
  if (command?.has("command-name")) {
    const name = command.get("command-name")!.trim();
    const args = (command.get("command-args") ?? "").trim().replace(/\s+/g, " ");
    return { heading: "Command", text: args ? `${name} ${args}` : name };
  }
  const shell = onlyBlocks(text, SHELL_TAGS)?.get("bash-input")?.trim();
  if (shell) return { heading: "Command", text: `! ${shell}` };
  const block = text.trim();
  if (INTERRUPTED.test(block)) return "skip";
  const sent = SENT.exec(block);
  // the closing tag has to be the end of the message: text after it was typed
  if (sent && block.indexOf(`</${sent[1]}>`) === block.length - sent[1]!.length - 3) {
    const name = / (?:from-)?name="([^"]+)"/.exec(sent[2]!)?.[1];
    const body = block.slice(sent[0].length, -(sent[1]!.length + 3)).trim();
    return {
      heading: sent[1] === "scheduled-task" ? "Scheduled task" : "Message from another session",
      text: name ? `${name}\n\n${body}` : body,
    };
  }
  return onlyBlocks(text, NOTICE_TAGS) ? "skip" : null;
}

/** The text of a user turn on a page, or "" when Claude Code or another session wrote it. */
export const typedInClaude = (text: string) => (harnessRecord(text) ? "" : text);

/** Pure conversion. Only explicitly supported content blocks enter the document. */
export function renderSession(lines: Iterable<string>, maxBytes: number, toolResultLines = 20): Buffer {
  const page = new SessionPage("claude-code", maxBytes);
  for (const row of sessionRecords(lines)) {
    if (!isRecord(row) || row.isMeta || row.isCompactSummary || row.isSidechain) continue;
    if ((row.type !== "user" && row.type !== "assistant") || !isRecord(row.message)) continue;
    if (typeof row.timestamp === "string") page.start(row.timestamp);
    const role = row.type === "user" ? "User" : "Assistant";
    const content = row.message.content;
    const synthetic = row.message.model === "<synthetic>";
    const say = (raw: string) => {
      // Claude Code writes this reply itself when a turn needs no answer
      if (role !== "User") return synthetic && raw === "No response requested." ? undefined : page.append(role, raw);
      const text = withoutReminders(raw);
      const harness = harnessRecord(text);
      if (harness === "skip") return;
      // its own heading, so a session that starts with /clear is not titled "/clear" in the index
      if (harness) return page.append(harness.heading, harness.text);
      page.append(role, text);
    };
    if (typeof content === "string") say(content);
    if (!Array.isArray(content)) continue;
    // A user record may contain both a tool result and the next instruction.
    // Separate assistant blocks may share an id. Preserve their order.
    for (const block of content as unknown[]) {
      if (!isRecord(block)) continue;
      if (block.type === "text" && typeof block.text === "string") say(block.text);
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
  const first = (heading: string) => new RegExp(`^## ${heading}\\n\\n(?:    [ \\t]*\\n)*    (.+)$`, "m").exec(text)?.[1]?.trim();
  const prompt = first("User") || first("Scheduled task") || "Untitled session";
  return { name, date, title: [...prompt.slice(0, 240)].slice(0, 120).join(""), size: content.length };
}

export function renderIndex(entries: SessionEntry[], header = sessionHeaders().index): Buffer {
  const rows = [...entries].sort((a, b) => {
    if (a.date === b.date) return a.name < b.name ? -1 : a.name === b.name ? 0 : 1;
    if (a.date === "Undated") return 1;
    if (b.date === "Undated") return -1;
    return a.date > b.date ? -1 : 1;
  }).map(({ name, date, title, size }) => {
    return "| " + date + " | [" + markdownLabel(title) + "](" + relativeLink(name) + ") | " + size + " |";
  });
  return Buffer.from(header + "| Start (UTC) | First prompt | Bytes |\n| --- | --- | ---: |\n" + rows.join("\n") + "\n");
}
