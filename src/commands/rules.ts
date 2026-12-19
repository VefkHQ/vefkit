import { parseArgs } from "node:util";
import { SECRET_RULES } from "../archive/secrets.js";
import type { Command } from "./types.js";

export const rulesCommand: Command = {
  name: "rules",
  summary: "List the built-in secret rules",
  usage: `Usage: vefkit rules [options]

Prints the secret rules that "vefkit archive" scans for, one per line.

Options:
      --format <text|json>  aligned text (default), or JSON with each rule's pattern
  -h, --help                show this help`,

  async run({ argv, log }) {
    const { values } = parseArgs({
      args: argv,
      allowPositionals: false,
      options: {
        format: { type: "string" },
        help: { type: "boolean", short: "h" },
      },
    });
    if (values.help) {
      log(this.usage);
      return 0;
    }

    const format = values.format ?? "text";
    if (format !== "text" && format !== "json") {
      const err = new Error(`--format must be "text" or "json" (got "${format}")`) as Error & { code?: string };
      err.code = "ERR_PARSE_ARGS_INVALID_OPTION_VALUE";
      throw err;
    }

    if (format === "json") {
      const rules = SECRET_RULES.map((rule) => ({
        id: rule.id,
        description: rule.description,
        pattern: rule.regex.source,
      }));
      log(JSON.stringify(rules, null, 2));
      return 0;
    }

    const width = Math.max(...SECRET_RULES.map((rule) => rule.id.length));
    for (const rule of SECRET_RULES) log(`${rule.id.padEnd(width)}  ${rule.description}`);
    return 0;
  },
};
