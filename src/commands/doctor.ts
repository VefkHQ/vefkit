import { accessSync, constants, lstatSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import * as git from "../archive/git.js";
import { ConfigError, expandHome, loadConfig, type VefkitConfig } from "../config.js";
import { sessionLocations } from "../session-locations.js";
import { openSessionFolders } from "../session-permissions.js";
import type { Command, OptionSpec } from "./types.js";

/** Oldest supported Node major version; the same as `engines.node` in package.json. */
export const MIN_NODE_MAJOR = 20;

export interface DoctorCheck {
  /** "ok" passes, "fail" makes the command exit 1, "note" is advice that does not fail */
  status: "ok" | "fail" | "note";
  label: string;
  /** what to do about it; only for "fail" and "note" */
  hint?: string;
  /** a note the summary line counts: something is not reaching the remote */
  attention?: boolean;
}

export interface DoctorOptions {
  cwd: string;
  /** explicit config path (`--config`) */
  config?: string;
  /** the home whose session folders get a permission check; left out, the check does not run */
  home?: string;
  /** environment for that check (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`); default none */
  env?: NodeJS.ProcessEnv;
  /** injected in tests; default `process.platform` */
  platform?: string;
  /** injected in tests; default `process.versions.node` */
  nodeVersion?: string;
  /** injected in tests; default asks the installed git */
  gitVersion?: () => string | null;
}

/** A path as one word of a POSIX shell command. */
function shellQuote(text: string): string {
  return `'${text.replaceAll("'", `'\\''`)}'`;
}

function checkSource(from: string): DoctorCheck {
  // lstat on purpose: `vefkit archive` never follows a symlinked source root
  const link = lstatSync(from, { throwIfNoEntry: false });
  if (!link) {
    return { status: "fail", label: `source ${from} does not exist`, hint: `create the folder, or fix "from" in the config` };
  }
  if (link.isSymbolicLink()) {
    return { status: "fail", label: `source ${from} is a symlink`, hint: `vefkit does not follow symlinks; set "from" to the real folder` };
  }
  if (!statSync(from).isDirectory()) {
    return { status: "fail", label: `source ${from} is not a folder`, hint: `"from" must be a folder` };
  }
  try {
    accessSync(from, constants.R_OK | constants.X_OK);
  } catch {
    return { status: "fail", label: `source ${from} cannot be read`, hint: `check the folder's permissions` };
  }
  return { status: "ok", label: `source ${from}` };
}

/**
 * Checks everything `vefkit archive` needs, without copying or changing anything.
 * Every check runs even when an earlier one failed, so one run shows all problems;
 * checks that depend on a failed one are left out.
 */
export async function runDoctor(options: DoctorOptions): Promise<DoctorCheck[]> {
  const checks: DoctorCheck[] = [];

  const node = options.nodeVersion ?? process.versions.node;
  const major = Number(node.split(".")[0]);
  checks.push(
    major >= MIN_NODE_MAJOR
      ? { status: "ok", label: `Node ${node}` }
      : { status: "fail", label: `Node ${node} is too old`, hint: `vefkit needs Node ${MIN_NODE_MAJOR} or newer` },
  );

  const gitFound = (options.gitVersion ?? git.gitVersion)();
  checks.push(
    gitFound !== null
      ? { status: "ok", label: `git ${gitFound}` }
      : { status: "fail", label: "git is not installed or not on PATH", hint: "install git: https://git-scm.com/downloads" },
  );

  // Transcripts hold whatever was pasted into a session. Only the mode bits are read; nothing is changed.
  if (options.home !== undefined) {
    for (const { name, folder, open } of openSessionFolders(options.home, options.env ?? {}, options.platform)) {
      checks.push({
        status: "note",
        attention: true,
        label: `${name} sessions in ${folder} can be read by ${open.join(" and ")} on this machine`,
        hint: `sessions can hold pasted secrets; closing the folder is enough to keep them to your user: chmod 700 ${shellQuote(folder)}`,
      });
    }
  }

  let config: VefkitConfig;
  try {
    config = await loadConfig(options.cwd, options.config);
  } catch (err) {
    const [first, ...rest] = (err as Error).message.split("\n");
    checks.push({ status: "fail", label: `config: ${first}`, hint: rest.map((l) => l.trim()).join("; ") || undefined });
    return checks;
  }
  if (!config.archive) {
    checks.push({ status: "fail", label: `config ${config.file} has no "archive" section`, hint: `add "archive" with "sources"; see the README` });
    return checks;
  }
  checks.push({ status: "ok", label: `config ${config.file}` });

  const repo = config.archive.repo;
  if (gitFound !== null) {
    if (!git.isGitRepo(repo)) {
      checks.push({ status: "fail", label: `archive repo ${repo} is not a git repository`, hint: `run "git init" there, or fix "repo" in the config` });
    } else {
      checks.push({ status: "ok", label: `archive repo ${repo}` });
      if (git.remotes(repo).length === 0) {
        checks.push({ status: "note", label: "the archive repo has no remote", hint: `"vefkit archive --push" needs one: git remote add origin <url>` });
      } else {
        // a scheduled run whose push fails keeps committing; this is where the owner sees it
        const tracked = git.upstream(repo);
        const waiting = git.unpushed(repo);
        if (!git.hasCommits(repo)) {
          // before the first commit there is nothing to push, so nothing to say
        } else if (git.currentBranch(repo) === null) {
          checks.push({
            status: "note",
            attention: true,
            label: "HEAD is detached: the archive repo is on no branch",
            hint: `commits made here belong to no branch and "vefkit archive --push" has nothing to push to; switch to a branch first: git switch <branch>`,
          });
        } else if (tracked === null) {
          checks.push({
            status: "note",
            attention: true,
            label: "the current branch has no upstream",
            hint: `"vefkit archive --push" needs one; run once: git push -u <remote> <branch>`,
          });
        } else if (waiting !== null && waiting > 0) {
          checks.push({
            status: "note",
            attention: true,
            label: `${waiting} ${waiting === 1 ? "commit is" : "commits are"} not pushed to ${tracked}`,
            hint: `the last push did not happen or failed; run "git push" in the archive repo to see why`,
          });
        }
      }
    }
  }

  for (const source of config.archive.sources) checks.push(checkSource(source.from));
  return checks;
}

