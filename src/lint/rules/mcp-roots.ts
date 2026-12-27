import { member, type JsonNode } from "../json.js";
import type { LintRule, RuleFinding } from "../types.js";
import { at, servers, tree } from "./mcp.js";
import { launchedPackages } from "./mcp-packages.js";

/** Filesystem server detection: the command or any launched package contains `filesystem`. */
function isFilesystemServer(command: string, args: readonly string[]): boolean {
  const launcher = command.replace(/^.*[\\/]/, "").replace(/\.(?:exe|cmd|bat)$/i, "").toLowerCase();
  if (launcher.includes("filesystem")) return true;
  return launchedPackages(launcher, args).some((pkg) => pkg.toLowerCase().includes("filesystem"));
}

/**
 * Matches disk roots and home directories (with or without a trailing slash):
 * `/`, `~`, `~/`, `$HOME`, `${HOME}`, `%USERPROFILE%`, `C:\`, `/Users/<name>`,
 * `/home/<name>`, `C:\Users\<name>`.
 */
const BROAD_ROOT = /^(?:\/|~\/?|\$HOME\/?|\$\{HOME\}\/?|%USERPROFILE%[\\/]?|[A-Za-z]:[\\/]|\/(?:Users|home)\/[^/]+\/?|[A-Za-z]:[\\/]Users[\\/][^\\/]+[\\/]?)$/i;

function isBroadRoot(arg: string): boolean {
  if (!arg || arg.startsWith("-")) return false;
  return BROAD_ROOT.test(arg);
}

function stringArgNodes(node: JsonNode | undefined): Array<Extract<JsonNode, { type: "string" }>> | null {
  if (node?.type !== "array") return null;
  const out: Array<Extract<JsonNode, { type: "string" }>> = [];
  for (const item of node.items) {
    if (item.type !== "string") return null;
    out.push(item);
  }
  return out;
}

export const broadRoot: LintRule = {
  id: "mcp/broad-root",
  severity: "warning",
  description: "A filesystem MCP server is given the home directory or disk root instead of a specific project folder",
  rationale:
    "The MCP guide on local server security says to grant the narrowest root that works and never pass your home directory to a filesystem server.",
  source: "https://modelcontextprotocol.io/docs/2026-07-28/tutorials/security/local-server-security",
  checkedAt: "2026-12-26",
  kinds: ["mcp"],
  check(file) {
    const findings: RuleFinding[] = [];
    for (const server of servers(tree(file))) {
      const command = member(server.value, "command")?.value;
      if (command?.type !== "string") continue;
      const argNodes = stringArgNodes(member(server.value, "args")?.value);
      if (!argNodes) continue;
      const args = argNodes.map((n) => n.value);
      if (!isFilesystemServer(command.value, args)) continue;
      for (const node of argNodes) {
        if (node.value.toLowerCase().includes("filesystem")) continue;
        if (isBroadRoot(node.value)) {
          findings.push(
            at(
              file,
              node.start,
              `server "${server.key}": broad filesystem root "${node.value}" exposes far more than needed; pass one project folder instead`,
            ),
          );
        }
      }
    }
    return findings;
  },
};
