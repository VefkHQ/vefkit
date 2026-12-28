import type { LintRule } from "../types.js";
import { AGENT_RULES } from "./agent.js";
import { MCP_RULES } from "./mcp.js";
import { broadRootRule } from "./mcp-roots.js";
import { unpinnedPackage } from "./mcp-packages.js";
import { MEMORY_RULES } from "./memory.js";
import { noSecrets } from "./no-secrets.js";
import { SECURITY_RULES } from "./security.js";
import { SETTINGS_RULES } from "./settings.js";
import { SKILL_RULES } from "./skill.js";

/** Every built-in lint rule, in the order the README lists them. */
export const LINT_RULES: readonly LintRule[] = [noSecrets, ...MEMORY_RULES, ...SKILL_RULES, ...AGENT_RULES, ...MCP_RULES, unpinnedPackage, broadRootRule, ...SETTINGS_RULES, ...SECURITY_RULES];
