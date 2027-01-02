import { realpathSync } from "node:fs";
import path from "node:path";
import { redactText } from "../../archive/secrets.js";
import { closest } from "../../closest.js";
import { describe, JsonSyntaxError, member, parseJsonTree, type JsonNode } from "../json.js";
import type { LintFile, LintRule, RuleContext, RuleFinding } from "../types.js";
import { at, tree } from "./mcp.js";

/**
 * Rules for the `hooks` and `permissions` of `.claude/settings.json` and `settings.local.json`.
 *
 * The event names, the hook types and their fields follow the Claude Code hooks
 * reference: https://code.claude.com/docs/en/hooks, and the permission rules
 * https://code.claude.com/docs/en/permissions. No command is ever run, and none
 * is printed in full, because it can hold a credential.
 */

/** True for the home folder, also when HOME or the working folder goes through a symlink. */
function isHome(folder: string, ctx: RuleContext): boolean {
  const home = ctx.env.HOME ?? ctx.env.USERPROFILE;
  if (!home) return false;
  if (path.resolve(home) === folder) return true;
  try {
    return realpathSync(home) === realpathSync(folder);
  } catch {
    return false;
  }
}

const SETTINGS = ["settings"] as const;
/** Files with a `hooks` object: the settings, and the hooks file of a plugin. */
const HOOKS = ["settings", "plugin-hooks"] as const;
const SOURCE = "https://code.claude.com/docs/en/hooks";
const CHECKED_AT = "2027-01-02";

export const HOOK_EVENTS = [
  "SessionStart", "Setup", "InstructionsLoaded", "UserPromptSubmit", "UserPromptExpansion",
  "PreSkillShellCommand", "MessageDisplay", "PreToolUse", "PermissionRequest", "PostToolUse",
  "PostToolUseFailure", "PostToolBatch", "PermissionDenied", "Notification", "SubagentStart",
  "SubagentStop", "TaskCreated", "TaskCompleted", "Stop", "StopFailure", "Interrupt", "TeammateIdle",
  "ConfigChange", "CwdChanged", "DirectoryAdded", "FileChanged", "WorktreeCreate", "WorktreeRemove",
  "PreCompact", "PostCompact", "PreModelSwitch", "PostModelSwitch", "SessionEnd", "Elicitation",
  "ElicitationResult",
] as const;

/** The required fields of each hook type; all of them are strings. */
export const HOOK_TYPES: Readonly<Record<string, readonly string[]>> = {
  command: ["command"],
  http: ["url"],
  mcp_tool: ["server", "tool"],
  prompt: ["prompt"],
  agent: ["prompt"],
};

/** What a hook's `onFailure` may say. */
const ON_FAILURE: readonly string[] = ["continue", "block"];

type ObjectNode = JsonNode & { type: "object" };

const letters = (name: string) => name.replace(/[^A-Za-z]/g, "").toLowerCase();

/**
 * The documented name that `name` is a misspelling of. At most two edits: a new
 * event such as "PreToolBatch" is three away from "PostToolBatch", and is not a typo.
 */
function misspelled(name: string, known: readonly string[]): string | undefined {
  return known.find((k) => letters(k) === letters(name)) ?? closest(name, known, 2);
}

/** A finding for a name that is not documented: an error only when it is close to one that is. */
function unknownName(file: LintFile, offset: number, what: string, name: string, known: readonly string[], effect: string): RuleFinding {
  const meant = misspelled(name, known);
  if (meant) return at(file, offset, `unknown ${what} "${redactText(name)}", so ${effect}; did you mean "${meant}"?`);
  return { ...at(file, offset, `${what} "${redactText(name)}" is not in the Claude Code documentation as checked on ${CHECKED_AT}; if it is not newer than that, ${effect}`), atMost: "warning" };
}

