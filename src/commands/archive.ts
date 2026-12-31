import { parseArgs } from "node:util";
import { runArchiveParallel } from "../archive/run.js";
import { ConfigError, loadConfig } from "../config.js";
import { isStarterSources } from "./init.js";
import { buildSecretRules } from "../archive/secrets.js";
import { archiveReport, parseFormat, toJson } from "../output.js";
import { archiveSarif } from "../sarif.js";
import type { Command, OptionSpec } from "./types.js";

const options = {
  "dry-run": { type: "boolean", short: "n" },
  message: { type: "string", short: "m" },
  index: { type: "boolean" },
  push: { type: "boolean" },
  pull: { type: "boolean" },
  config: { type: "string", short: "c", value: "file" },
  verbose: { type: "boolean", short: "v" },
  quiet: { type: "boolean", short: "q" },
  only: { type: "string", multiple: true },
  format: { type: "string", value: ["text", "json", "sarif"] },
  help: { type: "boolean", short: "h" },
} as const satisfies Readonly<Record<string, OptionSpec>>;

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
      --only <name>      run only the source with this "area" or "to"; repeatable
  -c, --config <path>    config file (default: ./vefkit.config.json)
  -v, --verbose          list every file, including excluded ones
  -q, --quiet            print only the commit and push lines, session rewrite
                         warnings and the secret report of a blocked run
      --format <text|json|sarif>
                         report for people (default), one JSON document,
                         or SARIF 2.1.0 for code scanning
  -h, --help             show this help

Exit codes: 0 ok, 1 secret scan blocked the commit, 2 usage or config error,
            3 git or file system error`,

  options,

  async run({ argv, cwd, log }) {
    const { values } = parseArgs({
      args: argv,
      allowPositionals: false,
      options,
    });
    if (values.help) {
      log(this.usage);
      return 0;
    }
    const format = parseFormat(values.format, ["text", "json", "sarif"]);
    if (values.quiet && values.verbose) throw new ConfigError("--quiet cannot be used with --verbose");

    const config = await loadConfig(cwd, values.config);
    if (!config.archive) {
      throw new ConfigError(`${config.file} has no "archive" section`);
    }
    const result = await runArchiveParallel(
      config.archive,
      {
        dryRun: values["dry-run"],
        push: values.push,
        pull: values.pull,
        index: values.index,
        message: values.message,
        verbose: values.verbose,
        quiet: values.quiet,
        ...(values.only ? { only: values.only } : {}),
        configFile: config.file,
        starterConfig: isStarterSources(config.archive.sources),
        ...(config.secrets ? { secrets: config.secrets } : {}),
      },
      // JSON mode prints one document: the progress lines are dropped, not mixed in
      format === "text" ? log : () => {},
    );
    if (format === "json") log(toJson(archiveReport(result, config.secrets?.disabledRules)));
    if (format === "sarif") log(archiveSarif(result, buildSecretRules(config.secrets)));
    return result.status === "blocked" ? 1 : 0;
  },
};
