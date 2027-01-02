import type { SessionFormat } from "../config.js";
import { renderSession, sessionLines } from "./claude.js";
import { renderGemini } from "./gemini.js";
import { maskSecrets, type SecretRule } from "./secrets.js";
import { sessionRecords, SessionSkip } from "./session-page.js";
import { readExport, renderAntigravity, renderCodex, renderMuse, renderOpenCode } from "./transcripts.js";

/** Everything needed to turn one session file into a page, in a form that can be sent to a thread. */
export interface PageTask {
  file: string;
  size: number;
  format: SessionFormat;
  maxBytes: number;
  toolResultLines?: number;
  /** replace what the secret scan finds (`onSecret: "redact"`) */
  redact: boolean;
  decodeDepth?: number;
}

export type PageResult =
  /** `masked` counts the replaced values by rule; empty when there were none */
  | { content: Uint8Array; masked: Record<string, number> }
  | { skip: string; line?: number };

function render({ file, size, format, maxBytes, toolResultLines }: PageTask): Buffer {
  switch (format) {
    case "opencode": return renderOpenCode(readExport(file, size), maxBytes);
    case "muse": return renderMuse(readExport(file, size), maxBytes);
    case "antigravity": return renderAntigravity(sessionLines(file), maxBytes);
    case "codex": return renderCodex(sessionLines(file), maxBytes);
    case "gemini":
      return renderGemini(file.endsWith(".json") ? [readExport(file, size)] : sessionRecords(sessionLines(file)), maxBytes);
    default: return renderSession(sessionLines(file), maxBytes, toolResultLines);
  }
}

/** Reads one session. A session that cannot be converted is a result; a file that cannot be read throws. */
export function renderPage(task: PageTask, rules?: readonly SecretRule[]): PageResult {
  let content: Buffer;
  try {
    content = render(task);
  } catch (err) {
    if (!(err instanceof SessionSkip)) throw err;
    return { skip: err.message, ...(err.line !== undefined && { line: err.line }) };
  }
  if (!task.redact) return { content, masked: {} };
  const { text, masked } = maskSecrets(content.toString("utf8"), rules, task.decodeDepth);
  return Object.keys(masked).length ? { content: Buffer.from(text), masked } : { content, masked };
}
