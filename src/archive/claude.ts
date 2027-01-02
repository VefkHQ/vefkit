import { IMAGES_ONLY, isRecord, type PageHeading, SessionPage, sessionHeaders, sessionRecords, SessionSkip } from "./session-page.js";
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
const SENT = /^<(scheduled-task|cross-session-message|agent-message)((?: [\w-]{1,40}="[^"]{0,1000}")*)>/;

// Written in front of messages from other sessions and subagents; an explanation for the model follows the last one.
const RELAYED = "Another Claude session sent a message:\n";
const NEXT_SENT = /<\/(?:cross-session|agent)-message>\s*(?=<(?:cross-session|agent)-message from=")/;
// The first line of a subagent's report explains the report to the model; the report itself is indented.
const HAND_BACK = /^\[Subagent hand-back\][^\n]*\n/;

type HarnessRecord = { heading: PageHeading; text: string };

const SENT_HEADINGS: Record<string, PageHeading> = {
  "scheduled-task": "Scheduled task",
  "cross-session-message": "Message from another session",
  "agent-message": "Message from a subagent",
};

/** One block from `SENT`. The closing tag has to be the end of the text: what follows it was typed. */
function sentBlock(block: string): HarnessRecord | null {
  const sent = SENT.exec(block);
  if (!sent) return null;
  const close = `</${sent[1]}>`;
  if (block.indexOf(close) !== block.length - close.length) return null;
  const name = / (?:from-)?name="([^"]+)"/.exec(sent[2]!)?.[1];
  let body = block.slice(sent[0].length, -close.length).trim();
  if (sent[1] === "agent-message" && HAND_BACK.test(body)) body = body.replace(HAND_BACK, "").replace(/^ {2}/gm, "");
  return { heading: SENT_HEADINGS[sent[1]!]!, text: name ? `${name}\n\n${body}` : body };
}

/** The messages in a record that Claude Code wrote to pass them on, or null for any other text. */
function relayedMessages(text: string): HarnessRecord[] | null {
  if (!text.startsWith(RELAYED)) return null;
  const rest = text.slice(RELAYED.length).trimStart();
  const end = Math.max(rest.lastIndexOf("</cross-session-message>"), rest.lastIndexOf("</agent-message>"));
  if (end < 0) return null;
  const records = rest.slice(0, end).split(NEXT_SENT).map((part) => {
    const sent = SENT.exec(part);
    return sent && sentBlock(`${sent[0]}${part.slice(sent[0].length).replaceAll(`</${sent[1]}>`, "")}</${sent[1]}>`);
  });
  return records.every((record) => record !== null) ? records : null;
}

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
 * scheduled task and a message from another session or a subagent get theirs, the
 * rest is left out. Returns null for what was typed.
 */
function harnessRecord(text: string): HarnessRecord[] | null {
  const command = onlyBlocks(text, COMMAND_TAGS);
  if (command?.has("command-name")) {
    const name = command.get("command-name")!.trim();
    const args = (command.get("command-args") ?? "").trim().replace(/\s+/g, " ");
    return [{ heading: "Command", text: args ? `${name} ${args}` : name }];
  }
  const shell = onlyBlocks(text, SHELL_TAGS)?.get("bash-input")?.trim();
  if (shell) return [{ heading: "Command", text: `! ${shell}` }];
  const block = text.trim();
  if (INTERRUPTED.test(block)) return [];
  const sent = sentBlock(block);
  if (sent) return [sent];
  return relayedMessages(block) ?? (onlyBlocks(text, NOTICE_TAGS) ? [] : null);
}

/** The text of a user turn on a page, or "" when Claude Code or another session wrote it. */
export const typedInClaude = (text: string) => (harnessRecord(text) || IMAGES_ONLY.test(text.trim()) ? "" : text);

