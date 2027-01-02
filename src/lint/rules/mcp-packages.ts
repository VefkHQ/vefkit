import { member, type JsonNode } from "../json.js";
import type { LintRule, RuleFinding } from "../types.js";
import { at, MCP, servers, tree } from "./mcp.js";

interface LauncherFlags {
  valueFlags: readonly string[];
  packageFlags: readonly string[];
  /** Flags that make the launcher run something local, so that it downloads no package. */
  localFlags?: readonly string[];
  /** What follows the package belongs to the server, also when it looks like a flag of the launcher. */
  stopsAtPackage?: boolean;
  /** The launcher also reads `-p=pkg`. */
  shortEquals?: boolean;
}

/** Launchers that download a package and run it, with the flags of each that take a value. */
const LAUNCHERS: Readonly<Record<string, LauncherFlags>> = {
  npx: { valueFlags: ["-c", "--call", "-w", "--workspace", "--registry", "--cache", "--userconfig"], packageFlags: ["-p", "--package"] },
  pnpx: { valueFlags: ["-c", "--shell-mode"], packageFlags: ["--package"] },
  bunx: { valueFlags: [], packageFlags: ["-p", "--package"] },
  uvx: {
    valueFlags: ["--with", "--python", "-p", "--index", "--index-url", "--extra-index-url", "--default-index", "-c", "--constraint", "--directory", "--project", "--cache-dir"],
    packageFlags: ["--from"],
  },
  "pnpm dlx": {
    valueFlags: ["--allow-build", "--cpu", "--os", "--libc", "--env-file", "-C", "--dir", "--store-dir", "--state-dir", "--npmrc-auth-file", "--userconfig", "--workspace-packages", "--registry", "--reporter", "--loglevel", "--minimum-release-age", "--minimum-release-age-exclude"],
    packageFlags: ["--package"],
    stopsAtPackage: true,
  },
  "yarn dlx": { valueFlags: ["--cwd"], packageFlags: ["-p", "--package"], stopsAtPackage: true },
  "bun x": { valueFlags: ["--cwd", "--env-file", "--minimum-release-age", "--registry", "--reg", "--config.registry", "--loglevel", "--ca", "--cafile"], packageFlags: ["-p", "--package"], stopsAtPackage: true, shortEquals: true },
  "uv tool run": {
    valueFlags: [
      "-w", "--with", "--with-editable", "--with-requirements", "-c", "--constraints", "--constraint", "-b", "--build-constraints", "--build-constraint", "--overrides", "--override",
      "--env-file", "--python-platform", "--torch-backend", "--index", "--default-index", "-i", "--index-url", "--extra-index-url", "-f", "--find-links", "--index-strategy", "--keyring-provider",
      "-P", "--upgrade-package", "--upgrade-group", "--resolution", "--prerelease", "--prerelease-package", "--fork-strategy", "--exclude-newer", "--exclude-newer-package", "--no-sources-package",
      "--reinstall-package", "--link-mode", "-C", "--config-setting", "--config-settings-package", "--no-build-isolation-package", "--no-build-package", "--no-binary-package", "--cache-dir",
      "--refresh-package", "-p", "--python", "--python-preference", "--preview-features", "--preview-feature", "--color", "--tls-ca-store", "--allow-insecure-host", "--directory", "--project", "--config-file",
    ],
    packageFlags: ["--from"],
    stopsAtPackage: true,
  },
  "pipx run": {
    valueFlags: ["--python-args", "--with", "--python", "--fetch-python", "-i", "--index-url", "--pip-args", "--cooldown", "--backend"],
    packageFlags: ["--spec"],
    localFlags: ["--path", "--pypackages"],
    stopsAtPackage: true,
  },
};

/** Commands that are a launcher only with these words behind them: `pnpm run` installs nothing. */
const SUBCOMMANDS: ReadonlyMap<string, readonly string[]> = new Map([
  ["pnpm", ["dlx"]],
  ["yarn", ["dlx"]],
  ["bun", ["x"]],
  ["uv", ["tool", "run"]],
  ["pipx", ["run"]],
]);

/**
 * The launcher that a command and its arguments start, and the arguments that are left for it:
 * `uv --directory /srv tool run pkg` is `uv tool run` with `pkg`.
 */
