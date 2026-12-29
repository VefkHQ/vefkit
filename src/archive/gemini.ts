import { isRecord, SessionPage, SessionSkip } from "./session-page.js";

/**
 * Gemini CLI session: `<project>/chats/session-*.jsonl`, one record per line.
 * Taken from google-gemini/gemini-cli at commit 65067659da4db7a7f354379b7aa118b3cf2b749a,
 * packages/core/src/services/chatRecordingService.ts (`createJsonlRecordAccumulator`)
 * and chatRecordingTypes.ts. Later records change earlier ones, so the page is
 * the result of replaying them in order. An older session is one `.json`
 * document with a `messages` array; it goes through the same replay.
 */
type Message = Record<string, unknown> & { id: string };

const isMessage = (value: unknown): value is Message => isRecord(value) && typeof value.id === "string";

/** Text of a PartListUnion. Thoughts, tool calls, tool results and media have no place on the page. */
function textParts(content: unknown): string[] {
  return (Array.isArray(content) ? content as unknown[] : [content]).flatMap(part => {
    if (typeof part === "string") return [part];
    return isRecord(part) && typeof part.text === "string" && !part.thought ? [part.text] : [];
  });
}

// Parts that Gemini CLI adds to the user's side of the conversation: environmentContext.ts and client.ts.
const INJECTED = [
  "<session_context>", "<hook_context>",
  "Here is the user's editor context as a JSON object. This is for your information only.",
  "Here is a summary of changes in the user's editor context, in JSON format. This is for your information only.",
];
// The files named with @path follow the prompt after this line: utils/constants.ts.
const FILE_CONTENTS = "--- Content from referenced files ---";
// The two messages that replace a compressed history: chatCompressionService.ts.
const SUMMARY = /<state_snapshot>[\s\S]*<\/state_snapshot>\s*$/;
const SUMMARY_REPLY = "Got it. Thanks for the additional context!";

const isSummary = (message: Message) => message.type === "user" && SUMMARY.test(textParts(message.content).join(""));

/** The part of a message that belongs on the page, or "" for none. */
function visibleText(message: Message, content = message.displayContent ?? message.content): string {
  if (message.type === "gemini") {
    const text = textParts(message.content).join("");
    return text === SUMMARY_REPLY ? "" : text;
  }
  if (message.type !== "user" || isSummary(message)) return "";
  const text = textParts(content).filter(part => !INJECTED.some(start => part.trimStart().startsWith(start))).join("");
  const files = text.indexOf(FILE_CONTENTS);
  return (files < 0 ? text : text.slice(0, files)).trimEnd();
}

class Replay {
  messages = new Map<string, Message>();
  metadata: Record<string, unknown> = {};
  /** a summary was written and the history it replaces is not removed yet */
  private compressed = false;

  apply(record: unknown): void {
    if (!isRecord(record)) return;
    if (typeof record.$rewindTo === "string") this.rewind(record.$rewindTo);
    else if (isRecord(record.$patch)) this.patch(record.$patch);
    else if (isMessage(record)) this.add(record);
    else if (isRecord(record.$set)) {
      if (Array.isArray(record.$set.messages)) this.messages.clear();
      this.describe(record.$set);
    } else if (typeof record.sessionId === "string") this.describe(record);
  }

  private describe(data: Record<string, unknown>): void {
    const { messages, ...metadata } = data;
    Object.assign(this.metadata, metadata);
    if (Array.isArray(messages)) (messages as unknown[]).filter(isMessage).forEach(message => this.add(message));
  }

  private add(message: Message): void {
    if (isSummary(message)) this.compressed = true;
    this.messages.set(message.id, message);
  }

  private rewind(id: string): void {
    // Gemini CLI drops the whole history when it does not know the message.
    const ids = [...this.messages.keys()];
    for (const removed of ids.slice(Math.max(ids.indexOf(id), 0))) this.messages.delete(removed);
  }

  private patch(patch: Record<string, unknown>): void {
    const updates = Array.isArray(patch.updates) ? patch.updates as unknown[] : [];
    for (const update of [patch, ...updates]) {
      if (!isMessage(update) || update.content === undefined) continue;
      const message = this.messages.get(update.id);
      if (message) this.messages.set(update.id, { ...message, content: update.content });
    }
    if (Array.isArray(patch.removeIds)) {
      const removed = (patch.removeIds as unknown[]).filter(id => typeof id === "string" && this.messages.has(id)) as string[];
      if (this.compressed) this.keepCompressed(new Set(removed));
      else for (const id of removed) this.messages.delete(id);
      this.compressed = false;
    }
    if (Array.isArray(patch.orderIds)) {
      for (const id of new Set(patch.orderIds as unknown[])) {
        const message = typeof id === "string" ? this.messages.get(id) : undefined;
        if (!message) continue;
        this.messages.delete(message.id);
        this.messages.set(message.id, message);
      }
    }
  }

  /**
   * `/compress` replaces the history with a summary to save tokens; the person
   * did not take the conversation back, so it stays on the page. Gemini CLI
   * writes the newest messages again under new ids. The copies win, because
   * later records use their ids, and the originals they repeat go.
   */
  private keepCompressed(removed: Set<string>): void {
    const all = [...this.messages.values()];
    const shown = (messages: Message[], inside: boolean) =>
      messages.filter(message => removed.has(message.id) === inside && visibleText(message, message.content));
    // Everything written after the newest summary is a copy; what an earlier /compress kept is not.
    const copies = shown(all.slice(all.map(isSummary).lastIndexOf(true)), false);
    const originals = shown(all, true).slice(-copies.length);
    const same = copies.length > 0 && copies.length === originals.length && copies.every((copy, i) =>
      copy.type === originals[i]!.type && visibleText(copy, copy.content) === visibleText(originals[i]!, originals[i]!.content));
    if (!same) return;
    copies.forEach((copy, i) => {
      const { id, displayContent } = originals[i]!;
      this.messages.delete(id);
      if (displayContent !== undefined) this.messages.set(copy.id, { ...copy, displayContent });
    });
  }
}

export function renderGemini(records: Iterable<unknown>, maxBytes: number): Buffer {
  const replay = new Replay();
  for (const record of records) replay.apply(record);
  const { sessionId, kind, startTime } = replay.metadata;
  if (typeof sessionId !== "string") throw new SessionSkip("expected a Gemini CLI session");
  if (kind === "subagent") throw new SessionSkip("Gemini CLI subagent session");
  const page = new SessionPage("gemini", maxBytes);
  page.start(startTime);
  for (const message of replay.messages.values()) {
    const text = visibleText(message);
    if (!text.trim()) continue;
    page.start(message.timestamp);
    page.append(message.type === "user" ? "User" : "Assistant", text);
  }
  return page.finish();
}
