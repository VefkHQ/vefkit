import { scanText } from "../../archive/secrets.js";
import type { LintRule } from "../types.js";

/**
 * The secret rules of `vefkit archive`, applied to agent files. The value is
 * never printed. Memory files (with GEMINI.md and the Copilot
 * instructions) and `.mcp.json` have their own rules
 * (`memory/no-secrets`, `mcp/hard-coded-secret`), so one secret is reported once.
 */
export const noSecrets: LintRule = {
  id: "no-secrets",
  severity: "error",
  description: "A credential is written in a skill, a settings file or a .claude Markdown file",
  rationale:
    "A credential in a skill, a settings file or a .claude document is read by every agent session and travels with the repository.",
  source: "https://cwe.mitre.org/data/definitions/798.html",
  checkedAt: "2026-12-22",
  kinds: ["skill", "settings", "plugin-hooks", "agent", "doc"],
  check(file) {
    return scanText(file.text).map((finding) => ({
      line: finding.line,
      message: `${finding.description} [${finding.rule}] ${finding.preview}; remove it from the file and rotate it`,
    }));
  },
};
