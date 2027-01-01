import { member, type JsonNode } from "../json.js";
import type { LintRule, RuleFinding } from "../types.js";
import { at, MCP, servers, tree } from "./mcp.js";
import { launchedPackages, splitLauncher } from "./mcp-packages.js";

const FILESYSTEM_SERVER = /filesystem/i;

const DOCKER_VALUE_FLAGS: ReadonlySet<string> = new Set([
  "-v", "--volume", "--mount", "-w", "--workdir", "-e", "--env", "--env-file",
  "-p", "--publish", "--name", "-u", "--user", "--network", "--net",
  "--entrypoint", "-l", "--label", "--platform", "--pull", "--restart",
  "--hostname", "-h", "--memory", "-m", "--cpus", "--log-driver", "--log-opt",
  "--add-host", "--cap-add", "--cap-drop", "--device", "--dns", "--expose",
  "--group-add", "--ipc", "--pid", "--security-opt", "--shm-size", "--tmpfs",
  "--ulimit", "--userns", "--volumes-from",
]);

const BROAD_ROOT_PATTERNS: readonly RegExp[] = [
  /^\/+$/,
  /^~[\\/]?$/,
  /^\$(?:HOME|\{HOME\})[\\/]?$/,
  /^%USERPROFILE%[\\/]?$/i,
  /^[A-Za-z]:[\\/]+$/,
  /^\/(?:Users|home)\/[^/\\]+\/?$/,
  /^[A-Za-z]:[\\/]Users[\\/][^/\\]+[\\/]?$/i,
];

/** The home folder in the variables of `.cursor/mcp.json`. */
const CURSOR_HOME = /^\$\{(?:userHome|env:HOME|env:USERPROFILE)\}[\\/]?$/;

/** True when `value` names a disk root or a user's home directory rather than a narrower project folder. */
export function isBroadRoot(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  return BROAD_ROOT_PATTERNS.some((pattern) => pattern.test(trimmed));
}

function commandBasename(command: string): string {
  return command.replace(/^.*[\\/]/, "").replace(/\.(?:exe|cmd|bat)$/i, "").toLowerCase();
}

/** Extract the Docker image name from `docker [global-opts] run [run-opts] <image> [cmd...]`. */
function dockerRunImage(args: readonly string[]): string | undefined {
  const runIndex = args.indexOf("run");
  if (runIndex === -1) return undefined;
  for (let i = runIndex + 1; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--") return args[i + 1];
    if (arg.startsWith("-")) {
      if (!arg.includes("=") && DOCKER_VALUE_FLAGS.has(arg)) i++;
      continue;
    }
    return arg;
  }
  return undefined;
}

function isFilesystemServer(command: string, args: readonly string[]): { filesystem: boolean; packages: ReadonlySet<string> } {
  const base = commandBasename(command);
  if (base === "docker") {
    const image = dockerRunImage(args);
    return {
      filesystem: image !== undefined && FILESYSTEM_SERVER.test(image),
      packages: new Set(),
    };
  }
  const { launcher, args: launcherArgs } = splitLauncher(base, args);
  const pkgs = launchedPackages(launcher, launcherArgs);
  const filesystem = FILESYSTEM_SERVER.test(command) || pkgs.some((pkg) => FILESYSTEM_SERVER.test(pkg));
  return { filesystem, packages: new Set(pkgs) };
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

function dockerHostRoots(args: readonly JsonNode[]): { value: string; node: JsonNode }[] {
  const out: { value: string; node: JsonNode }[] = [];
  const runIndex = args.findIndex((n) => n.type === "string" && n.value === "run");
  if (runIndex === -1) return out;
  for (let i = runIndex + 1; i < args.length; i++) {
    const node = args[i]!;
    if (node.type !== "string") continue;
    const arg = node.value;
    if (arg === "--") break;
    if (arg === "--mount" && i + 1 < args.length) {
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
    if ((arg === "-v" || arg === "--volume") && i + 1 < args.length) {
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
    if (arg.startsWith("-")) {
      if (!arg.includes("=") && DOCKER_VALUE_FLAGS.has(arg)) i++;
      continue;
    }
    // Reached the image name; anything after it runs inside the container.
    break;
  }
  return out;
}

function candidateRoots(command: string, args: readonly JsonNode[], packages: ReadonlySet<string>): { value: string; node: JsonNode }[] {
  if (commandBasename(command) === "docker") {
    return dockerHostRoots(args);
  }
  const out: { value: string; node: JsonNode }[] = [];
  for (const node of args) {
    if (node.type !== "string") continue;
    const arg = node.value;
    if (arg.startsWith("-") || packages.has(arg)) continue;
    out.push({ value: arg, node });
  }
  return out;
}

export const broadRoot: LintRule = {
  id: "mcp/broad-root",
  severity: "warning",
  description: "A filesystem MCP server is given the home directory or disk root instead of one project folder",
  rationale:
    "The MCP guide on local server security says to grant the narrowest root that works and never pass your home directory or disk root to a filesystem server.",
  source: "https://modelcontextprotocol.io/docs/2026-07-28/tutorials/security/local-server-security",
  checkedAt: "2026-12-26",
  kinds: MCP,
  check(file) {
    const findings: RuleFinding[] = [];
    for (const server of servers(tree(file))) {
      const command = member(server.value, "command")?.value;
      if (command?.type !== "string") continue;
      const argsNode = member(server.value, "args")?.value;
      if (argsNode?.type !== "array") continue;
      const stringValues = argsNode.items
        .filter((item): item is Extract<JsonNode, { type: "string" }> => item.type === "string")
        .map((item) => item.value);
      const { filesystem, packages } = isFilesystemServer(command.value, stringValues);
      if (!filesystem) continue;
      for (const { value, node } of candidateRoots(command.value, argsNode.items, packages)) {
        if (!isBroadRoot(value) && !(file.kind === "cursor-mcp" && CURSOR_HOME.test(value.trim()))) continue;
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
