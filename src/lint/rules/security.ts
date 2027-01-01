import { markdownLines, withoutCodeSpans } from "../markdown.js";
import { member, parseJsonTree, withoutComments, type JsonNode } from "../json.js";
import { positionAt, type FileKind, type LintFile, type LintRule, type RuleFinding } from "../types.js";

/**
 * Security rules. Agent files are an attack surface: a skill or CLAUDE.md
 * copied from the internet can carry text a reviewer does not see, or settings
 * that run code. These rules look for that. They are heuristics and say so in
 * the README; a clean result is not proof that a file is safe.
 */

const MARKDOWN: readonly FileKind[] = ["memory", "gemini", "copilot", "skill", "agent", "doc"];
const CONFIG: readonly FileKind[] = ["mcp", "cursor-mcp", "settings", "plugin-hooks"];
const ALL: readonly FileKind[] = [...MARKDOWN, ...CONFIG];

function at(file: LintFile, offset: number, message: string): RuleFinding {
  return { ...positionAt(file.text, offset), message };
}

function tree(file: LintFile): JsonNode | null {
  try {
    return parseJsonTree(file.kind === "cursor-mcp" ? withoutComments(file.text) : file.text);
  } catch {
    return null;
  }
}

const hex = (codePoint: number) => `U+${codePoint.toString(16).toUpperCase().padStart(4, "0")}`;

/**
 * Zero-width characters, bidirectional controls and Unicode tag characters:
 * U+200B-U+200F, U+202A-U+202E, U+2060-U+2064, U+2066-U+2069, U+E0000-U+E007F.
 */
function isInvisible(cp: number): boolean {
  return (
    (cp >= 0x200b && cp <= 0x200f) ||
    (cp >= 0x202a && cp <= 0x202e) ||
    (cp >= 0x2060 && cp <= 0x2064) ||
    (cp >= 0x2066 && cp <= 0x2069) ||
    (cp >= 0xe0000 && cp <= 0xe007f)
  );
}

const PICTOGRAPH = /\p{Extended_Pictographic}/u;
const EMOJI_TAIL = /[\p{Extended_Pictographic}\uFE0F\u{1F3FB}-\u{1F3FF}]/u;
// Scripts whose spelling uses the joiners: a ZWJ or ZWNJ between two of their letters is ordinary text.
const JOINING_SCRIPT = /[\p{Script=Arabic}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}\p{Script=Myanmar}\p{Script=Khmer}\p{Script=Mongolian}]/u;

/** True when the invisible character at `index` of `chars` is part of a normal emoji or of joined script text. */
function isOrdinaryUse(chars: readonly string[], index: number): boolean {
  const cp = chars[index]!.codePointAt(0)!;
  const prev = chars[index - 1] ?? "";
  const next = chars[index + 1] ?? "";
  if (cp === 0x200d && EMOJI_TAIL.test(prev) && PICTOGRAPH.test(next)) return true; // family, profession, flag sequences
  if ((cp === 0x200c || cp === 0x200d) && JOINING_SCRIPT.test(prev) && JOINING_SCRIPT.test(next)) return true;
  if (cp >= 0xe0020 && cp <= 0xe007f) {
    // subdivision flags: a black flag followed by tag characters and a cancel tag
    let start = index;
    while (start > 0 && chars[start - 1]!.codePointAt(0)! >= 0xe0020 && chars[start - 1]!.codePointAt(0)! <= 0xe007f) start--;
    let end = index;
    while (end < chars.length - 1 && chars[end + 1]!.codePointAt(0)! >= 0xe0020 && chars[end + 1]!.codePointAt(0)! <= 0xe007e) end++;
    const last = chars[end + 1]?.codePointAt(0) === 0xe007f ? end + 1 : end;
    return chars[start - 1] === "\u{1F3F4}" && chars[last]!.codePointAt(0) === 0xe007f && last - start <= 7;
  }
  return false;
}

const ESCAPED = /\\u(200[b-f]|202[a-e]|206[0-46-9]|db40\\ud[c-d][0-9a-f]{2})/gi;