const MARK = { ok: "✓", fail: "✗", note: "!" } as const;

const options = {
  config: { type: "string", short: "c", value: "file" },
  sessions: { type: "boolean" },
  home: { type: "string", value: "file" },
  help: { type: "boolean", short: "h" },
} as const satisfies Readonly<Record<string, OptionSpec>>;

export const doctorCommand: Command = {
  name: "doctor",
  summary: "Check the archive setup or locate local agent sessions",
  usage: `Usage: vefkit doctor [options]
       vefkit doctor --sessions [--home <folder>]

Checks what "vefkit archive" needs and prints one line per check:
Node version, git, the config file, the archive repo and every source folder.
Nothing is copied, changed or committed.

Options:
  -c, --config <path>  config file (default: ./vefkit.config.json)
      --sessions       show where agents save sessions (no config or git needed)
      --home <folder>  check defaults in a backed-up home, ignoring live overrides
  -h, --help           show this help

Exit codes: 0 everything is fine, 1 at least one check failed, 2 usage error.
A line that starts with "!" is advice and does not fail the command.`,

  options,

  async run({ argv, cwd, log, home: givenHome }) {
    const { values } = parseArgs({
      args: argv,
      options,
    });
    if (values.help) {
      log(this.usage);
      return 0;
    }

    if (values.sessions) {
      if (values.config !== undefined) throw new ConfigError("--sessions cannot be used with --config");
      let home = homedir();
      if (values.home !== undefined) {
        home = path.resolve(cwd, expandHome(values.home));
        if (!values.home.trim() || !lstatSync(home, { throwIfNoEntry: false })?.isDirectory()) {
          throw new ConfigError("--home must point to an existing directory. Symlinks are skipped.");
        }
        log("Checking default paths only. Local environment overrides are ignored.");
      }
      const stores = sessionLocations(home, values.home === undefined ? process.env : {});
      const width = Math.max(...stores.map((s) => s.name.length));
      for (const { name, location, status } of stores) {
        const label = name.padEnd(width) + "  " + location;
        log(status === "found" ? "✓ " + label : `! ${label} (${status})`);
      }
      log("Checked file names only. A match does not imply archive support.");
      if (values.home === undefined) log("Confirm the active OpenCode database with opencode debug paths db.");
      return 0;
    }
    if (values.home !== undefined) throw new ConfigError("--home requires --sessions");

    const checks = await runDoctor({ cwd, config: values.config, home: givenHome ?? homedir(), env: process.env });
    for (const check of checks) {
      log(`${MARK[check.status]} ${check.label}`);
      if (check.hint) log(`    ${check.hint}`);
    }
    const failed = checks.filter((c) => c.status === "fail").length;
    log("");
    // once one note needs a look, the count is every line marked "!", so that it matches what is on screen
    const attention = checks.some((c) => c.attention) ? checks.filter((c) => c.status === "note").length : 0;
    if (failed) log(`${failed} problem${failed === 1 ? "" : "s"} found.`);
    // a note that says the remote is not getting the commits is not "all good", and not an error either
    else if (attention) log(`No errors, ${attention} note${attention === 1 ? "" : "s"} to look at.`);
    else log(`All good. Next: vefkit archive --dry-run`);
    return failed ? 1 : 0;
  },
};