export function splitLauncher(command: string, args: readonly string[]): { launcher: string; args: readonly string[] } {
  const words = SUBCOMMANDS.get(command);
  if (!words) return { launcher: command, args };
  const launcher = [command, ...words].join(" ");
  const { valueFlags } = LAUNCHERS[launcher]!;
  let found = 0;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg !== "--" && arg.startsWith("-")) {
      if (valueFlags.includes(arg)) i++;
      continue;
    }
    if (arg !== words[found]) break;
    if (++found === words.length) return { launcher, args: args.slice(i + 1) };
  }
  return { launcher: command, args };
}

/** A package named by path, URL, git reference or variable is not something a version pins. */
const NOT_A_REGISTRY_NAME = /^[./~\\]|^[A-Za-z]:[\\/]|^[a-z][a-z0-9+.-]*:|\$\{|\.(?:tgz|tar\.gz|whl|js|mjs|cjs|py)$/i;
/** Longer than any package name with a version: npm allows 214 characters. */
const MAX_SPEC = 1000;
const EXACT_VERSION = /^v?\d+\.\d+(?:\.\d+)?(?:[-+.][0-9A-Za-z.+-]+)?$/;

/**
 * The packages a launcher is asked to install: every value of its package flag
 * (`npx -p a -p b cmd` installs both), else the first argument that is not a flag.
 */
export function launchedPackages(launcher: string, args: readonly string[]): string[] {
  const flags = LAUNCHERS[launcher];
  if (!flags) return [];
  const named: string[] = [];
  let positional: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--") {
      positional ??= args[i + 1];
      break;
    }
    const canBeInline = arg.startsWith("--") || (flags.shortEquals && /^-\w=/.test(arg));
    const [name, inline] = canBeInline && arg.includes("=") ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)] : [arg, undefined];
    if (flags.packageFlags.includes(name)) {
      const value = inline ?? args[++i];
      if (value !== undefined) named.push(value);
      continue;
    }
    if (flags.valueFlags.includes(name)) {
      if (inline === undefined) i++;
      continue;
    }
    if (flags.localFlags?.includes(name)) return [];
    if (arg.startsWith("-")) continue;
    positional ??= arg;
    if (flags.stopsAtPackage) break;
  }
  if (named.length) return named;
  return positional === undefined ? [] : [positional];
}

/** The first of `launchedPackages`, or undefined when the launcher installs nothing. */
export function launchedPackage(launcher: string, args: readonly string[]): string | undefined {
  return launchedPackages(launcher, args)[0];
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
  description: "A server is started with npx, pnpm dlx, yarn dlx, bunx, uvx, pipx run or a similar launcher and a package without an exact version, so each start may run new code",
  rationale:
    'The MCP guide on local server security says to install a specific version rather than "latest": a launcher given a bare package name downloads and runs whatever was published last.',
  source: "https://modelcontextprotocol.io/docs/2026-07-28/tutorials/security/local-server-security",
  checkedAt: "2026-12-26",
  kinds: MCP,
  check(file) {
    const findings: RuleFinding[] = [];
    for (const server of servers(tree(file))) {
      const command = member(server.value, "command")?.value;
      if (command?.type !== "string") continue;
      const program = command.value.replace(/^.*[\\/]/, "").replace(/\.(?:exe|cmd|bat)$/i, "").toLowerCase();
      const argsNode = member(server.value, "args")?.value;
      const allArgs = stringArgs(argsNode);
      if (!allArgs || !argsNode) continue;
      const { launcher, args } = splitLauncher(program, allArgs);
      for (const spec of launchedPackages(launcher, args)) {
        if (!spec.trim() || spec.length > MAX_SPEC || NOT_A_REGISTRY_NAME.test(spec) || isPinned(spec)) continue;
        const name = spec.replace(/(?!^)@[^@/]*$/, "").replace(/\s*[=<>~!^].*$/, "");
        const example = /^(?:uvx|uv tool run|pipx run)$/.test(launcher) ? `${name}==<version>` : `${name}@<version>`;
        findings.push(at(file, argsNode.start, `server "${server.key}": ${launcher} runs "${spec}" without an exact version; pin it (${example}) so a new release is not run unread`));
      }
    }
    return findings;
  },
};