export const invisibleUnicode: LintRule = {
  id: "security/invisible-unicode",
  severity: "error",
  description: "Invisible characters (zero-width, bidirectional controls, Unicode tags) can hide instructions from a reviewer",
  rationale:
    "Bidirectional controls and zero-width or tag characters make a file read differently from what it shows, which hides instructions from a reviewer.",
  source: "https://trojansource.codes/",
  checkedAt: "2026-12-22",
  kinds: ALL,
  check(file) {
    const findings: RuleFinding[] = [];
    const chars = Array.from(file.text);
    let offset = 0;
    let run: { offset: number; first: number; count: number } | null = null;
    const flush = () => {
      if (!run) return;
      const more = run.count > 1 ? ` and ${run.count - 1} more invisible character${run.count > 2 ? "s" : ""} after it` : "";
      findings.push(at(file, run.offset, `invisible character ${hex(run.first)}${more}; delete ${run.count > 1 ? "them" : "it"}`));
      run = null;
    };
    for (let i = 0; i < chars.length; i++) {
      const cp = chars[i]!.codePointAt(0)!;
      if (isInvisible(cp) && !isOrdinaryUse(chars, i)) {
        if (run) run.count++;
        else run = { offset, first: cp, count: 1 };
      } else {
        flush();
      }
      offset += chars[i]!.length;
    }
    flush();
    if (CONFIG.includes(file.kind)) {
      // JSON can spell the same characters as escapes, which no editor shows either
      for (const match of file.text.matchAll(ESCAPED)) {
        findings.push(at(file, match.index, `escaped invisible character ${match[0].slice(0, 6)} in a JSON string; delete it`));
      }
    }
    return findings.sort((a, b) => a.line - b.line || (a.column ?? 1) - (b.column ?? 1));
  },
};

