import { existsSync, lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import { createExcludeMatcher, NOISE_EXCLUDES } from "../archive/exclude.js";
import { decodeText } from "../archive/secrets.js";
import { walkSource, type SkippedEntry } from "../archive/sync.js";
import type { FileKind, LintFile } from "./types.js";

/** An agent file is configuration, not data: anything larger is skipped and reported. */
export const MAX_LINT_FILE_BYTES = 1024 * 1024;

const MEMORY_NAMES = new Set(["CLAUDE.md", "CLAUDE.local.md", "AGENTS.md"]);
const SETTINGS_NAMES = new Set(["settings.json", "settings.local.json"]);

/** `.github/copilot-instructions.md`, or `NAME.instructions.md` within or below `.github/instructions`. */
function isCopilotInstructions(segments: readonly string[], name: string): boolean {
  const github = segments.lastIndexOf(".github");
  if (github < 0) return false;
  if (github === segments.length - 2) return name === "copilot-instructions.md";
  return segments[github + 1] === "instructions" && /.\.instructions\.md$/.test(name);
}

/** The kind of an agent file from its `/`-separated path, or null when lint does not check it. */
export function classify(rel: string): FileKind | null {
  const segments = rel.split("/");
  const name = segments[segments.length - 1]!;
  if (name === ".mcp.json") return "mcp";
  if (name === "mcp.json" && segments[segments.length - 2] === ".cursor") return "cursor-mcp";
  if (name === "SKILL.md") return "skill";
  if (MEMORY_NAMES.has(name)) return "memory";
  if (name === "GEMINI.md") return "gemini";
  if (isCopilotInstructions(segments, name)) return "copilot";
  const claude = segments.lastIndexOf(".claude");
  if (claude < 0 || claude === segments.length - 1) return null;
  if (claude === segments.length - 2 && SETTINGS_NAMES.has(name)) return "settings";
  if (!name.toLowerCase().endsWith(".md")) return null;
  return segments[claude + 1] === "agents" && claude + 1 < segments.length - 1 ? "agent" : "doc";
}

/**
 * `hooks/hooks.json` of a Claude Code plugin. Cursor and Gemini extensions use
 * the same file name for another format, so the plugin manifest must be there.
 */
function isPluginHooks(abs: string): boolean {
  const folder = path.dirname(abs);
  return (
    path.basename(abs) === "hooks.json" &&
    path.basename(folder) === "hooks" &&
    existsSync(path.join(path.dirname(folder), ".claude-plugin", "plugin.json"))
  );
}

export interface Discovery {
  files: LintFile[];
  /** files that look like agent files but were not read, with the reason */
  skipped: { rel: string; reason: string }[];
}

function load(abs: string, rel: string, kind: FileKind, out: Discovery): void {
  let buf: Buffer;
  try {
    if (lstatSync(abs).size > MAX_LINT_FILE_BYTES) {
      out.skipped.push({ rel, reason: "larger than 1 MB" });
      return;
    }
    buf = readFileSync(abs);
  } catch (err) {
    out.skipped.push({ rel, reason: (err as NodeJS.ErrnoException).code ?? "cannot be read" });
    return;
  }
  const text = decodeText(buf);
  if (text === null) {
    out.skipped.push({ rel, reason: "binary" });
    return;
  }
  out.files.push({ abs, rel, kind, bytes: buf.length, text, lines: text.split(/\r\n|\r|\n/) });
}

const posix = (p: string) => p.split(path.sep).join("/");

/**
 * Finds the agent files below each path. A folder is walked with the noise
 * excludes (`.git`, `node_modules`, build output) and without following
 * symlinks; a file named directly must be one of the known agent files.
 * Returned paths are relative to `cwd` when they are inside it.
 */
export function discover(paths: readonly string[], cwd: string): Discovery {
  const out: Discovery = { files: [], skipped: [] };
  const seen = new Set<string>();
  const display = (abs: string) => {
    const rel = path.relative(cwd, abs);
    return posix(rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel : abs);
  };
  const add = (abs: string, kind: FileKind) => {
    if (seen.has(abs)) return;
    seen.add(abs);
    load(abs, display(abs), kind, out);
  };
  const matcher = createExcludeMatcher([], NOISE_EXCLUDES);
  for (const given of paths) {
    const abs = path.resolve(cwd, given);
    const stat = lstatSync(abs, { throwIfNoEntry: false });
    if (!stat) throw new Error(`path does not exist: ${given}`);
    if (stat.isSymbolicLink()) {
      out.skipped.push({ rel: display(abs), reason: "symlink" });
      continue;
    }
    if (stat.isFile()) {
      // Classify with the parent folders too, so `.claude/settings.json` given by name is recognised.
      const kind = classify(posix(abs)) ?? (isPluginHooks(abs) ? "plugin-hooks" : null);
      if (!kind) throw new Error(`not an agent file vefkit lint knows: ${given}`);
      add(abs, kind);
      continue;
    }
    const walked: SkippedEntry[] = [];
    walkSource(
      abs,
      matcher,
      Infinity,
      (rel, file) => {
        const kind = classify(rel) ?? classify(posix(path.join(abs, rel))) ?? (isPluginHooks(file) ? "plugin-hooks" : null);
        if (kind) add(file, kind);
      },
      walked,
      () => {},
    );
  }
  out.files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return out;
}
