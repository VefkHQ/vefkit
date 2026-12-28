import { member } from "../json.js";
import type { LintRule, RuleFinding } from "../types.js";
import { at, servers, tree } from "./mcp.js";

/** Only an entire home directory or disk root, never a child folder. */
function broadRoot(value: string): boolean {
  const root = value.replace(/[\\/]+$/, "");
  return value === "/" || /^\\+$/.test(value) ||
    /^(?:~|\$HOME|\$\{HOME\}|%USERPROFILE%)$/i.test(root) ||
    /^\/(?:Users|home)\/[^/]+$/i.test(root) ||
    /^[a-z]:$/i.test(root) || /^[a-z]:\\Users\\[^\\]+$/i.test(root);
}

export const broadRootRule: LintRule = {
  id: "mcp/broad-root",
  severity: "warning",
  description: "A filesystem MCP server can access the home directory or disk root",
  rationale: "A filesystem server should receive the narrowest project folder it needs.",
  source: "https://modelcontextprotocol.io/docs/2026-07-28/tutorials/security/local-server-security",
  checkedAt: "2026-12-28",
  kinds: ["mcp"],
  check(file) {
    const findings: RuleFinding[] = [];
    for (const server of servers(tree(file))) {
      const command = member(server.value, "command")?.value;
      const args = member(server.value, "args")?.value;
      if (args?.type !== "array") continue;
      const isFilesystem = (command?.type === "string" && /filesystem/i.test(command.value)) ||
        args.items.some((item) => item.type === "string" && /filesystem/i.test(item.value) && !item.value.startsWith("-"));
      if (!isFilesystem) continue;
      for (const arg of args.items) {
        if (arg.type !== "string" || !broadRoot(arg.value)) continue;
        findings.push(at(file, arg.start, `server "${server.key}": "${arg.value}" grants broad filesystem access; pass one project folder instead`));
      }
    }
    return findings;
  },
};
