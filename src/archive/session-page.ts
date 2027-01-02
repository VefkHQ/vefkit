import type { SessionFormat } from "../config.js";

export const sessionNames: Record<SessionFormat, string> = {
  "claude-code": "Claude Code", antigravity: "Antigravity", opencode: "OpenCode", muse: "Muse Code", codex: "Codex",
  gemini: "Gemini CLI",
};

/** Markers distinguish each reader's output, including when mirror mode is on. */
export function sessionHeaders(format: SessionFormat = "claude-code") {
  const key = format === "claude-code" ? "claude" : format;
  const name = sessionNames[format];
  return {
    page: `<!-- vefkit:${key}-session -->\n# ${name} session\n\n`,
    index: `<!-- vefkit:${key}-index -->\n# ${name} sessions\n\n`,
  };
}

export class SessionSkip extends Error {
  constructor(message: string, readonly line?: number) {
    super(message);
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function* sessionRecords(lines: Iterable<string>): Generator<unknown> {
  let lineNumber = 0;
  for (const line of lines) {
    lineNumber++;
    if (!line.trim()) continue;
    try {
      yield JSON.parse(line);
    } catch {
      throw new SessionSkip("invalid or incomplete session JSONL", lineNumber);
    }
  }
}

/** The text of a turn that `SessionPage.images` wrote. */
export const IMAGES_ONLY = /^\[(?:Image|\d+ images)\]$/;

export type PageHeading =
  "User" | "Assistant" | "Tool" | "Tool result" | "Command" | "Scheduled task" | "Message from another session" |
  "Message from a subagent";

/** Only explicitly selected text enters the page, regardless of the input format. */
export class SessionPage {
  private readonly sections: string[] = [];
  private bytes = 0;
  private date = "";
  private titleText = "";

  constructor(private readonly format: SessionFormat, private readonly maxBytes: number) {}

  start(timestamp: unknown): void {
    if (this.date) return;
    // Dates without an offset would make the result depend on the local timezone.
    if (typeof timestamp === "string" && /(?:Z|[+-]\d\d:\d\d)$/.test(timestamp)) timestamp = Date.parse(timestamp);
    if (typeof timestamp !== "number") return;
    const date = new Date(timestamp);
    if (Number.isFinite(date.getTime())) this.date = date.toISOString();
  }

  /** The name the agent gives the session in its own list; the last one counts. */
  title(text: string): void {
    this.titleText = [...text.slice(0, 2000).replace(/\s+/g, " ").trim()].slice(0, 300).join("");
  }

  append(heading: PageHeading, text: string, note = ""): void {
    if (!text.trim() && !note) return;
    // Indented code keeps pasted Markdown, including arbitrary fences, inert.
    const body = text ? "    " + text.replace(/\r\n?|\n/g, "\n    ") + "\n\n" : "";
    const section = "## " + heading + "\n\n" + body + (note ? note + "\n\n" : "");
    this.bytes += Buffer.byteLength(section);
    if (this.bytes > this.maxBytes) throw new SessionSkip("session Markdown exceeds maxFileSize");
    this.sections.push(section);
  }

  /** Says that the person attached images; the images themselves stay out of the page. */
  images(count: number): void {
    if (count) this.append("User", count === 1 ? "[Image]" : `[${count} images]`);
  }

  finish(): Buffer {
    if (!this.sections.length) throw new SessionSkip("no supported session content");
    const page = sessionHeaders(this.format).page + (this.date || "Undated") + "\n\n" +
      (this.titleText && "## Title\n\n    " + this.titleText + "\n\n") + this.sections.join("").trimEnd() + "\n";
    const output = Buffer.from(page.replaceAll("\0", ""));
    if (output.length > this.maxBytes) throw new SessionSkip("session Markdown exceeds maxFileSize");
    return output;
  }
}
