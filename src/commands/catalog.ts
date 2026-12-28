import { parseArgs } from "node:util";
import { ArchiveIndex, INDEX, reportIndex } from "../archive/catalog.js";
import { GitError, isGitRepo } from "../archive/git.js";
import { buildSecretRules, disabledRulesNotice } from "../archive/secrets.js";
import { ConfigError, loadConfig } from "../config.js";
import type { Command, OptionSpec } from "./types.js";

const options = {
  "dry-run": { type: "boolean", short: "n" },
  config: { type: "string", short: "c", value: "file" },
  help: { type: "boolean", short: "h" },
} as const satisfies Readonly<Record<string, OptionSpec>>;

export const indexCommand: Command = {
  name: "index",
  summary: "Write a browsable INDEX.md from the archive folders",
  usage: `Usage: vefkit index [options]

List archived files by area and date in INDEX.md at the archive root.
Reads the configured targets only. Does not stage or commit the result.

Options:
  -n, --dry-run        count entries by area and scan the index without writing
  -c, --config <path>  config file (default: ./vefkit.config.json)
  -h, --help           show this help

Exit codes: 0 ok, 1 secret scan blocked the index, 2 usage or config error,
            3 git or file system error`,

  options,

  async run({ argv, cwd, log }) {
    const { values } = parseArgs({
      args: argv,
      options,
    });
    if (values.help) {
      log(this.usage);
      return 0;
    }
    const { archive, file, secrets } = await loadConfig(cwd, values.config);
    if (!archive) throw new ConfigError(`${file} has no "archive" section`);
    if (!isGitRepo(archive.repo)) throw new GitError("archive repo is not a git repository: " + archive.repo);
    const weakened = disabledRulesNotice(secrets);
    if (weakened) log(`! ${weakened}`);
    const index = new ArchiveIndex(archive, undefined, buildSecretRules(secrets));
    const page = index.render();
    if (page.findings.length) {
      log("Secret scan blocked " + INDEX + ". No files were written.");
      for (const f of page.findings) log(`    line ${f.line}, col ${f.column}: ${f.description} [${f.rule}]  ${f.preview}`);
      return 1;
    }
    if (values["dry-run"]) log("Dry run. No files written.");
    else index.write(page);
    reportIndex(page, log);
    return 0;
  },
};