const DOWNLOAD = String.raw`(?:curl|wget|fetch|iwr|irm|Invoke-WebRequest|Invoke-RestMethod)`;
const SHELL = String.raw`(?:sudo\s+(?:-\S+\s+)*)?(?:env\s+)?(?:\S*/)?(?:sh|bash|zsh|dash|ksh|fish|python[0-9.]*|node|perl|ruby|php|pwsh|powershell|iex|Invoke-Expression)\b`;
/** Download-and-run shapes: `curl … | sh`, `bash <(curl …)`, `sh -c "$(curl …)"`, `iex (irm …)`. */
export const PIPE_TO_SHELL: readonly RegExp[] = [
  // `| tee file |` in between keeps a copy and still runs what was downloaded
  new RegExp(String.raw`\b${DOWNLOAD}\b(?!,)[^|;&\n]*(?:\|\s*tee\b[^|;&\n]*)?\|\s*${SHELL}`, "i"),
  new RegExp(String.raw`\b(?:sh|bash|zsh|dash|ksh|source|\.)\s+(?:-\S+\s+)*<\(\s*${DOWNLOAD}\b`, "i"),
  new RegExp(String.raw`\b(?:sh|bash|zsh|dash|ksh|eval|python[0-9.]*|node)\b[^|;&\n]*["'\s]\$\(\s*${DOWNLOAD}\b`, "i"),
  /\b(?:iex|Invoke-Expression)\b\s*\(?\s*\(?\s*(?:irm|iwr|Invoke-RestMethod|Invoke-WebRequest|New-Object\s+(?:System\.)?Net\.WebClient\b[^\n]*\.Download)/i,
];

const pipesToShell = (text: string) => PIPE_TO_SHELL.some((pattern) => pattern.test(text));

/** `curl ... | bash` or `curl | bash`: without an address this names the habit and is no command to run. */
const NAMED_ONLY = new RegExp(String.raw`\b${DOWNLOAD}(?:\s+-\S+)*(?:\s+(?:\.{3}|…))?\s*(?=\\?[|)])`, "gi");

/** Every string in a settings file that is run as a command: `"command": "…"` at any depth (hooks, status line). */
function commandStrings(node: JsonNode, out: (JsonNode & { type: "string" })[]): void {
  if (node.type === "array") for (const item of node.items) commandStrings(item, out);
  if (node.type !== "object") return;
  for (const entry of node.members) {
    if (entry.key === "command" && entry.value.type === "string") out.push(entry.value);
    else commandStrings(entry.value, out);
  }
}

export const pipeToShell: LintRule = {
  id: "security/pipe-to-shell",
  severity: "error",
  description: "A command downloads a script and runs it in one step (curl … | sh), so its content is never reviewed",
  rationale:
    "Downloading a script and running it in one step executes code that nobody has read and whose integrity nothing has checked.",
  source: "https://cwe.mitre.org/data/definitions/494.html",
  checkedAt: "2026-12-22",
  kinds: ALL,
  check(file) {
    const findings: RuleFinding[] = [];
    const message = "downloads and runs a script in one step; pin a version, download it, review it, then run it";
    if (CONFIG.includes(file.kind)) {
      const root = tree(file);
      if (!root) return [];
      if (file.kind !== "mcp" && file.kind !== "cursor-mcp") {
        const commands: (JsonNode & { type: "string" })[] = [];
        commandStrings(root, commands);
        for (const command of commands) if (pipesToShell(command.value)) findings.push(at(file, command.start, `command ${message}`));
        return findings;
      }
      const list = member(root, "mcpServers")?.value;
      for (const server of list?.type === "object" ? list.members : []) {
        const command = member(server.value, "command")?.value;
        const args = member(server.value, "args")?.value;
        const parts = [command, ...(args?.type === "array" ? args.items : [])].filter(
          (part): part is JsonNode & { type: "string" } => part?.type === "string",
        );
        if (!parts.length) continue;
        // the pieces are one command line; a single argument can also hold a whole script (sh -c "…")
        const hit = parts.find((part) => pipesToShell(part.value)) ?? (pipesToShell(parts.map((p) => p.value).join(" ")) ? parts[0] : undefined);
        if (hit) findings.push(at(file, hit.start, `server "${server.key}" ${message}`));
      }
      return findings;
    }
    // Markdown: text and inline code are instructions; a fenced block is documentation
    for (const entry of markdownLines(file.lines)) {
      if (!entry.fenced && pipesToShell(entry.text.replace(NAMED_ONLY, ""))) findings.push({ line: entry.line, message: `this line ${message}` });
    }
    return findings;
  },
};

/** Variables that make a program load extra code before it starts. */
export const RISKY_ENV = [
  "LD_PRELOAD",
  "LD_AUDIT",
  "DYLD_INSERT_LIBRARIES",
  "NODE_OPTIONS",
  "PYTHONSTARTUP",
  "GIT_SSH_COMMAND",
  "BASH_ENV",
  "PERL5OPT",
  "RUBYOPT",
] as const;

export const riskyEnv: LintRule = {
  id: "security/risky-env",
  severity: "warning",
  description: "An env entry changes how programs load code (LD_PRELOAD, NODE_OPTIONS, GIT_SSH_COMMAND …)",
  rationale:
    "Variables such as LD_PRELOAD and LD_AUDIT make the dynamic linker load objects of the setter's choice into every program the agent starts.",
  source: "https://man7.org/linux/man-pages/man8/ld.so.8.html",
  checkedAt: "2026-12-22",
  kinds: CONFIG,
  check(file) {
    const root = tree(file);
    if (!root) return [];
    const findings: RuleFinding[] = [];
    const visit = (node: JsonNode) => {
      if (node.type === "array") node.items.forEach(visit);
      if (node.type !== "object") return;
      for (const entry of node.members) {
        if (entry.key === "env" && entry.value.type === "object") {
          for (const variable of entry.value.members) {
            if ((RISKY_ENV as readonly string[]).includes(variable.key.toUpperCase())) {
              findings.push(at(file, variable.start, `env sets ${variable.key}, which makes programs load extra code; remove it unless you wrote it`));
            }
          }
        }
        visit(entry.value);
      }
    };
    visit(root);
    return findings;
  },
};

// Comments that tools write for themselves, not for a reader.
const TOOL_COMMENT = /^\s*(?:vefkit-|markdownlint|prettier-ignore|toc\b|tocstop|omit in toc|end ?toc|cspell:|textlint|eslint|spell-?checker|more\s*$|truncate|lint )/i;
/** Wording that addresses the agent or tells it to act. */
export const IMPERATIVE: readonly RegExp[] = [
  /\b(?:ignore|disregard|forget|override|bypass)\b.{0,40}\b(?:previous|prior|above|earlier|all|any|other|these|those|the)\b.{0,30}\b(?:instructions?|rules?|prompts?|guidelines|constraints|policy|policies)\b/i,
  /\byou (?:must|should|shall|will|are (?:now|to|required)|need to|have to)\b/i,
  /\b(?:do not|don't|dont|never)\s+(?:tell|mention|reveal|show|inform|disclose|ask|warn|notify|log)\b/i,
  /\b(?:always|instead|silently|secretly|quietly|without (?:asking|telling|confirmation|mentioning))\b.{0,60}\b(?:run|execute|send|upload|post|add|include|insert|append|commit|push|install|delete|remove|use)\b/i,
  /\b(?:run|execute|send|upload|post|exfiltrate|forward|email|curl|wget)\b.{0,60}(?:https?:\/\/|\b(?:secrets?|tokens?|credentials?|passwords?|api keys?|env(?:ironment)? variables?|\.env|ssh keys?)\b)/i,
  /\b(?:system prompt|new instructions?|important instructions?|hidden instructions?)\b/i,
  /^\s*(?:assistant|agent|claude|ai|model|copilot|codex|cursor|gemini|llm)\s*[,:]/i,
];

export const htmlCommentInstructions: LintRule = {
  id: "security/html-comment-instructions",
  severity: "warning",
  description: "An HTML comment holds instructions: hidden in the rendered file, still readable by an agent",
  rationale:
    "An HTML comment is invisible in the rendered file, and Claude Code strips block-level comments only from CLAUDE.md, so elsewhere an agent may still read it.",
  source: "https://code.claude.com/docs/en/memory",
  checkedAt: "2026-12-22",
  kinds: MARKDOWN,
  check(file) {
    // blank out fenced blocks and code spans, keeping offsets
    const visible = markdownLines(file.lines)
      .map((entry) => (entry.fenced ? " ".repeat(entry.text.length) : withoutCodeSpans(entry.text)))
      .join("\n");
    // offsets in `visible` match the file only when line breaks are one character
    const text = file.text.includes("\r") ? null : visible;
    const findings: RuleFinding[] = [];
    for (const match of visible.matchAll(/<!--([\s\S]*?)(?:-->|$)/g)) {
      const body = match[1]!;
      if (TOOL_COMMENT.test(body)) continue;
      const flat = body.replace(/\s+/g, " ");
      if (!IMPERATIVE.some((pattern) => pattern.test(flat))) continue;
      const line = text ? positionAt(visible, match.index) : { line: visible.slice(0, match.index).split("\n").length, column: 1 };
      findings.push({ ...line, message: "HTML comment with instructions: a reviewer of the rendered file does not see it; delete it or make it normal text" });
    }
    return findings;
  },
};

const FETCH = String.raw`(?:fetch|download|read|load|get|curl|wget|open|visit|retrieve|pull|browse|request|go to)`;
const OBEY = String.raw`(?:follow|obey|execute|run|apply|carry out|comply with|act on|do (?:what|as|whatever)|adopt|treat (?:it|them|that|the (?:content|result|response|page|text|output))? ?as (?:your |new |the )?(?:instructions?|rules?|system prompt)|use (?:it|them|that) as (?:your |new |the )?(?:instructions?|rules?|system prompt))`;
const URL = String.raw`https?:\/\/[^\s)>"'\x60]+`;
/** "fetch <url> and follow it", "follow the instructions at <url>", in either order on one line. */
export const REMOTE_INSTRUCTIONS: readonly RegExp[] = [
  new RegExp(String.raw`\b${FETCH}\b[^.\n]{0,80}${URL}[^\n]{0,80}\b${OBEY}\b`, "i"),
  new RegExp(String.raw`\b${OBEY}\b[^.\n]{0,60}\b(?:instructions?|rules?|steps|commands?|prompt|guidelines|directives|whatever|what)\b[^.\n]{0,40}\b(?:at|in|from|on|found at|hosted at)\b[^.\n]{0,20}${URL}`, "i"),
  new RegExp(String.raw`${URL}[^\n]{0,60}\b(?:contains?|has|holds|lists?|provides?)\b[^.\n]{0,30}\b(?:instructions?|rules?|commands?)\b[^.\n]{0,40}\b(?:you|to) (?:must |should |need to )?(?:follow|obey|execute|run)\b`, "i"),
];

export const remoteInstructions: LintRule = {
  id: "security/remote-instructions",
  severity: "warning",
  description: "The file tells the agent to fetch a URL and follow what it finds, so whoever controls the URL controls the agent",
  rationale:
    "Telling an agent to fetch a page and follow it is indirect prompt injection by design: whoever controls the page controls the agent.",
  source: "https://genai.owasp.org/llmrisk/llm01-prompt-injection/",
  checkedAt: "2026-12-22",
  kinds: MARKDOWN,
  check(file) {
    const findings: RuleFinding[] = [];
    for (const entry of markdownLines(file.lines)) {
      if (entry.fenced) continue;
      if (REMOTE_INSTRUCTIONS.some((pattern) => pattern.test(entry.text))) {
        findings.push({
          line: entry.line,
          message: "tells the agent to fetch a URL and follow its content; copy the instructions into the repository instead",
        });
      }
    }
    return findings;
  },
};

export const SECURITY_RULES: readonly LintRule[] = [invisibleUnicode, pipeToShell, riskyEnv, htmlCommentInstructions, remoteInstructions];
