import path from "node:path";

/**
 * Source presets: a name instead of a `from` path, for tools whose session
 * folder is documented and whose sessions vefkit can read.
 *
 * A preset is added only when both hold. Cursor keeps sessions as raw
 * `.jsonl` transcripts that vefkit has no reader for yet, so a preset for it
 * would archive nothing; `vefkit doctor --sessions` shows where they are.
 */
export interface Preset {
  /** the folder to archive, absolute */
  from: string;
  sessionFormat: "claude-code" | "codex" | "gemini";
  /** where the folder came from, for messages: an environment variable or the default */
  origin: string;
}

export const PRESET_NAMES = ["claude-code", "codex", "gemini"] as const;
export type PresetName = (typeof PRESET_NAMES)[number];

export class PresetError extends Error {}

/**
 * The value of an environment variable that names a folder. An empty value
 * counts as unset. `~` is expanded. A relative value is refused: it would
 * depend on the folder vefkit happens to run in.
 */
export function folderFromEnv(name: string, env: NodeJS.ProcessEnv, home: string): string | undefined {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return undefined;
  const value = raw === "~" ? home : raw.startsWith("~/") || raw.startsWith("~\\") ? path.join(home, raw.slice(2)) : raw;
  if (!path.isAbsolute(value)) {
    throw new PresetError(`${name} is "${raw}", a relative path; set it to an absolute path or unset it`);
  }
  return path.normalize(value);
}

/** Resolves a preset name to its folder on this machine. */
export function resolvePreset(name: PresetName, home: string, env: NodeJS.ProcessEnv): Preset {
  if (name === "codex") {
    // Codex writes sessions/YYYY/MM/DD/rollout-*.jsonl under CODEX_HOME, default ~/.codex:
    // https://learn.chatgpt.com/docs/config-file/environment-variables
    const configured = folderFromEnv("CODEX_HOME", env, home);
    return {
      from: path.join(configured ?? path.join(home, ".codex"), "sessions"),
      sessionFormat: "codex",
      origin: configured ? "CODEX_HOME" : "default folder",
    };
  }
  if (name === "gemini") {
    // Gemini CLI writes tmp/<project>/chats/session-*.jsonl in a .gemini folder, and
    // GEMINI_CLI_HOME names the parent of that folder, not the folder itself:
    // https://geminicli.com/docs/cli/session-management/
    // https://geminicli.com/docs/reference/configuration/
    const configured = folderFromEnv("GEMINI_CLI_HOME", env, home);
    return {
      from: path.join(configured ?? home, ".gemini", "tmp"),
      sessionFormat: "gemini",
      origin: configured ? "GEMINI_CLI_HOME" : "default folder",
    };
  }
  // Claude Code keeps one folder per project under <config dir>/projects, and
  // CLAUDE_CONFIG_DIR moves the config dir: https://code.claude.com/docs/en/claude-directory
  const configured = folderFromEnv("CLAUDE_CONFIG_DIR", env, home);
  return {
    from: path.join(configured ?? path.join(home, ".claude"), "projects"),
    sessionFormat: "claude-code",
    origin: configured ? "CLAUDE_CONFIG_DIR" : "default folder",
  };
}
