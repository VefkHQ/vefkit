import { gunzipSync } from "node:zlib";
import { TextDecoder } from "node:util";

/**
 * Secret detection for `vefkit archive`.
 *
 * Deliberately small and dependency-free: a list of high-signal token formats
 * plus one generic "key = 'long value'" rule. It is a safety net in front of
 * the commit, not a replacement for a dedicated scanner.
 */

export interface SecretRule {
  id: string;
  description: string;
  regex: RegExp;
  /** capture group that holds the secret itself (default: whole match) */
  group?: number;
  ignore?: (value: string) => boolean;
  /** official vendor page for revoking or rotating this credential */
  rotate?: string;
}

export interface SecretFinding {
  rule: string;
  description: string;
  line: number;
  /** redacted excerpt, safe to print */
  preview: string;
  /** official vendor page for revoking or rotating this credential */
  rotate?: string;
}

/** Put this marker on a line to accept a known false positive. */
export const ALLOW_MARKER = "vefkit-allow";
/** Put this marker on the line above to accept a known false positive on the next line only. */
export const ALLOW_NEXT_LINE_MARKER = "vefkit-allow-next-line";

function hasSameLineAllow(line: string): boolean {
  return line.replaceAll(ALLOW_NEXT_LINE_MARKER, "").includes(ALLOW_MARKER);
}

export const SECRET_RULES: readonly SecretRule[] = [
  {
    id: "private-key",
    description: "Private key block",
    regex: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g,
  },
  {
    id: "aws-access-key",
    description: "AWS access key ID",
    regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    rotate: "https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_access-keys.html",
  },
  {
    id: "github-token",
    description: "GitHub token",
    regex: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})\b/g,
    rotate: "https://github.com/settings/tokens",
  },
  {
    id: "anthropic-key",
    description: "Anthropic API key",
    regex: /\bsk-ant-[A-Za-z0-9_-]{24,}/g,
    rotate: "https://console.anthropic.com/settings/keys",
  },
  {
    id: "openai-key",
    description: "OpenAI API key",
    regex: /\bsk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{24,}|\bsk-[A-Za-z0-9]{20}T3BlbkFJ[A-Za-z0-9]{20}\b/g,
    rotate: "https://platform.openai.com/api-keys",
  },
  {
    id: "google-api-key",
    description: "Google API key",
    regex: /\bAIza[0-9A-Za-z_-]{35}\b/g,
    rotate: "https://console.cloud.google.com/apis/credentials",
  },
  {
    id: "slack-token",
    description: "Slack token",
    regex: /\bxox[abeprs]-[A-Za-z0-9-]{10,}/g,
    rotate: "https://api.slack.com/apps",
  },
  {
    id: "slack-webhook",
    description: "Slack webhook URL",
    regex: /https:\/\/hooks\.slack\.com\/services\/T[A-Za-z0-9]+\/B[A-Za-z0-9]+\/[A-Za-z0-9]+/g,
    rotate: "https://api.slack.com/apps",
  },
  {
    id: "discord-webhook",
    description: "Discord webhook URL",
    regex: /https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks\/\d{17,20}\/([A-Za-z0-9_-]{60,70})(?![A-Za-z0-9_-])/g,
    group: 1,
    rotate: "https://discord.com/developers/docs/resources/webhook",
  },
  {
    id: "stripe-key",
    description: "Stripe live key",
    regex: /\b(?:sk|rk)_live_[A-Za-z0-9]{20,}\b/g,
    rotate: "https://dashboard.stripe.com/apikeys",
  },
  {
    id: "npm-token",
    description: "npm access token",
    regex: /\bnpm_[A-Za-z0-9]{36}\b/g,
    rotate: "https://www.npmjs.com/settings/tokens",
  },
  {
    id: "twilio-key",
    description: "Twilio API key SID",
    regex: /\bSK[0-9a-fA-F]{32}\b/g,
    rotate: "https://console.twilio.com/us1/account/keys-credentials/api-keys",
  },
  {
    id: "telegram-bot-token",
    description: "Telegram bot token",
    regex: /\b\d{8,10}:[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])/g,
    rotate: "https://core.telegram.org/bots#how-do-i-create-a-bot",
  },
  {
    id: "jwt",
    description: "JSON Web Token",
    regex: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  },
  {
    id: "url-credentials",
    description: "Password inside a URL",
    regex: /\b[a-z][a-z0-9+.-]{0,31}:\/\/[^\s:/@'"]+:([^\s:/@'"]{6,})@[^\s/'"]+/gi,
    group: 1,
  },
  {
    id: "generic-secret",
    description: "Hard-coded secret assignment",
    regex:
      /\b[A-Za-z0-9_.-]{0,64}(?:api[_-]?key|secret|token|passwd|password|private[_-]?key)[A-Za-z0-9_.-]{0,64}["']?\s*[:=]\s*["']([^"'\s]{16,})["']/gi,
    group: 1,
  },
  {
    id: "env-secret",
    description: "Hard-coded secret in an env assignment",
    regex:
      /\b(?=(?:\w+_)?(?:key|secret|token|password|passwd)(?:_|=))\w+=([^\s"'`]{12,})/gi,
    group: 1,
    ignore: isEnvReference,
  },
];

const PLACEHOLDER =
  /^(?:x+|\*+|\.+|<.*>|\$\{.*\}|\{\{.*\}\}|%.*%)$|your[_-]|example|placeholder|changeme|change[_-]me|redacted|dummy|sample|process\.env|os\.environ|xxxx/i;

function looksLikePlaceholder(value: string): boolean {
  if (PLACEHOLDER.test(value)) return true;
  // a single repeated character or a plain word is not a secret
  return new Set(value).size < 6;
}

function isEnvReference(value: string): boolean {
  if (value.startsWith("$") || value.endsWith("()")) return true;
  if (/^\d+$/.test(value) || /^[a-z_.]+(?:_v\d+)?$/.test(value)) return true;
  if (/^(?:[.~\\/]|[A-Za-z]:[\\/])/.test(value)) return true;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return !value.includes("@");
  return !value.includes("@") && /[\\/]/.test(value) && /\.[A-Za-z0-9]{1,6}$/.test(value);
}

function redact(secret: string): string {
  const head = secret.slice(0, Math.min(4, Math.floor(secret.length / 4)));
  return `${head}${"*".repeat(8)} (${secret.length} chars)`;
}

/** True when the buffer looks like binary data (NUL byte in the first 8 KB). */
export function isBinary(buf: Uint8Array): boolean {
  const end = Math.min(buf.length, 8192);
  for (let i = 0; i < end; i++) if (buf[i] === 0) return true;
  return false;
}

export function scanText(text: string, rules: readonly SecretRule[] = SECRET_RULES): SecretFinding[] {
  const findings: SecretFinding[] = [];
  const lines = text.split(/\r\n|\r|\n/);
  let allowNextLine = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const skipThisLine = allowNextLine || hasSameLineAllow(line);
    allowNextLine = line.includes(ALLOW_NEXT_LINE_MARKER);
    if (skipThisLine) continue;
    const seen = new Set<string>();
    for (const rule of rules) {
      rule.regex.lastIndex = 0;
      for (const m of line.matchAll(rule.regex)) {
        const secret = m[rule.group ?? 0] ?? m[0];
        if (rule.group !== undefined && looksLikePlaceholder(secret)) continue;
        if (rule.ignore?.(secret)) continue;
        // report each secret once per line, by the most specific rule
        if (seen.has(secret) || [...seen].some((s) => s.includes(secret) || secret.includes(s))) continue;
        seen.add(secret);
        findings.push({
          rule: rule.id,
          description: rule.description,
          line: i + 1,
          preview: redact(secret),
          ...(rule.rotate ? { rotate: rule.rotate } : {}),
        });
      }
    }
  }
  return findings;
}

