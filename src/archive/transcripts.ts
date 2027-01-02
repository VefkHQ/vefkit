import { closeSync, openSync, readSync } from "node:fs";
import { IMAGES_ONLY, isRecord, SessionPage, sessionRecords, SessionSkip } from "./session-page.js";

// https://antigravity.google/docs/hooks/ documents transcriptPath for all three clients.
export function renderAntigravity(lines: Iterable<string>, maxBytes: number): Buffer {
  const page = new SessionPage("antigravity", maxBytes);
  const metadata = "<ADDITIONAL_METADATA>";
  let seenRequest = false;
  let hasText = false;
  for (const row of sessionRecords(lines)) {
    if (!isRecord(row) || row.status !== "DONE" || typeof row.content !== "string") continue;
    if (row.type === "USER_INPUT" && row.source === "USER_EXPLICIT") {
      // Stop at the first closing tag. Looking for a later match could include editor state.
      // A shortened field can still contain a complete request followed by cut-off metadata.
      const match = /^<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>\s*/.exec(row.content);
      if (!match) throw new SessionSkip("incomplete or unrecognized Antigravity request");
      const request = match[1]!.trim();
      const tail = row.content.slice(match[0].length);
      // A second closing tag can mean the user quoted the first one in their prompt.
      if (tail && !/^<[^<>]+>/.test(tail) && !tail.includes("</USER_REQUEST>")) {
        throw new SessionSkip("incomplete Antigravity request");
      }
      if (request.includes(metadata) || (tail && !tail.startsWith(metadata))) {
        seenRequest = true;
        page.append("User", "", "*Request omitted because it may contain editor context.*");
        continue;
      }
      if (!request) continue;
      seenRequest = true;
      hasText = true;
      page.start(row.created_at);
      page.append("User", request);
    } else if (seenRequest && row.type === "PLANNER_RESPONSE" && row.source === "MODEL") {
      // A literal mention and echoed context can look alike. Keep the surrounding turns.
      if (row.content.includes(metadata)) {
        page.append("Assistant", "", "*Response omitted because it may contain editor context.*");
        continue;
      }
      if (row.content.trim()) hasText = true;
      const shortened = Array.isArray(row.truncated_fields) && row.truncated_fields.includes("content");
      page.append("Assistant", row.content, shortened ? "*Antigravity shortened this response.*" : "");
    }
  }
  // A reply to an omitted request is still readable. Notes alone cannot replace a page.
  if (!hasText) throw new SessionSkip("no supported session content");
  return page.finish();
}

// Unlike JSONL transcripts, these exports are single JSON documents.
export const MAX_EXPORT_BYTES = 32 * 1024 * 1024;

/** Read at most the planned size plus one byte, even if an export grows during the read. */
export function readExport(file: string, size: number): unknown {
  if (size > MAX_EXPORT_BYTES) throw new SessionSkip("session export exceeds 32 MiB");
  const data = Buffer.allocUnsafe(size + 1);
  const fd = openSync(file, "r");
  try {
    let offset = 0;
    while (offset < data.length) {
      const count = readSync(fd, data, offset, data.length - offset, null);
      if (!count) break;
      offset += count;
    }
    if (offset !== size) throw new SessionSkip("session export changed during read");
  } finally {
    closeSync(fd);
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data.subarray(0, size)));
  } catch {
    throw new SessionSkip("invalid or incomplete session export JSON");
  }
}