/** Pure conversion. Only explicitly supported content blocks enter the document. */
export function renderSession(lines: Iterable<string>, maxBytes: number, toolResultLines = 20): Buffer {
  const page = new SessionPage("claude-code", maxBytes);
  const excerpt = (text: string): [text: string, note: string] => {
    const rows = text ? text.split("\n") : [];
    const omitted = rows.length - toolResultLines;
    return [rows.slice(0, toolResultLines).join("\n"), omitted > 0 ? `*Omitted ${omitted} ${omitted === 1 ? "line" : "lines"}.*` : ""];
  };
  let named = false; // by the person, which beats the title Claude Code makes up
  for (const row of sessionRecords(lines)) {
    if (!isRecord(row) || row.isCompactSummary || row.isSidechain) continue;
    if (row.type === "custom-title" && typeof row.customTitle === "string") {
      named = !!row.customTitle.trim();
      page.title(row.customTitle);
    } else if (row.type === "ai-title" && typeof row.aiTitle === "string" && !named) page.title(row.aiTitle);
    // What is typed while Claude is working is only saved as an attachment.
    const queued = row.type === "attachment" && isRecord(row.attachment) && row.attachment.type === "queued_command" &&
      row.attachment.commandMode === "prompt" ? row.attachment : undefined;
    const message = queued ? { content: queued.prompt } : row.message;
    if ((!queued && row.type !== "user" && row.type !== "assistant") || !isRecord(message)) continue;
    const role = row.type === "assistant" ? "Assistant" : "User";
    // Setup text for the model is marked as meta, and so are messages from other sessions, which are kept.
    const meta = !!(row.isMeta || queued?.isMeta);
    if (meta && role === "Assistant") continue;
    if (!meta && typeof row.timestamp === "string") page.start(row.timestamp);
    const content = message.content;
    const synthetic = message.model === "<synthetic>";
    const say = (raw: string) => {
      // Claude Code writes this reply itself when a turn needs no answer
      if (role !== "User") return synthetic && raw === "No response requested." ? undefined : page.append(role, raw);
      const text = withoutReminders(raw);
      const harness = harnessRecord(text);
      if (!harness) return meta ? undefined : page.append(role, text);
      for (const record of harness) {
        const agent = record.heading === "Message from a subagent";
        if (meta && !agent && record.heading !== "Message from another session") continue;
        if (typeof row.timestamp === "string") page.start(row.timestamp);
        // its own heading, so a session that starts with /clear is not titled "/clear" in the index
        if (agent) page.append(record.heading, ...excerpt(record.text));
        else page.append(record.heading, record.text);
      }
    };
    if (typeof content === "string") say(content);
    if (!Array.isArray(content)) continue;
    // A user record may contain both a tool result and the next instruction.
    // Separate assistant blocks may share an id. Preserve their order.
    for (const block of content as unknown[]) {
      if (!isRecord(block)) continue;
      if (block.type === "text" && typeof block.text === "string") say(block.text);
      if (meta) continue;
      if (block.type === "tool_use" && typeof block.name === "string") page.append("Tool", block.name);
      if (block.type === "tool_result") {
        page.append("Tool result", ...excerpt(resultText(block.content).replace(/\r\n?/g, "\n").replace(/\n$/, "")));
      }
    }
    if (role === "User" && !meta) page.images((content as unknown[]).filter((block) => isRecord(block) && block.type === "image").length);
  }
  return page.finish();
}

export interface SessionEntry {
  name: string;
  date: string;
  title: string;
  size: number;
}

/** The title of the session on a page, or else its first prompt; the whole line. */
export function sessionTitle(text: string): string {
  const first = (heading: string) => new RegExp(`^## ${heading}\\n\\n(?:    [ \\t]*\\n)*    (.+)$`, "m").exec(text)?.[1]?.trim();
  return first("Title") || first("User") || first("Scheduled task") || "Untitled session";
}

/** The same metadata comes from a new page or a retained copy after source cleanup. */
export function sessionEntry(name: string, content: Buffer, header = sessionHeaders().page): SessionEntry {
  const text = content.toString("utf8");
  const start = text.slice(header.length, header.length + 24);
  const date = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(start) ? start : "Undated";
  const title = sessionTitle(text);
  return { name, date, title: [...title.slice(0, 240)].slice(0, 120).join(""), size: content.length };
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
  return Buffer.from(header + "| Start (UTC) | Session | Bytes |\n| --- | --- | ---: |\n" + rows.join("\n") + "\n");
}