/** Decodes a text file (UTF-16 with a BOM, UTF-8 otherwise), or null for binary data. */
export function decodeText(buf: Uint8Array): string | null {
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder("utf-16le").decode(buf);
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder("utf-16be").decode(buf);
  if (isBinary(buf)) return null;
  // TextDecoder strips a UTF-8 BOM
  return new TextDecoder("utf-8").decode(buf);
}

export interface FileScan {
  findings: SecretFinding[];
  /** why the file could not be read, or null when it was scanned */
  unscanned: string | null;
}

/**
 * Scans the bytes of one file to be archived. Gzip is opened in memory first, up
 * to `maxBytes` of output, so a compressed note is scanned like a plain one. A
 * file that cannot be read (binary, corrupt, or over the size limit once
 * decompressed) is reported as unscanned instead of passing silently.
 */
export function scanFile(buf: Uint8Array, maxBytes: number): FileScan {
  let content = buf;
  if (buf[0] === 0x1f && buf[1] === 0x8b) {
    try {
      content = gunzipSync(buf, { maxOutputLength: maxBytes });
    } catch {
      return { findings: [], unscanned: "gzip file that is corrupt or larger than the size limit once decompressed" };
    }
  }
  const text = decodeText(content);
  if (text === null) return { findings: [], unscanned: "binary" };
  return { findings: scanText(text), unscanned: null };
}

export function scanBuffer(buf: Uint8Array): SecretFinding[] {
  const text = decodeText(buf);
  return text === null ? [] : scanText(text);
}
