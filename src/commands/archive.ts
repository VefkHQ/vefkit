import { parseArgs } from "node:util";
import { runArchive } from "../archive/run.js";
import { ConfigError, loadConfig } from "../config.js";
import { isStarterSources } from "./init.js";
import type { Command } from "./types.js";

export const archiveCommand: Command = {
  name: "archive",
  summary: "Copy configured folders into a git archive repo, scan for secrets, commit",
  usage: `Usage: vefkit archive [options]

Copies the folders listed under "archive.sources" in vefkit.config.json into
your archive repo, scans the new and changed files for secrets, then commits.
The source folders are never modified.

Options:
  -n, --dry-run          show what would change, write nothing
  -m, --message <text>   commit message (default: "<area>: sync N files (+a ~m -d)")
      --index            include a browsable INDEX.md in the same commit
      --push             run "git push" after the commit
      --pull             run "git pull --rebase" before planning (dry run only says so)
  -c, --config <path>    config file (default: ./vefkit.config.json)
  -v, --verbose          list every file, including excluded ones
  -h, --help             show this help

Exit codes: 0 ok, 1 secret scan blocked the commit, 2 usage or config error,
            3 git or file system error`,

  async run({ argv, cwd, log }) {
    const { values } = parseArgs({
      args: argv,
      allowPositionals: false,
      options: {
        "dry-run": { type: "boolean", short: "n" },
        message: { type: "string", short: "m" },
        index: { type: "boolean" },
        push: { type: "boolean" },
        pull: { type: "boolean" },
        config: { type: "string", short: "c" },
        verbose: { type: "boolean", short: "v" },
        help: { type: "boolean", short: "h" },
      },
    });
    if (values.help) {
      log(this.usage);
      return 0;
    }

    const config = await loadConfig(cwd, values.config);
    if (!config.archive) {
      throw new ConfigError(`${config.file} has no "archive" section`);
    }
    const result = runArchive(
      config.archive,
      {
        dryRun: values["dry-run"],
        push: values.push,
        pull: values.pull,
        index: values.index,
        message: values.message,
        verbose: values.verbose,
        configFile: config.file,
        starterConfig: isStarterSources(config.archive.sources),
      },
      log,
    );
    return result.status === "blocked" ? 1 : 0;
  },
};