function checkHook(file: LintFile, hook: JsonNode, event: string, out: RuleFinding[]): void {
  if (hook.type !== "object") {
    out.push(at(file, hook.start, `a hook of ${event} must be an object, not ${describe(hook)}`));
    return;
  }
  const type = member(hook, "type")?.value;
  if (!type) {
    out.push(at(file, hook.start, `a hook of ${event} has no "type"; it is one of ${Object.keys(HOOK_TYPES).join(", ")}`));
  } else if (type.type !== "string") {
    out.push(at(file, type.start, `"type" must be a string, not ${describe(type)}`));
  } else if (!Object.hasOwn(HOOK_TYPES, type.value)) {
    out.push(unknownName(file, type.start, "hook type", type.value, Object.keys(HOOK_TYPES), "the hook does not run"));
  } else {
    for (const name of HOOK_TYPES[type.value]!) {
      const field = member(hook, name)?.value;
      if (!field) out.push(at(file, hook.start, `the "${type.value}" hook of ${event} has no "${name}"`));
      else if (field.type !== "string") out.push(at(file, field.start, `"${name}" must be a string, not ${describe(field)}`));
      else if (!field.value.trim()) out.push(at(file, field.start, `"${name}" is empty`));
    }
    const args = member(hook, "args")?.value;
    if (type.value === "command" && args) {
      if (args.type !== "array") {
        out.push(at(file, args.start, `"args" must be an array of strings, not ${describe(args)}`));
      } else {
        for (const [i, item] of args.items.entries()) {
          if (item.type !== "string") out.push(at(file, item.start, `args[${i}] must be a string, not ${describe(item)}`));
        }
      }
    }
  }
  // "continue" lets the action go ahead when the hook fails, "block" stops it; anything else says neither
  const onFailure = member(hook, "onFailure")?.value;
  if (onFailure && (onFailure.type !== "string" || !ON_FAILURE.includes(onFailure.value))) {
    const given = onFailure.type === "string" ? `"${redactText(onFailure.value)}"` : describe(onFailure);
    out.push(at(file, onFailure.start, `"onFailure" must be ${ON_FAILURE.map((v) => `"${v}"`).join(" or ")}, not ${given}`));
  }
  const timeout = member(hook, "timeout")?.value;
  if (timeout && timeout.type !== "number") out.push(at(file, timeout.start, `"timeout" must be a number of seconds, not ${describe(timeout)}`));
}

export const hookSchema: LintRule = {
  id: "settings/hook-schema",
  severity: "error",
  description: "A hook has an unknown event name or type, a missing required field, or a value of the wrong type, so it does not run",
  rationale:
    "Claude Code skips an unknown event name, and can skip the whole settings file for a value of the wrong type, while the session goes on; a hook that should block something is then off.",
  source: SOURCE,
  checkedAt: CHECKED_AT,
  kinds: HOOKS,
  check(file) {
    const root = tree(file);
    const hooks = member(root ?? undefined, "hooks")?.value;
    if (!hooks) {
      // the settings need no hooks; a hooks file without the wrapper is one that fails to load
      return root && file.kind === "plugin-hooks" ? [at(file, root.start, 'a plugin\'s hooks file needs a top-level "hooks" object around the events; without it the file fails to load')] : [];
    }
    if (hooks.type !== "object") return [at(file, hooks.start, `"hooks" must be an object of event name to matcher groups, not ${describe(hooks)}`)];
    const findings: RuleFinding[] = [];
    for (const { key, start, value: groups } of hooks.members) {
      const event = redactText(key); // only for messages: a key can be anything, also a pasted token
      if (!(HOOK_EVENTS as readonly string[]).includes(key)) {
        findings.push(unknownName(file, start, "hook event", key, HOOK_EVENTS, "its hooks never run"));
      }
      if (groups.type !== "array") {
        findings.push(at(file, groups.start, `"${event}" must be an array of matcher groups, not ${describe(groups)}`));
        continue;
      }
      for (const group of groups.items) {
        if (group.type !== "object") {
          findings.push(at(file, group.start, `a matcher group of ${event} must be an object, not ${describe(group)}`));
          continue;
        }
        const matcher = member(group, "matcher")?.value;
        if (matcher && matcher.type !== "string") findings.push(at(file, matcher.start, `"matcher" must be a string, not ${describe(matcher)}`));
        const list = member(group, "hooks")?.value;
        if (!list) {
          const flat = member(group, "type") || member(group, "command");
          findings.push(at(file, group.start, `a matcher group of ${event} has no "hooks" array${flat ? "; put the hook inside one" : ""}`));
        } else if (list.type !== "array") {
          findings.push(at(file, list.start, `"hooks" of a matcher group must be an array, not ${describe(list)}`));
        } else {
          for (const hook of list.items) checkHook(file, hook, event, findings);
        }
      }
    }
    return findings.sort((a, b) => a.line - b.line || (a.column ?? 1) - (b.column ?? 1));
  },
};

