import path from "node:path";
import { scanText } from "../../archive/secrets.js";
import { describe, JsonSyntaxError, member, parseJsonTree, withoutComments, type JsonMember, type JsonNode } from "../json.js";
import { positionAt, type LintFile, type LintRule, type RuleContext, type RuleFinding } from "../types.js";

/**
 * Rules for `.mcp.json`.
 *
 * The file shape, the server types and the `${VAR}` expansion follow the
 * Claude Code MCP docs: https://code.claude.com/docs/en/mcp (checked 2026-12-22).
 *
 * `.cursor/mcp.json` has the same `mcpServers` key and other details
 * (https://cursor.com/docs/mcp, checked 2027-01-01): a remote server is a `url`
 * without a `type`, variables are `${env:NAME}`, `auth` holds OAuth credentials,
 * and the page's own examples carry comments. Only what holds there is checked.
 */

export const MCP = ["mcp", "cursor-mcp"] as const;
const isCursor = (file: LintFile) => file.kind === "cursor-mcp";
/** `sdk` entries are skipped by Claude Code; they are valid, just not for this file. */
export const MCP_TYPES = ["stdio", "http", "sse", "ws", "streamable-http", "sdk"] as const;
const REMOTE_TYPES = new Set(["http", "sse", "ws", "streamable-http"]);

const parse = (file: LintFile) => parseJsonTree(isCursor(file) ? withoutComments(file.text) : file.text);

export function tree(file: LintFile): JsonNode | null {
  try {
    return parse(file);
  } catch {
    return null;
  }
}

export function at(file: LintFile, offset: number, message: string): RuleFinding {
  return { ...positionAt(file.text, offset), message };
}

/** The entries under `mcpServers` that are objects. */
export function servers(root: JsonNode | null): JsonMember[] {
  const list = member(root ?? undefined, "mcpServers")?.value;
  return list?.type === "object" ? list.members.filter((entry) => entry.value.type === "object") : [];
}

export const invalidJson: LintRule = {
  id: "mcp/invalid-json",
  severity: "error",
  description: ".mcp.json is not valid JSON, so no server in it loads",
  rationale:
    "Claude Code reads project servers from .mcp.json; a file that does not parse configures no server at all.",
  source: "https://code.claude.com/docs/en/mcp",
  checkedAt: "2026-12-22",
  kinds: MCP,
  check(file) {
    try {
      parse(file);
      return [];
    } catch (err) {
      if (!(err instanceof JsonSyntaxError)) throw err;
      return [{ ...at(file, err.offset, `invalid JSON: ${err.message}`), unparseable: true }];
    }
  },
};

function stringMap(file: LintFile, entry: JsonMember | undefined, name: string, out: RuleFinding[]): void {
  if (!entry) return;
  if (entry.value.type !== "object") {
    out.push(at(file, entry.value.start, `"${name}" must be an object of string values, not ${describe(entry.value)}`));
    return;
  }
  for (const item of entry.value.members) {
    if (item.value.type !== "string") {
      out.push(at(file, item.value.start, `${name}.${item.key} must be a string, not ${describe(item.value)}`));
    }
  }
}

export const mcpSchema: LintRule = {
  id: "mcp/schema",
  severity: "error",
  description: "A server entry has neither command nor url, a field has the wrong type, or timeout is under 1000 ms",
  rationale:
    "A server entry needs a command (stdio) or a url with a type; a url without a type is an error and the server does not start.",
  source: "https://code.claude.com/docs/en/mcp",
  checkedAt: "2026-12-26",
  kinds: MCP,
  check(file) {
    const root = tree(file);
    if (!root) return [];
    const findings: RuleFinding[] = [];
    if (root.type !== "object") return [at(file, root.start, `the file must hold an object with "mcpServers", not ${describe(root)}`)];
    const list = member(root, "mcpServers");
    if (!list) return [];
    if (list.value.type !== "object") {
      return [at(file, list.value.start, `"mcpServers" must be an object of server name to entry, not ${describe(list.value)}`)];
    }
    for (const server of list.value.members) {
      const entry = server.value;
      if (entry.type !== "object") {
        findings.push(at(file, entry.start, `server "${server.key}" must be an object, not ${describe(entry)}`));
        continue;
      }
      const get = (key: string) => member(entry, key);
      const type = get("type");
      const command = get("command");
      const url = get("url");
      for (const [name, field] of [["command", command], ["url", url], ["type", type]] as const) {
        if (field && field.value.type !== "string") {
          findings.push(at(file, field.value.start, `"${name}" must be a string, not ${describe(field.value)}`));
        }
      }
      const typeName = type?.value.type === "string" ? type.value.value : undefined;
      if (!isCursor(file) && typeName !== undefined && !(MCP_TYPES as readonly string[]).includes(typeName)) {
        findings.push(at(file, type!.value.start, `type "${typeName}" is not one of ${MCP_TYPES.slice(0, 4).join(", ")}`));
      }
      if (typeName !== "sdk") {
        if (typeName !== undefined && REMOTE_TYPES.has(typeName) && !url) {
          findings.push(at(file, type!.value.start, `server "${server.key}" has type "${typeName}" but no "url"`));
        } else if (!command && !url) {
          findings.push(at(file, server.start, `server "${server.key}" has neither "command" nor "url"`));
        } else if (!isCursor(file) && url && !command && typeName === undefined) {
          findings.push(at(file, url.start, `server "${server.key}" has a "url" but no "type"; add "type": "http"`));
        } else if (typeName === "stdio" && !command) {
          findings.push(at(file, type!.value.start, `server "${server.key}" has type "stdio" but no "command"`));
        }
      }
      const args = get("args");
      if (args) {
        if (args.value.type !== "array") {
          findings.push(at(file, args.value.start, `"args" must be an array of strings, not ${describe(args.value)}`));
        } else {
          for (const [index, item] of args.value.items.entries()) {
            if (item.type !== "string") findings.push(at(file, item.start, `args[${index}] must be a string, not ${describe(item)}`));
          }
        }
      }
      stringMap(file, get("env"), "env", findings);
      stringMap(file, get("headers"), "headers", findings);
      const timeout = isCursor(file) ? undefined : get("timeout");
      if (timeout) {
        if (timeout.value.type !== "number") {
          findings.push(at(file, timeout.value.start, `"timeout" must be a number in milliseconds (at least 1000), not ${describe(timeout.value)}`));
        } else if (timeout.value.value < 1000) {
          findings.push(at(file, timeout.value.start, `"timeout" must be in milliseconds and at least 1000, got ${timeout.value.value}`));
        }
      }
    }
    return findings.sort((a, b) => a.line - b.line || (a.column ?? 1) - (b.column ?? 1));
  },
};

