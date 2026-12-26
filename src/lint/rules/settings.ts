import path from "node:path";
import { redactText } from "../../archive/secrets.js";
import { closest } from "../../closest.js";
import { describe, member, type JsonNode } from "../json.js";
import type { LintFile, LintRule, RuleContext, RuleFinding } from "../types.js";
import { at, tree } from "./mcp.js";

/**
 * Rules for the `hooks` of `.claude/settings.json` and `settings.local.json`.
 *
 * The event names, the hook types and their fields follow the Claude Code hooks
 * reference: https://code.claude.com/docs/en/hooks. No command is ever run, and
 * none is printed in full, because it can hold a credential.
 */

const SETTINGS = ["settings"] as const;
const SOURCE = "https://code.claude.com/docs/en/hooks";
const CHECKED_AT = "2026-12-26";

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
  kinds: SETTINGS,
  check(file) {
    const hooks = member(tree(file) ?? undefined, "hooks")?.value;
    if (!hooks) return [];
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

export const hookCommandNotFound: LintRule = {
  id: "settings/hook-command-not-found",
  severity: "warning",
  description: "A hook command is a path in the project that does not exist (names on PATH and absolute paths are not checked)",
  rationale:
    "A command hook that cannot start does not block the action by default, so a check that was moved or renamed is off without anyone noticing.",
  source: SOURCE,
  checkedAt: CHECKED_AT,
  kinds: SETTINGS,
  check(file, ctx: RuleContext) {
    const project = path.dirname(path.dirname(file.abs));
    // ~/.claude/settings.json applies to every project, so its paths belong to none in particular
    const home = ctx.env.HOME ?? ctx.env.USERPROFILE;
    if (home && path.resolve(home) === project) return [];
    const findings: RuleFinding[] = [];
    for (const hook of hookObjects(file)) {
      const field = (name: string) => member(hook, name)?.value;
      const type = field("type");
      const command = field("command");
      const shell = field("shell");
      if (type?.type !== "string" || type.value !== "command" || command?.type !== "string") continue;
      const exec = field("args") !== undefined;
      if (!exec && shell?.type === "string" && shell.value !== "bash") continue;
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

export const ignoredPermission: LintRule = {
  id: "settings/ignored-permission",
  severity: "warning",
  description: "permissions.defaultMode is not a documented mode, or is auto or bypassPermissions in a project or local file, which Claude Code ignores",
  rationale:
    "Claude Code does not apply auto or bypassPermissions from .claude/settings.json or settings.local.json, so a repository that asks for them runs in the default mode and the author believes it does not; an unknown mode name is a typo that changes nothing.",
  source: "https://code.claude.com/docs/en/settings",
  checkedAt: CHECKED_AT,
  kinds: SETTINGS,
  check(file, ctx: RuleContext) {
    const permissions = member(tree(file) ?? undefined, "permissions")?.value;
    if (permissions?.type !== "object") return [];
    const mode = member(permissions, "defaultMode")?.value;
    if (mode?.type !== "string") return [];
    const shown = redactText(mode.value);
    if (!(PERMISSION_MODES as readonly string[]).includes(mode.value)) {
      return [at(file, mode.start, `permissions.defaultMode "${shown}" is not a documented mode (${PERMISSION_MODES.join(", ")}), so it is not the mode you mean`)];
    }
    // ~/.claude/settings.json is the user file: the modes apply there
    const project = path.dirname(path.dirname(file.abs));
    const home = ctx.env.HOME ?? ctx.env.USERPROFILE;
    if (home && path.resolve(home) === project) return [];
    if (PROJECT_IGNORED_MODES.includes(mode.value)) {
      return [at(file, mode.start, `permissions.defaultMode "${shown}" is ignored in a project or local settings file; set it in ~/.claude/settings.json or pass --permission-mode`)];
    }
    return [];
  },
};

export const SETTINGS_RULES: readonly LintRule[] = [hookSchema, hookCommandNotFound, ignoredPermission];