/** Events whose row in the matcher table reads "no matcher support": they fire on every occurrence. */
export const EVENTS_WITHOUT_MATCHER = [
  "UserPromptSubmit", "PostToolBatch", "Stop", "TeammateIdle", "TaskCreated", "TaskCompleted",
  "WorktreeCreate", "WorktreeRemove", "MessageDisplay", "CwdChanged",
] as const;

export const hookMatcherIgnored: LintRule = {
  id: "settings/hook-matcher-ignored",
  severity: "warning",
  description: "A hook group sets a matcher on an event without matcher support, so the hook runs on every occurrence",
  rationale:
    "A matcher on an event without matcher support is silently ignored: a hook written to run for one case runs for all of them.",
  source: SOURCE,
  checkedAt: "2026-12-26",
  kinds: HOOKS,
  check(file) {
    const hooks = member(tree(file) ?? undefined, "hooks")?.value;
    if (hooks?.type !== "object") return [];
    const findings: RuleFinding[] = [];
    for (const { key, value: groups } of hooks.members) {
      if (!(EVENTS_WITHOUT_MATCHER as readonly string[]).includes(key) || groups.type !== "array") continue;
      for (const group of groups.items) {
        if (group.type !== "object") continue;
        const matcher = member(group, "matcher")?.value;
        // "" and "*" mean "every occurrence", which is what happens anyway
        if (matcher?.type !== "string" || matcher.value.trim() === "" || matcher.value.trim() === "*") continue;
        findings.push(at(file, matcher.start, `${key} has no matcher support: "${redactText(matcher.value)}" is ignored and these hooks run on every ${key}`));
      }
    }
    return findings;
  },
};

/** The hooks that sit where they belong; anything else is for `settings/hook-schema`. */
function hookObjects(file: LintFile): ObjectNode[] {
  const isObject = (node: JsonNode): node is ObjectNode => node.type === "object";
  const items = (node: JsonNode | undefined) => (node?.type === "array" ? node.items.filter(isObject) : []);
  const hooks = member(tree(file) ?? undefined, "hooks")?.value;
  if (hooks?.type !== "object") return [];
  return hooks.members.flatMap((event) => items(event.value)).flatMap((group) => items(member(group, "hooks")?.value));
}

const PROJECT_DIR = String.raw`\$(?:\{CLAUDE_PROJECT_DIR\}|CLAUDE_PROJECT_DIR(?![A-Za-z0-9_]))`;
/** Characters a POSIX shell takes literally outside quotes. */
const PLAIN = "[A-Za-z0-9_./@%+:,-]";
/** The first word of a shell line, when nothing in it but the project folder needs a shell to read. */
const FIRST_WORD = new RegExp(String.raw`^\s*((?:${PLAIN}|${PROJECT_DIR}|"(?:[^"$\x60\\!]|${PROJECT_DIR})*"|'[^'$\\]*')+)(?=$|[\s;|&<>])`);

/**
 * The program of a hook as a path below the project folder, or null when it is
 * something else (a name on PATH, an absolute path) or can not be read with certainty.
 */
