import { member, type JsonNode } from "../json.js";
import type { LintRule, RuleFinding } from "../types.js";
import { at, servers, tree } from "./mcp.js";

/** Launchers that download a package and run it, with the flags of each that take a value. */
const LAUNCHERS: Readonly<Record<string, { valueFlags: readonly string[]; packageFlags: readonly string[] }>> = {
  npx: { valueFlags: ["-c", "--call", "-w", "--workspace", "--registry", "--cache", "--userconfig"], packageFlags: ["-p", "--package"] },
  pnpx: { valueFlags: ["-c", "--shell-mode"], packageFlags: ["--package"] },
  bunx: { valueFlags: [], packageFlags: ["-p", "--package"] },
  uvx: {
    valueFlags: ["--with", "--python", "-p", "--index", "--index-url", "--extra-index-url", "--default-index", "-c", "--constraint", "--directory", "--project", "--cache-dir"],
    packageFlags: ["--from"],
  },
};

/** A package named by path, URL, git reference or variable is not something a version pins. */
const NOT_A_REGISTRY_NAME = /^[./~\\]|^[A-Za-z]:[\\/]|^[a-z][a-z0-9+.-]*:|\$\{|\.(?:tgz|tar\.gz|whl|js|mjs|cjs|py)$/i;
const EXACT_VERSION = /^v?\d+\.\d+(?:\.\d+)?(?:[-+.][0-9A-Za-z.+-]+)?$/;

/** The package a launcher is asked to run: the value of its package flag, else the first argument that is not a flag. */
export function launchedPackage(launcher: string, args: readonly string[]): string | undefined {
  const flags = LAUNCHERS[launcher];
  if (!flags) return undefined;
  let positional: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--") return positional ?? args[i + 1];
    const [name, inline] = arg.startsWith("--") && arg.includes("=") ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)] : [arg, undefined];
    if (flags.packageFlags.includes(name)) return inline ?? args[i + 1];
    if (flags.valueFlags.includes(name)) {
      if (inline === undefined) i++;
      continue;
    }
    if (arg.startsWith("-")) continue;
    positional ??= arg;
  }
  return positional;
}

/** True when the specifier names one exact version (`pkg@1.2.3`, `@scope/pkg@1.2.3`, `pkg==1.2.3`). */
export function isPinned(spec: string): boolean {
  const exact = /==\s*([^,;\s]+)\s*$/.exec(spec);
  if (exact) return EXACT_VERSION.test(exact[1]!);
  const at = spec.lastIndexOf("@");
  return at > 0 && EXACT_VERSION.test(spec.slice(at + 1));
}

function stringArgs(node: JsonNode | undefined): string[] | null {
  if (node?.type !== "array") return null;
  const out: string[] = [];
  for (const item of node.items) {
    if (item.type !== "string") return null;
    out.push(item.value);
  }
  return out;
}

export const unpinnedPackage: LintRule = {
  id: "mcp/unpinned-package",
  severity: "warning",
  description: "A server is started with npx, pnpx, bunx or uvx and a package without an exact version, so each start may run new code",
  rationale:
    'The MCP guide on local server security says to install a specific version rather than "latest": a launcher given a bare package name downloads and runs whatever was published last.',
  source: "https://modelcontextprotocol.io/docs/2026-07-28/tutorials/security/local-server-security",
  checkedAt: "2026-12-26",
  kinds: ["mcp"],
  check(file) {
    const findings: RuleFinding[] = [];
    for (const server of servers(tree(file))) {
      const command = member(server.value, "command")?.value;
      if (command?.type !== "string") continue;
      const launcher = command.value.replace(/^.*[\\/]/, "").replace(/\.(?:exe|cmd|bat)$/i, "").toLowerCase();
      const argsNode = member(server.value, "args")?.value;
      const args = stringArgs(argsNode);
      if (!args || !argsNode) continue;
      const spec = launchedPackage(launcher, args);
      if (spec === undefined || !spec.trim() || NOT_A_REGISTRY_NAME.test(spec) || isPinned(spec)) continue;
      const name = spec.replace(/(?!^)@[^@/]*$/, "").replace(/\s*[=<>~!^].*$/, "");
      const example = launcher === "uvx" ? `${name}==<version>` : `${name}@<version>`;
      findings.push(at(file, argsNode.start, `server "${server.key}": ${launcher} runs "${spec}" without an exact version; pin it (${example}) so a new release is not run unread`));
    }
    return findings;
  },
};
