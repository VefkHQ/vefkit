import { lstatSync, opendirSync } from "node:fs";
import path from "node:path";
import { expandHome } from "./config.js";

export interface SessionLocation {
  name: string;
  location: string;
  status: "found" | "no match" | "cannot check" | "in memory";
}

/**
 * Only the fixed layouts below use a single * per component or a date field.
 * A home or override is always literal. Stop at the first regular file and
 * never open it, list the whole home or descend into a session's artifacts.
 */
function matches(dir: string, parts: string[]): boolean {
  const [part, ...rest] = parts;
  if (part === undefined) return lstatSync(dir, { throwIfNoEntry: false })?.isFile() ?? false;
  if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return false;
  const star = part.indexOf("*");
  const date = part === "YYYY" || part === "MM" || part === "DD";
  if (star < 0 && !date) return matches(path.join(dir, part), rest);

  const accepts = date
    ? (name: string) => name.length === part.length && /^\d+$/.test(name)
    : (name: string) => name.startsWith(part.slice(0, star)) && name.endsWith(part.slice(star + 1));
  const entries = opendirSync(dir);
  try {
    for (let entry = entries.readSync(); entry; entry = entries.readSync()) {
      if (!accepts(entry.name)) continue;
      if (!rest.length && entry.isFile()) return true;
      if (rest.length && entry.isDirectory() && matches(path.join(dir, entry.name), rest)) return true;
    }
    return false;
  } finally {
    entries.closeSync();
  }
}

/** Pass an empty environment for a mounted home. Its owner's overrides are unknown. */
export function sessionLocations(home: string, env: NodeJS.ProcessEnv): SessionLocation[] {
  const results: SessionLocation[] = [];
  function check(name: string, root: string, layout = "") {
    const parts = layout ? layout.split("/") : [];
    const location = path.join(root, ...parts);
    try {
      if (path.isAbsolute(root)) {
        results.push({ name, location, status: matches(root, parts) ? "found" : "no match" });
        return;
      }
    } catch {
      // An inaccessible store must not hide the other tools or print a session id.
    }
    results.push({ name, location, status: "cannot check" });
  }

  // https://antigravity.google/docs/hooks/ (transcriptPath)
  const transcript = "brain/*/.system_generated/logs/transcript.jsonl";
  check("Antigravity CLI (agy)", home, ".gemini/antigravity-cli/" + transcript);
  check("Antigravity app", home, ".gemini/antigravity/" + transcript);
  check("Antigravity IDE", home, ".gemini/antigravity-ide/" + transcript);

  // https://opencode.ai/docs/cli/ (debug paths db)
  const data = env.XDG_DATA_HOME || home;
  const prefix = env.XDG_DATA_HOME ? "" : ".local/share/";
  const db = env.OPENCODE_DB;
  if (db === ":memory:") {
    results.push({ name: "OpenCode", location: db, status: "in memory" });
  } else if (db !== undefined) {
    // Treat even a name containing "*" as a literal path.
    check("OpenCode", path.isAbsolute(db) ? db : path.join(data, prefix, "opencode", db));
  } else {
    check("OpenCode", data, prefix + "opencode/opencode.db");
  }

  // https://dev.meta.ai/docs/cookbook/deterministic-replay
  check("Muse Code", data, prefix + "muse/sessions/YYYY/MM/DD/*/session.jsonl");

  // https://code.claude.com/docs/en/claude-directory
  // https://developers.openai.com/codex/config-advanced/
  const claude = expandHome(env.CLAUDE_CONFIG_DIR || "~/.claude", home);
  const codex = expandHome(env.CODEX_HOME || "~/.codex", home);
  check("Claude Code", claude, "projects/*/*.jsonl");
  for (const ext of [".jsonl", ".jsonl.zst"]) check("Codex", codex, "sessions/YYYY/MM/DD/rollout-*" + ext);
  for (const ext of [".jsonl", ".jsonl.zst"]) check("Codex archived", codex, "archived_sessions/rollout-*" + ext);

  // https://forum.cursor.com/t/158566/7 and https://geminicli.com/docs/cli/session-management/
  check("Cursor", home, ".cursor/projects/*/agent-transcripts/*/*.jsonl");
  const gemini = env.GEMINI_CLI_HOME || home;
  check("Gemini CLI", gemini, ".gemini/tmp/*/chats/session-*.jsonl");
  check("Gemini CLI", gemini, ".gemini/tmp/*/chats/session-*.json");
  // what is there first: a list of tools you do not use must not hide it
  return [...results.filter((r) => r.status === "found"), ...results.filter((r) => r.status !== "found")];
}
