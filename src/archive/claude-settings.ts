import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { decodeText, hasAllowMarker, matchesAllowPatterns, type SecretFinding } from "./secrets.js";

/**
 * Claude Code saves "Don't ask again" approvals as command strings under
 * `permissions.allow`. A command can carry a credential (for example an
 * `Authorization: Bearer …` header) that the ordinary secret rules do not
 * recognise, so those entries get a dedicated check of their own.
 *
 * This is not a new secret rule: it is a check on approved *commands* in these
 * two config files, kept separate from SECRET_RULES (which are tracked in
 * their own issues). The files are read only; they are never rewritten.
 */

/** The two files Claude Code reads settings from, in precedence order. */
export const CLAUDE_SETTINGS_FILES: readonly string[] = [
  ".claude/settings.local.json",
  ".claude/settings.json",
];

/** Settings are configuration, not content: bound what we parse. */
export const MAX_CLAUDE_SETTINGS_SIZE = 1024 * 1024;

/** Id used in reports, baselines, `secrets.disabledRules` and SARIF. */
export const CLAUDE_PERMISSION_RULE_ID = "claude-permission-allow";
export const CLAUDE_PERMISSION_DESCRIPTION = "Approved command embeds an inline Authorization credential";

/**
 * An inline Authorization credential is high-signal in an approved command and
 * is not covered by the general rules. Capture only to measure the value: the
 * command itself and the credential are never printed.
 */
const INLINE_AUTHORIZATION = /\bAuthorization\s*:\s*(Bearer|Basic)\s+([^\s"'\\`,;|&)]{8,})/i;

/** `$GITHUB_TOKEN`, `${TOKEN}` and `<YOUR_TOKEN>` are references, not secrets. */
const IS_REFERENCE = /^[$<]/;

export interface ClaudePermissionGroup {
  /** settings file, relative to the folder that was scanned */
  file: string;
  findings: SecretFinding[];
}

export interface ClaudePermissionScan {
  groups: ClaudePermissionGroup[];
  /** findings dropped by `secrets.allowPatterns` */
  suppressed: number;
}

export interface ClaudePermissionOptions {
  /** digests already reported by the ordinary scan of a given settings file */
  seenDigests?: (file: string) => ReadonlySet<string>;
  /** compiled `secrets.allowPatterns` */
  allow?: readonly RegExp[];
}

/** True for `.claude/settings.json` and `.claude/settings.local.json`, in any folder; `rel` is `/`-separated. */
export function isClaudeSettingsPath(rel: string): boolean {
  return CLAUDE_SETTINGS_FILES.some((file) => rel === file || rel.endsWith(`/${file}`));
}

/**
 * Checks every `permissions.allow` string in the bytes of one settings file as
 * its own unit. Findings carry the key path (`permissions.allow[0]`) and the
 * SHA-256 `digest` of the matched value (for `scan --write-baseline`) instead
 * of a line number, and a preview that contains neither the command nor the
 * credential. Environment-variable and placeholder references are not
 * findings, values already reported by another rule are not repeated, and
 * `vefkit-allow` inside an entry accepts a known false positive. Oversized or
 * malformed content gives no findings: the ordinary file scan still applies
 * the secret rules to its text.
 */
export function checkClaudeSettings(
  buf: Uint8Array,
  options: { seenDigests?: ReadonlySet<string>; allow?: readonly RegExp[] } = {},
): { findings: SecretFinding[]; suppressed: number } {
  const findings: SecretFinding[] = [];
  let suppressed = 0;
  const none = { findings, suppressed };
  if (buf.length > MAX_CLAUDE_SETTINGS_SIZE) return none;
  const text = decodeText(buf);
  if (text === null) return none;
  let settings: unknown;
  try {
    settings = JSON.parse(text);
  } catch {
    return none;
  }
  if (typeof settings !== "object" || settings === null || Array.isArray(settings)) return none;
  const permissions = (settings as Record<string, unknown>)["permissions"];
  if (typeof permissions !== "object" || permissions === null || Array.isArray(permissions)) return none;
  const allow = (permissions as Record<string, unknown>)["allow"];
  if (!Array.isArray(allow)) return none;

  allow.forEach((entry, index) => {
    if (typeof entry !== "string") return;
    // An entry has no line number, so `vefkit-allow` in the entry string is
    // the per-entry way out for a known false positive.
    if (hasAllowMarker(entry)) return;
    const match = INLINE_AUTHORIZATION.exec(entry);
    if (!match) return;
    const [, scheme, value] = match;
    if (IS_REFERENCE.test(value!)) return;
    const digest = createHash("sha256").update(value!).digest("hex");
    // `bearer-token` and the other rules already report this value by line.
    if (options.seenDigests?.has(digest)) return;
    if (matchesAllowPatterns(value!, options.allow)) {
      suppressed++;
      return;
    }
    findings.push({
      rule: CLAUDE_PERMISSION_RULE_ID,
      description: `Approved command embeds an inline Authorization ${scheme} credential`,
      line: 0,
      column: 0,
      preview: `Authorization ${scheme} ******** (${value!.length} chars)`,
      digest,
      entry: `permissions.allow[${index}]`,
    });
  });
  return { findings, suppressed };
}

/**
 * Runs `checkClaudeSettings` on the settings files of `folder`. A missing or
 * unreadable file is skipped.
 */
export function scanClaudePermissions(
  folder: string,
  options: ClaudePermissionOptions = {},
): ClaudePermissionScan {
  const groups: ClaudePermissionGroup[] = [];
  let suppressed = 0;
  for (const rel of CLAUDE_SETTINGS_FILES) {
    const abs = path.join(folder, rel);
    let buf: Buffer;
    try {
      // stat throws too when a folder above the file cannot be entered
      const stat = statSync(abs, { throwIfNoEntry: false });
      if (!stat || !stat.isFile() || stat.size > MAX_CLAUDE_SETTINGS_SIZE) continue;
      buf = readFileSync(abs);
    } catch {
      continue;
    }
    const checked = checkClaudeSettings(buf, { seenDigests: options.seenDigests?.(rel), allow: options.allow });
    suppressed += checked.suppressed;
    if (checked.findings.length) groups.push({ file: rel, findings: checked.findings });
  }
  return { groups, suppressed };
}