function projectPath(command: string, exec: boolean): string | null {
  // With "args" the command is the program itself; without, it is a line for the shell.
  const word = exec ? command : FIRST_WORD.exec(command)?.[1]?.replace(/["']/g, "");
  if (word === undefined) return null;
  const rel = word.replace(new RegExp(`^${PROJECT_DIR}(?=/|$)`), ".");
  if (/[$\\]/.test(rel) || !rel.includes("/") || /^[/~]|^[A-Za-z]:/.test(rel)) return null;
  return rel;
}

const PLUGIN_DIR = String.raw`["']?\$(?:\{CLAUDE_PLUGIN_ROOT\}|CLAUDE_PLUGIN_ROOT)["']?/([A-Za-z0-9_./@+-]+)`;
const INTERPRETER = "(?:node|bun|deno|bash|sh|zsh|python3?|ruby|perl|php)";
/** A shell line that starts a file of the plugin, by itself or through an interpreter. */
const PLUGIN_LINE = new RegExp(String.raw`^\s*(?:${INTERPRETER}(?:\s+(?:run|-[A-Za-z-]+))*\s+)?${PLUGIN_DIR}(?=$|[\s"';|&<>])`);
const PLUGIN_WORD = new RegExp(`^${PLUGIN_DIR}$`);

/** The file of the plugin that a hook starts, relative to the plugin, or null when it can not be read with certainty. */
function pluginPath(command: string, args: readonly JsonNode[] | undefined): string | null {
  if (!args) return PLUGIN_LINE.exec(command)?.[1] ?? null;
  const first = args[0];
  const program = new RegExp(`^${INTERPRETER}$`).test(command) && first?.type === "string" ? first.value : command;
  return PLUGIN_WORD.exec(program)?.[1] ?? null;
}

export const hookCommandNotFound: LintRule = {
  id: "settings/hook-command-not-found",
  severity: "warning",
  description: "A hook command is a path in the project that does not exist (names on PATH and absolute paths are not checked)",
  rationale:
    "A command hook that cannot start does not block the action by default, so a check that was moved or renamed is off without anyone noticing.",
  source: SOURCE,
  checkedAt: CHECKED_AT,
  kinds: HOOKS,
  check(file, ctx: RuleContext) {
    const project = path.dirname(path.dirname(file.abs));
    // ~/.claude/settings.json applies to every project, so its paths belong to none in particular
    if (isHome(project, ctx)) return [];
    const findings: RuleFinding[] = [];
    for (const hook of hookObjects(file)) {
      const field = (name: string) => member(hook, name)?.value;
      const type = field("type");
      const command = field("command");
      const shell = field("shell");
      if (type?.type !== "string" || type.value !== "command" || command?.type !== "string") continue;
      const exec = field("args") !== undefined;
      if (!exec && shell?.type === "string" && shell.value !== "bash") continue;
      if (file.kind === "plugin-hooks") {
        const args = field("args");
        const own = pluginPath(command.value, args?.type === "array" ? args.items : undefined);
        // `project` is the plugin here: both files are one folder below their root
        if (own && !ctx.exists(path.join(project, own))) {
          findings.push(at(file, command.start, `hook file "${redactText(own)}" was not found in the plugin folder`));
        }
        continue;
      }
      const rel = projectPath(command.value, exec);
      if (rel === null) continue;
      const abs = path.resolve(project, rel);
      if (ctx.exists(abs) || (ctx.platform === "win32" && ctx.exists(`${abs}.exe`))) continue;
      // up to the first space: with "args", or in quotes, the rest can be arguments put there by mistake
      const shown = redactText(rel).replace(/\s[^]*$/, " …");
      findings.push(at(file, command.start, `hook command "${shown}" was not found in the project folder`));
    }
    return findings;
  },
};

/** The values `permissions.defaultMode` takes, the alias `manual` included. */
export const PERMISSION_MODES = ["default", "manual", "acceptEdits", "plan", "auto", "dontAsk", "bypassPermissions"] as const;
/** Documented values that a project or local settings file does not apply (settings page, "A value you set is ignored"). */
const PROJECT_IGNORED_MODES: readonly string[] = ["auto", "bypassPermissions"];

/** The input field a tool is matched by anyway; `Bash(command:rm *)` in deny or ask is ignored ("Match by input parameter"). */
const PRIMARY_FIELD: Record<string, string> = {
  Bash: "command", PowerShell: "command", Read: "file_path", Edit: "file_path", Write: "file_path",
  Grep: "path", Glob: "path", NotebookEdit: "notebook_path", WebFetch: "url",
};
/** File tools whose rules never match a path, and the tool whose rule does. */
const PATH_RULE_TOOL: Record<string, "Edit" | "Read"> = { Write: "Edit", NotebookEdit: "Edit", MultiEdit: "Edit", Glob: "Read", Grep: "Read" };

const PERMISSION_LISTS = ["allow", "ask", "deny"] as const;
type PermissionList = (typeof PERMISSION_LISTS)[number];

interface PermissionEntry {
  list: PermissionList;
  /** how a message names the entry: its text can hold a credential */
  place: string;
  node: JsonNode;
}

function permissionEntries(permissions: ObjectNode): PermissionEntry[] {
  return PERMISSION_LISTS.flatMap((list) => {
    const rules = member(permissions, list)?.value;
    return rules?.type === "array" ? rules.items.map((node, i) => ({ list, place: `permissions.${list}[${i}]`, node })) : [];
  });
}

/** `Tool` or `Tool(content)`, or null. Parentheses inside the content are literal, so they need no partner. */
function parsePermission(rule: string): { tool: string; content?: string } | null {
  const match = /^([^()]+)(?:\(([^]*)\))?$/.exec(rule.trim());
  return match ? { tool: match[1]!, content: match[2] } : null;
}

/** Why an entry does nothing, or null. Only cases that the permissions page names. */
function whyIgnored({ list, node }: PermissionEntry): string | null {
  if (node.type !== "string") return `must be a string, not ${describe(node)}`;
  const rule = parsePermission(node.value);
  if (!rule) return 'is not "Tool" or "Tool(...)" with the closing parenthesis at the end, so Claude Code skips it';
  const { tool, content } = rule;
  if (tool.startsWith("mcp__") && content !== undefined) {
    if (list === "allow") return "is an MCP rule with parentheses, which Claude Code skips in allow; write the tool name alone";
    if (tool.includes("*") || !/^mcp__.+?__./.test(tool)) return "has a parameter but does not name one MCP tool, so Claude Code skips it; write mcp__server__tool(...)";
    return null;
  }
  if (list === "allow" && tool.includes("*") && !/^mcp__.+__/.test(tool.slice(0, tool.indexOf("*")))) {
    return "has a wildcard in the tool name, which Claude Code skips in allow unless it follows mcp__server__; name each tool";
  }
  if (content === undefined) return null;
  const parameter = list === "allow" ? undefined : /^\s*(\w+)\s*:/.exec(content)?.[1];
  if (parameter && Object.hasOwn(PRIMARY_FIELD, tool)) {
    if (PRIMARY_FIELD[tool] !== parameter) return null; // a rule for another parameter works
    const instead = tool === "WebFetch" ? "WebFetch(domain:host)" : `${PATH_RULE_TOOL[tool] ?? tool}(...) with the value alone`;
    return `matches ${tool} by "${parameter}", which Claude Code ignores; write ${instead}`;
  }
  if (Object.hasOwn(PATH_RULE_TOOL, tool) && content.trim() !== "*") {
    return `is a ${tool} rule with a path, which never matches; write ${PATH_RULE_TOOL[tool]}(...) with the same path`;
  }
  return null;
}

function ignoredMode(file: LintFile, permissions: ObjectNode, ctx: RuleContext): RuleFinding[] {
  const mode = member(permissions, "defaultMode")?.value;
  if (mode?.type !== "string") return [];
  const shown = redactText(mode.value);
  if (!(PERMISSION_MODES as readonly string[]).includes(mode.value)) {
    return [at(file, mode.start, `permissions.defaultMode "${shown}" is not a documented mode (${PERMISSION_MODES.join(", ")}), so it is not the mode you mean`)];
  }
  // ~/.claude/settings.json is the user file: the modes apply there
  const project = path.dirname(path.dirname(file.abs));
  if (isHome(project, ctx)) return [];
  if (PROJECT_IGNORED_MODES.includes(mode.value)) {
    return [at(file, mode.start, `permissions.defaultMode "${shown}" is ignored in a project or local settings file; set it in ~/.claude/settings.json or pass --permission-mode`)];
  }
  return [];
}

export const ignoredPermission: LintRule = {
  id: "settings/ignored-permission",
  severity: "warning",
  description: "permissions.defaultMode or an entry in allow, ask or deny has no effect: an undocumented mode, a mode that a project file cannot set, or a rule that Claude Code skips or never matches",
  rationale:
    "Claude Code does not apply auto or bypassPermissions from .claude/settings.json or settings.local.json, so a repository that asks for them runs in the default mode and the author believes it does not; an unknown mode name is a typo that changes nothing. A deny entry that is skipped, or that never matches, blocks nothing while the file says it does.",
  source: "https://code.claude.com/docs/en/settings",
  checkedAt: "2026-12-31",
  kinds: SETTINGS,
  check(file, ctx: RuleContext) {
    const permissions = member(tree(file) ?? undefined, "permissions")?.value;
    if (permissions?.type !== "object") return [];
    const findings = ignoredMode(file, permissions, ctx);
    for (const entry of permissionEntries(permissions)) {
      const why = whyIgnored(entry);
      if (why) findings.push(at(file, entry.node.start, `${entry.place} ${why}`));
    }
    return findings.sort((a, b) => a.line - b.line || (a.column ?? 1) - (b.column ?? 1));
  },
};

/** A path in the home folder: `~/…`, or an absolute one (`//…`) for one user or for any. */
const IN_HOME = /^(?:~\/|\/\/(?:[a-z]\/)?(?:users|home)\/[^/]+\/|\/\/root\/|\/\/\*\*\/)(.*)$/i;
/** All of it: `~/**`, `//**`, `//Users/**`, `//Users/alice/**`. One leading slash is the project, not the disk. */
const WHOLE_HOME = /^(?:~|\/)\/[/*]*$|^~$|^\/\/(?:[a-z]\/)?(?:users|home)(?:\/[^/]*)?(?:\/\**)?$/i;
/** Folders that hold private keys and tokens, whole or one entry in them. */
const KEY_FOLDER = /^(?:\.ssh|\.aws|\.gnupg|\.config\/gh)(?:\/(.*))?$/;
/** Files in them that hold no secret. */
const HARMLESS = /(?:^|\/)(?:[^/]*\.pub|known_hosts|config)$/;

/** What of the home folder a path pattern opens, or null. */
function opensKeys(pattern: string): string | null {
  if (WHOLE_HOME.test(pattern)) return "the whole home folder, with its keys and tokens";
  const inside = IN_HOME.exec(pattern)?.[1];
  if (inside === undefined) return null;
  if (/^\.config(?:\/\**)?$/.test(inside)) return "~/.config, where tools such as gh keep tokens";
  const key = KEY_FOLDER.exec(inside);
  return key && !HARMLESS.test(key[1] ?? "") ? `~/${/^\.config\/gh|^[^/]+/.exec(inside)![0]}, which holds keys or tokens` : null;
}

export const broadPermission: LintRule = {
  id: "settings/broad-permission",
  severity: "warning",
  description: "A project's .claude/settings.json allows every shell command, or lets Claude read or edit credential folders in the home folder, without asking",
  rationale:
    "Everyone who works in the repository and trusts its folder gets the allow rules of .claude/settings.json: a rule for all of Bash, or for ~/.ssh, turns off the question that would have stopped an unwanted command.",
  source: "https://code.claude.com/docs/en/permissions",
  checkedAt: "2026-12-31",
  kinds: SETTINGS,
  check(file, ctx: RuleContext) {
    // settings.local.json and the user file are one person's own choice
    if (path.basename(file.abs) !== "settings.json" || isHome(path.dirname(path.dirname(file.abs)), ctx)) return [];
    const permissions = member(tree(file) ?? undefined, "permissions")?.value;
    if (permissions?.type !== "object") return [];
    const findings: RuleFinding[] = [];
    for (const { list, place, node } of permissionEntries(permissions)) {
      if (list !== "allow" || node.type !== "string") continue;
      const rule = parsePermission(node.value);
      if (!rule) continue;
      const content = rule.content?.trim();
      if (rule.tool === "Bash" || rule.tool === "PowerShell") {
        if (content === undefined || /^:?\*+$/.test(content)) {
          findings.push(at(file, node.start, `${place} allows every ${rule.tool} command without asking; list the commands the project needs, such as ${rule.tool}(npm run *)`));
        }
      } else if ((rule.tool === "Read" || rule.tool === "Edit") && content !== undefined) {
        const opened = opensKeys(content);
        if (opened) findings.push(at(file, node.start, `${place} lets Claude ${rule.tool.toLowerCase()} ${opened}, without asking; name only the files the project needs`));
      }
    }
    return findings;
  },
};

export const settingsInvalidJson: LintRule = {
  id: "settings/invalid-json",
  severity: "error",
  description: "The settings file is not valid JSON, so Claude Code skips it with its permissions and hooks",
  rationale:
    "Settings files are strict JSON: after a comment or a trailing comma Claude Code skips the file, and its deny rules and hooks are not in effect.",
  source: "https://code.claude.com/docs/en/settings",
  checkedAt: "2027-01-01",
  kinds: HOOKS,
  check(file) {
    if (file.text.trim() === "") return [];
    try {
      parseJsonTree(file.text);
      return [];
    } catch (err) {
      if (!(err instanceof JsonSyntaxError)) throw err;
      return [{ ...at(file, err.offset, `invalid JSON: ${err.message}; Claude Code does not load the file`), unparseable: true }];
    }
  },
};

type FieldType = "array" | "boolean" | "number" | "object" | "string";

/** Fields and the type that the settings reference gives for each. A field that is not here is not checked. */
const FIELD_TYPES: Readonly<Record<string, FieldType>> = {
  permissions: "object",
  "permissions.allow": "array",
  "permissions.ask": "array",
  "permissions.deny": "array",
  "permissions.additionalDirectories": "array",
  "permissions.defaultMode": "string",
  alwaysThinkingEnabled: "boolean",
  apiKeyHelper: "string",
  attribution: "object",
  claudeMdExcludes: "array",
  cleanupPeriodDays: "number",
  disableAllHooks: "boolean",
  disabledMcpjsonServers: "array",
  enableAllProjectMcpServers: "boolean",
  enabledMcpjsonServers: "array",
  enabledPlugins: "object",
  env: "object",
  includeCoAuthoredBy: "boolean",
  language: "string",
  model: "string",
  outputStyle: "string",
  respectGitignore: "boolean",
  sandbox: "object",
  statusLine: "object",
  worktree: "object",
};

export const settingsSchema: LintRule = {
  id: "settings/schema",
  severity: "error",
  description: "A settings field has a value of the wrong type, so Claude Code rejects it and may not load the file",
  rationale:
    "Claude Code reports a value of the wrong type as a broken settings file, and nothing in such a file is in effect, including its deny rules and hooks.",
  source: "https://code.claude.com/docs/en/settings-reference",
  checkedAt: "2027-01-01",
  kinds: SETTINGS,
  check(file) {
    const root = tree(file);
    if (!root) return [];
    if (root.type !== "object") return [at(file, root.start, `the settings must be an object, not ${describe(root)}`)];
    const findings: RuleFinding[] = [];
    for (const [field, type] of Object.entries(FIELD_TYPES)) {
      let value: JsonNode | undefined = root;
      for (const key of field.split(".")) value = value?.type === "object" ? member(value, key)?.value : undefined;
      if (!value || value.type === type) continue;
      // `false` switches all three attributions off
      if (field === "attribution" && value.type === "boolean") continue;
      const article = /^[ao]/.test(type) ? "an" : "a";
      findings.push(at(file, value.start, `"${field}" must be ${article} ${type}, not ${describe(value)}; Claude Code may not load the file`));
    }
    return findings.sort((a, b) => a.line - b.line || (a.column ?? 0) - (b.column ?? 0));
  },
};

export const SETTINGS_RULES: readonly LintRule[] = [settingsInvalidJson, settingsSchema, hookSchema, hookMatcherIgnored, hookCommandNotFound, ignoredPermission, broadPermission];
