import { member, type JsonNode } from "../json.js";
import type { LintRule, RuleFinding } from "../types.js";
import { at, servers, tree } from "./mcp.js";

const FILESYSTEM_SERVER = /filesystem/i;

const BROAD_ROOT_PATTERNS: readonly RegExp[] = [
  /^\/+$/,
  /^~[\\/]?$/,
  /^\$(?:HOME|\{HOME\})[\\/]?$/,
  /^%USERPROFILE%[\\/]?$/i,
  /^[A-Za-z]:[\\/]+$/,
  /^\/(?:Users|home)\/[^/\\]+\/?$/,
  /^[A-Za-z]:[\\/]Users[\\/][^/\\]+[\\/]?$/i,
];

/** True when `value` names a disk root or a user's home directory rather than a narrower project folder. */
export function isBroadRoot(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  return BROAD_ROOT_PATTERNS.some((pattern) => pattern.test(trimmed));
}

function isFilesystemServer(command: string, args: readonly string[]): boolean {
  if (FILESYSTEM_SERVER.test(command)) return true;
  return args.some((arg) => FILESYSTEM_SERVER.test(arg));
}

/** Extract host bind-mount source from a Docker `--mount` spec (e.g. `type=bind,src=/Users/me,dst=/projects`). */
function dockerMountSource(spec: string): string | undefined {
  for (const part of spec.split(",")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim().toLowerCase();
    if (key === "src" || key === "source") return part.slice(eq + 1).trim();
  }
  return undefined;
}

/** Extract host path from a Docker `-v` / `--volume` spec (e.g. `/Users/me:/projects:ro`). */
function dockerVolumeSource(spec: string): string | undefined {
  const match = /^([A-Za-z]:[\\/][^:]*|[^:]+):/.exec(spec);
  return match?.[1];
}

function candidateRoots(command: string, args: readonly JsonNode[]): { value: string; node: JsonNode }[] {
  const isDocker = command.replace(/^.*[\\/]/, "").replace(/\.(?:exe|cmd|bat)$/i, "").toLowerCase() === "docker";
  const out: { value: string; node: JsonNode }[] = [];
  for (let i = 0; i < args.length; i++) {
    const node = args[i]!;
    if (node.type !== "string") continue;
    const arg = node.value;
    if (isDocker) {
      if (arg === "--mount" && i + 1 < args.length && args[i + 1]!.type === "string") {
        const next = args[++i]!;
        if (next.type === "string") {
          const src = dockerMountSource(next.value);
          if (src !== undefined) out.push({ value: src, node: next });
        }
        continue;
      }
      if (arg.startsWith("--mount=")) {
        const src = dockerMountSource(arg.slice("--mount=".length));
        if (src !== undefined) out.push({ value: src, node });
        continue;
      }
      if ((arg === "-v" || arg === "--volume") && i + 1 < args.length && args[i + 1]!.type === "string") {
        const next = args[++i]!;
        if (next.type === "string") {
          const src = dockerVolumeSource(next.value);
          if (src !== undefined) out.push({ value: src, node: next });
        }
        continue;
      }
      if (arg.startsWith("--volume=")) {
        const src = dockerVolumeSource(arg.slice("--volume=".length));
        if (src !== undefined) out.push({ value: src, node });
        continue;
      }
    }
    if (arg.startsWith("-") || FILESYSTEM_SERVER.test(arg)) continue;
    out.push({ value: arg, node });
  }
  return out;
}

export const broadRoot: LintRule = {
  id: "mcp/broad-root",
  severity: "warning",
  description: "A filesystem MCP server is given the home directory or disk root instead of one project folder",
  rationale:
    'The MCP guide on local server security says to grant the narrowest root that works and never pass your home directory or disk root to a filesystem server.',
  source: "https://modelcontextprotocol.io/docs/2026-07-28/tutorials/security/local-server-security",
  checkedAt: "2026-12-26",
  kinds: ["mcp"],
  check(file) {
    const findings: RuleFinding[] = [];
    for (const server of servers(tree(file))) {
      const command = member(server.value, "command")?.value;
      if (command?.type !== "string") continue;
      const argsNode = member(server.value, "args")?.value;
      if (argsNode?.type !== "array") continue;
      const stringValues = argsNode.items.filter((item): item is Extract<JsonNode, { type: "string" }> => item.type === "string").map((item) => item.value);
      if (!isFilesystemServer(command.value, stringValues)) continue;
      for (const { value, node } of candidateRoots(command.value, argsNode.items)) {
        if (!isBroadRoot(value)) continue;
        findings.push(
          at(
            file,
            node.start,
            `server "${server.key}": filesystem root "${value}" exposes the home directory or disk root; pass one project folder instead`,
          ),
        );
      }
    }
    return findings;
  },
};