/** OpenCode 2.x: opencode session export <id>. Only text parts are conversation content. */
export function renderOpenCode(data: unknown, maxBytes: number): Buffer {
  if (!isRecord(data) || !isRecord(data.info) || typeof data.info.id !== "string" ||
      !data.info.id.startsWith("ses_") || !Array.isArray(data.messages)) {
    throw new SessionSkip("expected an OpenCode 2.x session export");
  }
  const page = new SessionPage("opencode", maxBytes);
  const append = (role: "User" | "Assistant", text: string) => {
    if (/^\[redacted:text:[^\]]+\]$/i.test(text)) {
      throw new SessionSkip("OpenCode export has redacted text placeholders");
    }
    page.append(role, text);
  };
  let asked = false;
  for (const message of data.messages as unknown[]) {
    if (!isRecord(message)) continue;
    if (message.type === "user" && typeof message.text === "string" && message.text.trim()) {
      asked = true;
      if (isRecord(message.time)) page.start(message.time.created);
      append("User", message.text);
    }
    if (!asked || message.type !== "assistant" || !Array.isArray(message.content)) continue;
    for (const part of message.content as unknown[]) {
      if (isRecord(part) && part.type === "text" && typeof part.text === "string") append("Assistant", part.text);
    }
  }
  return page.finish();
}

/** https://dev.meta.ai/docs/cookbook/audit-agent-sessions
 * Read only the root chat's accepted user text and committed answers. A redacted
 * export may still contain reasoning, tool payloads and model input traces.
 */
export function renderMuse(data: unknown, maxBytes: number): Buffer {
  if (!isRecord(data) || data.export_schema_version !== 1 || !Array.isArray(data.sessions) ||
      !Array.isArray(data.events)) throw new SessionSkip("expected a Muse Code v1 export");
  if (isRecord(data.diagnostics) && data.diagnostics.unparseable_lines) {
    throw new SessionSkip("Muse Code reported unreadable log records");
  }
  const roots = (data.sessions as unknown[]).filter(isRecord).filter(s =>
    typeof s.session_id === "string" && s.session_id === s.root_session_id && !s.is_copied_context);
  if (roots.length !== 1) throw new SessionSkip("expected one Muse Code root session");
  const id = roots[0]!.session_id;
  const page = new SessionPage("muse", maxBytes);
  let asked = false;
  for (const item of data.events as unknown[]) {
    if (!isRecord(item) || item.kind !== "record" || !isRecord(item.envelope)) continue;
    const { stream, payload, payload_type, recorded_at } = item.envelope;
    if (!isRecord(stream) || stream.kind !== "session" || stream.id !== id || !isRecord(payload)) continue;
    if (typeof recorded_at === "number") page.start(recorded_at / 1000); // Microseconds since the epoch.
    if (payload_type === "runtime.user_intent.accepted" && payload.surface === "main" &&
        payload.source_session_id === id && isRecord(payload.semantic_kind) && payload.semantic_kind.kind === "chat" &&
        Array.isArray(payload.refill_blocks)) {
      for (const block of payload.refill_blocks as unknown[]) {
        if (!isRecord(block) || block.kind !== "text" || typeof block.text !== "string" || !block.text.trim()) continue;
        asked = true;
        page.append("User", block.text);
      }
    }
    if (asked && payload_type === "runtime.session" && payload.kind === "run" && isRecord(payload.event)) {
      const event = payload.event;
      if (event.kind === "assistant_message_committed" && !event.phase && typeof event.text === "string") {
        page.append("Assistant", event.text);
      }
    }
  }
  return page.finish();
}

/**
 * Codex CLI rollout: one JSON object per line, `{ timestamp, type, payload }`.
 * Taken from openai/codex at commit 77ddaaf11869615f5ac5adcdd829a6bca12fecd8:
 * the line envelope in codex-rs/history/src/rollout_payload.rs (`RolloutItemWire`,
 * `type` in snake_case), the `response_item` payloads in
 * codex-rs/protocol/src/models.rs (`ResponseItem`, `ContentItem`), and the
 * context tags in codex-rs/protocol/src/protocol.rs. OpenAI says the format is
 * not stable (https://learn.chatgpt.com/docs/hooks.md), so anything not listed
 * here, and any line that does not parse, is skipped rather than failing the file.
 * Used: `response_item` messages (user and assistant text) and tool calls
 * (one line with the tool name; arguments and outputs stay out of the page).
 */
