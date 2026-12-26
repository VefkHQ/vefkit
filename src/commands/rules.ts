import { parseArgs } from "node:util";
import { SECRET_RULES } from "../archive/secrets.js";
import { LINT_RULES } from "../lint/rules/index.js";
import { defaultSeverity } from "../lint/types.js";
import type { Command, OptionSpec } from "./types.js";

const options = {
  format: { type: "string", value: ["text", "json"] },
  lint: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const satisfies Readonly<Record<string, OptionSpec>>;

export const rulesCommand: Command = {
  name: "rules",
  summary: "List the built-in secret rules",
  usage: `Usage: vefkit rules [options]

Prints the secret rules that "vefkit archive" scans for, one per line.

Options:
      --lint                list the "vefkit lint" rules instead: id, default
                            severity, the document each one enforces and the
                            day it was last compared with it
      --format <text|json>  aligned text (default), or JSON with each rule's pattern
                            and rotate link (null if unavailable)
  -h, --help                show this help`,

  options,

  async run({ argv, log }) {
    const { values } = parseArgs({
      args: argv,
      allowPositionals: false,
      options,
    });
    if (values.help) {
      log(this.usage);
      return 0;
    }

    const format = values.format ?? "text";
    if (format !== "text" && format !== "json") {
      throw Object.assign(new Error(`--format must be "text" or "json" (got "${format}")`), {
        code: "ERR_PARSE_ARGS_INVALID_OPTION_VALUE",
      });
    }

    if (values.lint) {
      if (format === "json") {
        log(
          JSON.stringify(
            LINT_RULES.map((rule) => ({
              id: rule.id,
              default: defaultSeverity(rule),
              description: rule.description,
              rationale: rule.rationale,
              advisory: rule.advisory === true,
              source: rule.source ?? null,
              checkedAt: rule.checkedAt ?? null,
            })),
            null,
            2,
          ),
        );
        return 0;
      }
      const idWidth = Math.max(...LINT_RULES.map((rule) => rule.id.length));
      for (const rule of LINT_RULES) {
        const origin = rule.advisory ? "advisory, no vendor source" : `${rule.source} (checked ${rule.checkedAt})`;
        log(`${rule.id.padEnd(idWidth)}  ${defaultSeverity(rule).padEnd(7)}  ${origin}`);
      }
      return 0;
    }

    if (format === "json") {
      const rules = SECRET_RULES.map((rule) => ({
        id: rule.id,
        description: rule.description,
        pattern: rule.regex.source,
        rotate: rule.rotate ?? null,
      }));
      log(JSON.stringify(rules, null, 2));
      return 0;
    }

    const width = Math.max(...SECRET_RULES.map((rule) => rule.id.length));
    for (const rule of SECRET_RULES) log(`${rule.id.padEnd(width)}  ${rule.description}`);
    return 0;
  },
};