/** Every string value in the tree, with the key it sits under and whether it is in env, headers or args. */
function strings(
  node: JsonNode,
  key: string | undefined,
  field: string | undefined,
  out: { node: JsonNode & { type: "string" }; key?: string; field?: string }[],
): void {
  if (node.type === "string") {
    const item: { node: JsonNode & { type: "string" }; key?: string; field?: string } = { node };
    if (key !== undefined) item.key = key;
    if (field !== undefined) item.field = field;
    out.push(item);
  } else if (node.type === "array") {
    for (const item of node.items) strings(item, undefined, field ?? key, out);
  } else if (node.type === "object") {
    for (const item of node.members) strings(item.value, item.key, key === "env" || key === "headers" || key === "auth" ? key : field, out);
  }
}

export const hardCodedSecret: LintRule = {
  id: "mcp/hard-coded-secret",
  severity: "error",
  description: "A credential is written into .mcp.json; reference an environment variable with ${VAR} instead",
  rationale:
    ".mcp.json is meant to be committed and supports ${VAR} expansion, so a credential belongs in the environment, not in the file.",
  source: "https://code.claude.com/docs/en/mcp",
  checkedAt: "2026-12-22",
  kinds: MCP,
  check(file) {
    const root = tree(file);
    if (!root) {
      // the file does not parse: still look at its text, a broken file can hold a live key
      return scanText(file.text).map((f) => ({ line: f.line, message: `${f.description} [${f.rule}] ${f.preview}; move it to an environment variable` }));
    }
    const found: { node: JsonNode & { type: "string" }; key?: string; field?: string }[] = [];
    strings(root, undefined, undefined, found);
    const findings: RuleFinding[] = [];
    for (const { node, key, field } of found) {
      // the key gives the generic rule its context: "API_KEY=<value>"
      const named = (field === "env" || field === "headers" || (field === "auth" && isCursor(file))) && key ? scanText(`${key}=${node.value}`, undefined, false) : [];
      const hit = scanText(node.value, undefined, false)[0] ?? named[0];
      if (!hit) continue;
      const where = field === "env" && key ? `env.${key}` : (field === "headers" || field === "auth") && key ? `${field}.${key}` : (field ?? key ?? "value");
      const name = (field === "env" && key ? key : "").replace(/[^A-Za-z0-9_]/g, "_").toUpperCase() || "SERVICE_TOKEN";
      findings.push(
        at(file, node.start, `${hit.description} [${hit.rule}] ${hit.preview} in ${where}; write "\${${isCursor(file) ? "env:" : ""}${name}}" and set it in your environment, then rotate the key`),
      );
    }
    return findings;
  },
};

/** Launchers that fetch or wrap the real program: being on PATH says little, so they are not checked. */
export const SKIPPED_COMMANDS = ["npx", "uvx", "docker"];

function onPath(command: string, ctx: RuleContext): boolean {
  const windows = ctx.platform === "win32";
  const pathKey = Object.keys(ctx.env).find((key) => (windows ? key.toUpperCase() === "PATH" : key === "PATH"));
  const dirs = (pathKey ? (ctx.env[pathKey] ?? "") : "").split(windows ? ";" : ":").filter(Boolean);
  const extensions = windows ? ["", ...(ctx.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)] : [""];
  return dirs.some((dir) => extensions.some((ext) => ctx.exists(path.join(dir, command + ext))));
}