const CODEX_CONTEXT_TAGS = [
  "user_instructions", "environment_context", "environments_instructions", "apps_instructions",
  "catalog_apps_instructions", "skills_instructions", "plugins_instructions", "tools",
  "collaboration_mode", "multi_agent_mode", "realtime_conversation", "context_window",
  "context_window_guidance",
  // user-role harness blocks from codex-rs/core/src/context/ (same commit)
  "user_shell_command", "turn_aborted", "subagent_notification", "skill",
  "agent_message_board_notification", "recommended_plugins", "goal_context",
].map(name => `<${name}>`);

/**
 * Harness text with more than a plain tag in front, from `contextual_user_message.rs`,
 * `world_state/additional_context.rs` and `protocol/src/items.rs` (openai/codex at commit
 * cfbdbdcc4a6308425c91e70d30fca332f1bdd530). A `user_goal` is what the person set as the
 * goal, so it stays. The last three are warnings of older versions.
 */
const CODEX_CONTEXT = [
  /^<codex_internal_context source="(?!user_goal")/,
  /^<hook_prompt hook_run_id="/,
  /^<external_([^<>]{1,200})>[^]*<\/external_\1>$/,
  /^Warning: The maximum number of unified exec processes you can keep open is/,
  /^Warning: apply_patch was requested via [^]*Use the apply_patch tool instead of exec_command\.$/,
  /^Warning: Your account was flagged for potentially high-risk cyber activity/,
];

/** Written around an attached file, each as a part of its own; the opening one holds the local path (`protocol/src/models.rs`). */
const CODEX_MEDIA_TAG = /^(?:<(?:image|audio)(?: name=[^\n]*)?>|<\/(?:image|audio)>)$/;

/**
 * Codex also writes other harness text as user messages, such as the AGENTS.md block
 * "# AGENTS.md instructions for <dir>". Only the names listed above are left out: a prompt
 * a person wrapped in their own tags (`<task>…</task>`) is a prompt and stays.
 */
const codexHarnessText = (text: string) => {
  const t = text.trim();
  return t.startsWith("# AGENTS.md instructions") || CODEX_CONTEXT_TAGS.some(tag => t.startsWith(tag))
    || CODEX_CONTEXT.some(pattern => pattern.test(t)) || CODEX_MEDIA_TAG.test(t);
};

/** The text of a user turn on a page without what Codex wrote; the parts of a message are joined by line breaks. */
export function typedInCodex(text: string): string {
  const rest = text.split("\n").filter(line => !CODEX_MEDIA_TAG.test(line.trim())).join("\n");
  return codexHarnessText(rest) || IMAGES_ONLY.test(rest.trim()) ? "" : rest;
}

const CODEX_TOOL_CALLS = new Set([
  "function_call", "custom_tool_call", "tool_search_call", "local_shell_call", "web_search_call", "image_generation_call",
]);

export function renderCodex(lines: Iterable<string>, maxBytes: number): Buffer {
  const page = new SessionPage("codex", maxBytes);
  for (const line of lines) {
    let row: unknown;
    try {
      row = JSON.parse(line);
    } catch {
      continue; // blank, broken or half-written line
    }
    if (!isRecord(row) || row.type !== "response_item" || !isRecord(row.payload)) continue;
    const item = row.payload;
    if (typeof row.timestamp === "string") page.start(row.timestamp);
    if (item.type === "message" && Array.isArray(item.content) && (item.role === "user" || item.role === "assistant")) {
      const kind = item.role === "user" ? "input_text" : "output_text";
      // Codex adds instructions and environment notes as user messages; they are not typed by the user.
      const text = (item.content as unknown[])
        .filter(part => isRecord(part) && part.type === kind && typeof part.text === "string")
        .map(part => (part as { text: string }).text)
        .filter(part => item.role !== "user" || !codexHarnessText(part))
        .join("\n");
      page.append(item.role === "user" ? "User" : "Assistant", text);
      if (item.role === "user") page.images((item.content as unknown[]).filter(part => isRecord(part) && part.type === "input_image").length);
    } else if (typeof item.type === "string" && CODEX_TOOL_CALLS.has(item.type)) {
      page.append("Tool", typeof item.name === "string" && item.name ? item.name : item.type);
    }
  }
  return page.finish();
}
