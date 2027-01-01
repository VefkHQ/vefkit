/** Count only Markdown that passed the reader's filters. Each candidate has
 * one outcome. Retention and rewrites are additional facts about that outcome. */
export interface SessionCoverage {
  candidates: number;
  withReplies: number;
  promptOnly: number;
  withoutPrompt: number;
  skipped: number;
  skipReasons: Record<string, number>;
  partial: number;
  retained: number;
  rewritten: string[];
}

export function sessionCoverage(candidates: number): SessionCoverage {
  return {
    candidates, withReplies: 0, promptOnly: 0, withoutPrompt: 0,
    skipped: 0, skipReasons: {}, partial: 0, retained: 0, rewritten: [],
  };
}

// SessionPage indents every line of user-supplied text. Only unindented
// headings can start a turn. Keep generated notes separate from the conversation.
function* turns(page: Buffer) {
  const text = page.toString("utf8").replaceAll("\r\n", "\n");
  let omittedRequest = false;
  let start = text.indexOf("\n## ");
  while (start !== -1) {
    const end = text.indexOf("\n## ", start + 1);
    const section = text.slice(start + 1, end === -1 ? undefined : end);
    start = end;
    // the prompt of a scheduled task starts a session the way a typed one does
    const user = section.startsWith("## User\n\n") || section.startsWith("## Scheduled task\n\n");
    if (!user && !section.startsWith("## Assistant\n\n")) continue;
    const note = section.search(/\n\n\S/);
    const body = (note === -1 ? section : section.slice(0, note)).trimEnd();
    const message = body.includes("\n") ? body : "";
    // The same answer can have a different context after an omitted request.
    if (user) omittedRequest = !message;
    yield { user, noted: note !== -1, message, omittedRequest };
  }
}

/** What a person typed, out of the text of a user turn; "" when the agent wrote all of it. */
export type TypedText = (text: string) => string;

/**
 * The part of a turn that is compared. Earlier versions showed text that the agent
 * wrote as typed by the user; a page without it has not lost a message.
 */
function compared({ user, message }: { user: boolean; message: string }, typed: TypedText): string {
  if (message === "## Assistant\n\n    No response requested.") return "";
  if (!user) return message;
  if (message.startsWith("## Scheduled task\n")) return "";
  const text = typed(message.slice(message.indexOf("\n\n") + 2).replace(/^ {4}/gm, "")).trim();
  return text && "## User\n\n" + text;
}

function* messages(page: Buffer, typed: TypedText) {
  for (const turn of turns(page)) {
    const message = compared(turn, typed);
    if (message) yield { message, omittedRequest: turn.omittedRequest };
  }
}

/** Compaction can remove early turns even as a file grows. Compare the old
 * conversation against the new prefix without storing a second message list. */
export function recordSession(
  coverage: SessionCoverage, rel: string, page: Buffer, previous?: Buffer, typed: TypedText = (text) => text,
): void {
  const prior = previous && messages(previous, typed);
  let comparing = !!prior;
  let changed = false;
  let prompt = false;
  let reply = false;
  let partial = false;
  for (const { user, noted, message, omittedRequest } of turns(page)) {
    if (noted) partial = true;
    if (!message) continue;
    if (user) prompt = true;
    else if (prompt && !omittedRequest) reply = true;
    const now = prior && comparing ? compared({ user, message }, typed) : "";
    if (prior && now) {
      const old = prior.next();
      if (old.done) comparing = false;
      else if (old.value.message !== now || old.value.omittedRequest !== omittedRequest) {
        changed = true;
        comparing = false;
      }
    }
    if (reply && partial && !comparing) break;
  }
  if (changed || (prior && comparing && !prior.next().done)) coverage.rewritten.push(rel);
  if (partial) coverage.partial++;
  if (reply) coverage.withReplies++;
  else if (prompt) coverage.promptOnly++;
  else coverage.withoutPrompt++;
}