export const commandNotFound: LintRule = {
  id: "mcp/command-not-found",
  severity: "warning",
  description: "A server command is not on PATH on this machine (npx, uvx and docker are not checked)",
  rationale:
    "A stdio server is started by running its command; one that is not on PATH fails at session start with an error that is easy to miss.",
  source: "https://code.claude.com/docs/en/mcp",
  checkedAt: "2026-12-22",
  kinds: MCP,
  check(file, ctx) {
    const findings: RuleFinding[] = [];
    for (const server of servers(tree(file))) {
      const command = member(server.value, "command")?.value;
      if (command?.type !== "string" || !command.value.trim() || command.value.includes("${")) continue;
      const name = command.value;
      const base = name.replace(/\.(?:exe|cmd|bat)$/i, "");
      if (SKIPPED_COMMANDS.includes(base)) continue;
      let found: boolean;
      if (name.startsWith("~")) continue;
      else if (path.isAbsolute(name)) found = ctx.exists(name);
      // Cursor does not document the folder a relative command starts from
      else if (/[\\/]/.test(name) && isCursor(file)) continue;
      else if (/[\\/]/.test(name)) found = ctx.exists(path.resolve(path.dirname(file.abs), name));
      else found = onPath(name, ctx);
      if (!found) {
        findings.push(at(file, command.start, `server "${server.key}": command "${name}" was not found${/[\\/]/.test(name) ? "" : " on PATH"}`));
      }
    }
    return findings;
  },
};

const LOCAL_HOST = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\]|[^/]*\.localhost)$/i;

export const insecureUrl: LintRule = {
  id: "mcp/insecure-url",
  severity: "warning",
  description: "A server url uses http:// or ws:// for a host other than localhost, so traffic and tokens are not encrypted",
  rationale:
    "The MCP authorization specification requires HTTPS for authorization endpoints; over plain http a token crosses the network unencrypted.",
  source: "https://modelcontextprotocol.io/specification/2025-06-18/basic/authorization",
  checkedAt: "2026-12-22",
  kinds: MCP,
  check(file) {
    const findings: RuleFinding[] = [];
    for (const server of servers(tree(file))) {
      const url = member(server.value, "url")?.value;
      if (url?.type !== "string") continue;
      const match = /^(http|ws):\/\/(?:[^/@]*@)?(\[[^\]]*\]|[^/:?#]*)/i.exec(url.value.trim());
      if (!match || LOCAL_HOST.test(match[2]!)) continue;
      const scheme = match[1]!.toLowerCase();
      findings.push(at(file, url.start, `server "${server.key}": ${scheme}:// sends requests and headers unencrypted to ${match[2]}; use ${scheme === "http" ? "https" : "wss"}://`));
    }
    return findings;
  },
};

export const deprecatedTransport: LintRule = {
  id: "mcp/deprecated-transport",
  severity: "warning",
  description: 'A server uses "type": "sse", a transport that is deprecated in favour of "http"',
  rationale:
    'Claude Code documents the SSE transport as deprecated and says to use HTTP servers where available; the MCP specification replaced HTTP+SSE with Streamable HTTP.',
  source: "https://code.claude.com/docs/en/mcp",
  checkedAt: "2026-12-26",
  kinds: ["mcp"],
  check(file) {
    const findings: RuleFinding[] = [];
    for (const server of servers(tree(file))) {
      const type = member(server.value, "type")?.value;
      if (type?.type !== "string" || type.value !== "sse") continue;
      findings.push(at(file, type.start, `server "${server.key}" uses the deprecated SSE transport; if the server offers it, use "type": "http"`));
    }
    return findings;
  },
};

export const duplicateServer: LintRule = {
  id: "mcp/duplicate-server",
  severity: "warning",
  description: "A server name appears twice under mcpServers: only the last entry is used",
  rationale:
    "JSON object names should be unique; with a duplicate most parsers keep the last entry, so the first server silently disappears.",
  source: "https://www.rfc-editor.org/rfc/rfc8259#section-4",
  checkedAt: "2026-12-22",
  kinds: MCP,
  check(file) {
    const list = member(tree(file) ?? undefined, "mcpServers")?.value;
    if (list?.type !== "object") return [];
    const findings: RuleFinding[] = [];
    const first = new Map<string, JsonMember>();
    list.members.forEach((entry, i) => {
      const earlier = first.get(entry.key);
      if (!earlier) {
        first.set(entry.key, entry);
        return;
      }
      const line = positionAt(file.text, earlier.start).line;
      const same = file.text.slice(earlier.value.start, earlier.value.end) === file.text.slice(entry.value.start, entry.value.end);
      if (same) {
        // byte-identical: dropping the copy, with the comma before it, changes nothing
        findings.push({
          ...at(file, entry.start, `server "${entry.key}" repeats line ${line} exactly; remove the copy`),
          fix: { start: list.members[i - 1]!.end, end: entry.end, text: "" },
        });
      } else {
        findings.push(at(file, entry.start, `server "${entry.key}" is also defined on line ${line} with other settings; only this one is used`));
      }
    });
    return findings;
  },
};

export const MCP_RULES: readonly LintRule[] = [invalidJson, mcpSchema, hardCodedSecret, commandNotFound, insecureUrl, deprecatedTransport, duplicateServer];
