import { lstatSync } from "node:fs";
import path from "node:path";
import { expandHome } from "./config.js";

export interface OpenSessionFolder {
  /** the tool whose sessions are in the folder */
  name: string;
  folder: string;
  /** who besides the owner can get in: "group", "others" or both */
  open: ("group" | "others")[];
}

const CLASSES = [
  { who: "group", read: 0o040, enter: 0o010 },
  { who: "others", read: 0o004, enter: 0o001 },
] as const;

/**
 * Session folders of Claude Code, Codex and Gemini CLI that someone other than
 * their owner can list or enter. Reads the mode bits of each folder and of the
 * folders above it up to `home`; opens nothing and changes nothing. A class
 * of users counts only when every folder on the way lets it through, so a
 * `~/.claude` that is already private makes what is inside it private too.
 * Nothing is reported on Windows (no mode bits), for a folder that does not
 * exist, or for a symlink.
 */
export function openSessionFolders(home: string, env: NodeJS.ProcessEnv, platform: string = process.platform): OpenSessionFolder[] {
  if (platform === "win32") return [];
  const stores = [
    { name: "Claude Code", folder: path.join(expandHome(env.CLAUDE_CONFIG_DIR || "~/.claude", home), "projects") },
    { name: "Codex", folder: path.join(expandHome(env.CODEX_HOME || "~/.codex", home), "sessions") },
    { name: "Gemini CLI", folder: path.join(expandHome(env.GEMINI_CLI_HOME || "~", home), ".gemini", "tmp") },
  ];
  const found: OpenSessionFolder[] = [];
  for (const { name, folder } of stores) {
    if (!path.isAbsolute(folder)) continue;
    let own;
    try {
      own = lstatSync(folder, { throwIfNoEntry: false });
    } catch {
      continue;
    }
    if (!own?.isDirectory()) continue;
    // the folders above, as far as home: without the search bit on each of them nobody gets this far
    const above: number[] = [];
    const inside = path.relative(home, folder);
    if (inside && !inside.startsWith("..") && !path.isAbsolute(inside)) {
      for (let dir = path.dirname(folder); ; dir = path.dirname(dir)) {
        const mode = lstatSync(dir, { throwIfNoEntry: false })?.mode;
        if (mode !== undefined) above.push(mode);
        if (dir === home || dir === path.dirname(dir)) break;
      }
    }
    const open = CLASSES.filter((c) => (own.mode & (c.read | c.enter)) !== 0 && above.every((mode) => (mode & c.enter) !== 0)).map((c) => c.who);
    if (open.length) found.push({ name, folder, open });
  }
  return found;
}
