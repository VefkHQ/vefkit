import { createHash } from "node:crypto";
import { TextDecoder } from "node:util";
import { base64Texts, DEFAULT_DECODE_DEPTH, newDecodeBudget, wrappedBase64, type DecodeBudget } from "./base64.js";
import { isOfficeText, officeText } from "./office-text.js";
import { isTar, readTar } from "./tar.js";
import { canUnpackZstd, unpack } from "./unpack.js";
import { isZip, readZip } from "./zip.js";
import { printable } from "../printable.js";

/**
 * Secret detection for `vefkit archive`.
 *
 * Deliberately small and dependency-free: a list of high-signal token formats
 * plus two generic rules: "key = 'long value'" and an unquoted KEY=value. It is a safety net in front of
 * the commit, not a replacement for a dedicated scanner.
 */

export interface SecretRule {
  id: string;
  description: string;
  regex: RegExp;
  /**
   * Matches every text that `regex` matches in, and is much cheaper to look for. Without the `g` flag.
   * For a rule that starts at a common word and so tries nearly every one. Of a list, one has to match.
   * Cheapest is a gate that starts at a rare character and looks back from there: `=(?<=TOKEN=)`.
   */
  gate?: RegExp | readonly RegExp[];
  /** capture group that holds the secret itself (default: whole match) */
  group?: number;
  /** fixed, public prefix that may be shown in a redacted preview; nothing else is ever shown */
  previewPrefix?: string;
  /** official vendor page for revoking or rotating this credential */
  rotate?: string;
  /** `secrets.allowPatterns` of the config: a value that matches one is not a finding */
  allow?: readonly RegExp[];
  /** a check the regex cannot make; a match it refuses is not a finding. It must never print or keep the value. */
  accept?: (value: string, match: string) => boolean;
  /** the value can stand on the line after its name: such a line is also read together with the one above it */
  pair?: RegExp;
}

export interface SecretFinding {
  rule: string;
  description: string;
  line: number;
  /** redacted excerpt, safe to print */
  preview: string;
  /** SHA-256 of the matched text, for `scan --write-baseline`; never printed or serialised by a report */
  digest?: string;
  /** official vendor page for revoking or rotating this credential */
  rotate?: string;
  /**
   * Key path for a finding in a structured config (e.g. `permissions.allow[0]`).
   * When set, reports show this instead of a file line number.
   */
  entry?: string;
  /** name of the file inside a ZIP container or a tar archive (e.g. `word/document.xml`); `line` is then a line of that file */
  member?: string;
}

/** Where a finding is, for a text report: a key path, or a line, in a file or in a file inside a container. */
export function findingPlace(finding: SecretFinding): string {
  if (finding.entry) return finding.entry;
  return finding.member === undefined ? `line ${finding.line}` : `${printable(redactText(finding.member))} line ${finding.line}`;
}

/** Put this marker on a line to accept a known false positive. */
export const ALLOW_MARKER = "vefkit-allow";
/** Put this marker on the line above to accept a known false positive on the next line only. */
export const ALLOW_NEXT_LINE_MARKER = "vefkit-allow-next-line";

// A marker counts only as a whole word: "vefkit-allowed" in a sentence is not
// one, while "<!--vefkit-allow-->" is.
const SAME_LINE_ALLOW = new RegExp(`(?<!\\w-?)${ALLOW_MARKER}(?!-?\\w)`);
const NEXT_LINE_ALLOW = new RegExp(`(?<!\\w-?)${ALLOW_NEXT_LINE_MARKER}(?!-?\\w)`);

/** True when a single line carries a whole-word `vefkit-allow` marker. */
export function hasAllowMarker(line: string): boolean {
  return SAME_LINE_ALLOW.test(line);
}

/**
 * Where a command name is the command and not a word: at the start of a line
 * (after a prompt or a list dash), after `;`, `|`, `&`, `(`, a backtick or a
 * quote, after the colon of `run:` or `command:`, or after `RUN`. `sudo`,
 * `env NAME=value`, `docker exec <container>` and a path may come before the
 * name. A file name (`mysql.tgz`), the value of `--name` or an image name is
 * none of these.
 */
const COMMAND_START = String.raw`(?:^\s*|[;|&(\x60"']\s*|:\s+|\bRUN\s+)(?:[$#>-]\s+)?(?:sudo\s+(?:-\w+\s+)*)?(?:env\s+(?:[A-Za-z_]\w*=\S*\s+)+)?(?:docker\s+(?:compose\s+)?exec\s+(?:-\S+\s+)*\S+\s+)?(?:[\w.\/-]*\/)?`;
/** From the command name to one of its flags, without leaving the command (`;`, `|`, `&`); bounded so a long line stays linear. */
const FLAG_GAP = String.raw`(?=\s)[^\n;|&]{0,200}?\s`;

/**
 * What stands between a name and its value in code: `:=`, `=>`, a declared type
 * (`token: String = …`), the end of an index (`config['password'] = …`), the value to use when a
 * variable is not set (`process.env.TOKEN || …`, `getenv("TOKEN") or …`), or the comma after the
 * name in a call that reads or sets one (`define('X', …)`, `os.getenv("X", …)`).
 */
const CODE_ASSIGN = String.raw`(?::=|=>|:\s*&?[A-Za-z][\w.]{0,30}\??\s*=|\]\s*=(?!=)|(?:[\])]\s{0,8})?(?:\|\||\?\?|\bor\b)|(?<=\b(?:define|SetEnvironmentVariable|getenv|putenv|env|environ\.(?:get|setdefault)|ENV\.fetch|getEnvironmentVariable)\(\s?["']\w{1,64}["']\s?),)`;
/**
 * A name with one of the words in it, and the quoted value it gets; `generic-secret`
 * puts the start of the name before it. Program code names many constants that way
 * (`TOKEN_HEADER: &str = "x-session-token"`), so there the value needs two digits
 * and must not be a date.
 */
const QUOTED_SECRET =
  String.raw`(?:api[_-]?key|secret|token|passwd|password|private[_-]?key)[A-Za-z0-9_.-]{0,64}["']?\s*` +
  String.raw`(?:[:=]\s*(?:["'](?=[^"'\s]{16,}["'])|\x60(?=[^"'\x60\s/]{16,}\x60)(?=[^\x60\d]*\d))` +
  String.raw`|${CODE_ASSIGN}\s*["'](?=[^"'\s]{16,}["'])(?=[^"'\d]*\d[^"'\d]*\d)(?!\d{4}-\d\d-\d\d))` +
  String.raw`([^"'\s]{16,})["'\x60]`;

/** What a value without quotes is made of; code goes on with `,`, `;` or `(`, a query string with `&`. */
const PLAIN = String.raw`[\w+/=.~!@#%^*-]`;
/** `ansible_ssh_pass`, `db_pass`, `$dbpass`: short for password, but not in `bypass` or `compass`. */
const SHORT_PASS = "(?:[_-]|db|user|smtp)pass";
/** Keys that no service gives a prefix. Nearly every name that holds a key ends in one of these, so the value has to be in quotes. */
const OTHER_KEY = "(?:access|encryption|signing|master|auth|account)[_-]?key";
/** From a name to its value: also `$config['password'] = …`, and `**Password:** …` in Markdown. */
const CONFIG_ASSIGN = String.raw`["']?\]?[ \t]*(?::=|=>|[:=])\*{0,2}[ \t]*`;
/**
 * The end of a name and its value, up to a space, a quote or the end of the line. 16 characters, or 12 under
 * a name that ends with "password": people type those, and there the value may also be in quotes, where
 * `generic-secret` starts at 16.
 */
const CONFIG_VALUE =
  String.raw`(?:(?:passwords?|passwd|passphrase)${CONFIG_ASSIGN}(?:["'](?=${PLAIN}{12,15}["']))?` +
  String.raw`|${SHORT_PASS}${CONFIG_ASSIGN}(?:["'](?=${PLAIN}{12,512}["']))?` +
  String.raw`|${OTHER_KEY}${CONFIG_ASSIGN}["'](?=${PLAIN}{16,512}["'])` +
  String.raw`|(?:secret|token|api[ _-]?key|private[ _-]?key|secret[_-]?key|access[ _-]?key)["']?[ \t]*[:=]\*{0,2}[ \t]*(?=${PLAIN}{16}))` +
  String.raw`(${PLAIN}{12,512})(?=[\s"'\x60<]|$)`;

/** What may follow the word in the name of an environment variable: which copy of the secret, or how it is written. */
const ENV_NAME_ENDINGS = "PROD|PRODUCTION|STAGING|DEV|TEST|LIVE|OLD|NEW|BASE|BASE64|B64|\\d{1,3}";

/** A name that ends with the word for a secret, in a `name` and `value` pair or as an XML element. */
const NAMED_SECRET = String.raw`[\w.:-]{0,64}(?:passwords?|passwd|passphrase|_pwd|_pass|secret|token|api[_-]?key|private[_-]?key|secret[_-]?key|access[_-]?key)(?:_(?:${ENV_NAME_ENDINGS}))?`;
/** `name: DB_PASSWORD` and `value:`, next to each other or on two lines (in a transcript with line numbers), as YAML, JSON, HCL or the attributes of an XML element. */
const NAME_AND_VALUE =
  String.raw`(?<![\w.-])(?:name|key)["']?\s{0,8}[:=]\s{0,8}["']?${NAMED_SECRET}["']?(?:,|[\s+])[\s+]{0,200}(?:\d{1,6}\u2192[\s+]{0,200})?` +
  String.raw`["']?value["']?\s{0,8}[:=]\s{0,8}["']?`;
/** The value that Spring or a shell uses when the variable is not set: `${DB_PASSWORD:…}`, `${DB_PASSWORD:-…}`. */
const DEFAULT_VALUE = String.raw`\$\{${NAMED_SECRET}:-?(?=[^\s{}]{12,600}\})`;
/** `<password>` or `<string name="api_key">`, with an end tag after the value: `Map<Token>` in code has none. */
const XML_ELEMENT = String.raw`<(?:[\w.:-]{1,40}\s[^<>\n]{0,80}?\bname=["'])?${NAMED_SECRET}["']?(?:\s[^<>\n]{0,80})?>(?=[^<>]{12,600}</)`;

/**
 * `$DB_PASSWORD`, and `\$…` or `$$…` where the line is escaped. In small letters only with
 * a word for what it holds, because a password can start with a dollar sign. `!DB_PASSWORD!`
 * is the same in a batch file.
 */
const SHELL_VARIABLE = /^\\*\$\$?(?:[A-Z_][A-Z0-9_]*|(?=\w*(?:pass|pwd|secret|token|key))[a-z_]\w*)$|^!(?=[A-Z_\d]*_)[A-Z_][A-Z\d_]*!$/;

/** Capitals only, as documentation writes what to fill in: `mysql -pSECRET`, `curl -u USER:PASSWORD`. */
const CAPITALS = /^[\p{Lu}_-]+$/u;
/** The word itself, as in `user:password@host`, or what GitHub takes as the password next to a token. */
const BARE_WORD = /^(?:password|passwd|passphrase|x-oauth-basic)$/i;
/**
 * The place where code or a reader puts the value: `{config.password}`, `$${DB_PASSWORD}`,
 * `[PASSWORD]`, `<password>` or the end of `<user:password>`. Without a digit, and only with
 * a word for what goes there, because a password can have brackets too.
 */
const FILL_IN = /^(?=[^\d]*(?:pass|pwd?|secret|token|key))(?:\\*[$#%]{0,2}(?:\{{1,2}[a-z_][\w.]*\}{1,2}|\[[a-z_.-]+\])|<?[a-z_.-]+>)$/i;
/** A setting read by name: `config.EXECUTION_API_KEY`. */
const SETTING_NAME = /^[a-z_]+(?:\.[a-z_]+)*\.(?=[a-z_]*(?:key|token|secret))[a-z_]+$/i;

/** `<key>ApiKey</key>` and `<string>` in a property list of an Apple app, next to each other or on two lines. */
const PLIST_PAIR = String.raw`<key>${NAMED_SECRET}</key>\s{0,200}<string>(?=[^<>]{12,600}</)`;
/** What Gradle writes into an Android app, and how it signs one: `buildConfigField "String", "API_KEY", "\"…\""`, `storePassword "…"`. */
const GRADLE_CALL = String.raw`(?:store|key)Password[ \t]{1,8}["']|(?:buildConfigField|resValue)[\s(]{1,8}["']\w{1,16}["'],\s{0,8}["']${NAMED_SECRET}["'],\s{0,8}["']\\{0,3}["']?`;
/** A call that sets one: `client.setApiKey("…")`, `request.addHeader("X-Api-Key", "…")`, `localStorage.setItem("token", "…")`. */
const SETTER_CALL =
  String.raw`(?:set\w{0,40}(?:password|secret|token|api_?key)\(\s{0,8}["']` +
  String.raw`|(?:setItem|setRequestHeader|addHeader|header|append|set)\(\s{0,8}["'](?![\w.-]{0,64}(?:csrf|xsrf|public|publishable))${NAMED_SECRET}["'],\s{0,8}["'])(?=[^\s"']{16})`;
/** One argument of a call in PHP: a text or a variable. */
const PHP_ARGUMENT = String.raw`(?:"[^"\n]{0,200}"|'[^'\n]{0,200}'|\$\w{1,40})\s{0,8},\s{0,8}`;

/** The flag of any tool, where the value has to look like a key: `--token my-branch-token` is no secret. */
const KEY_FLAG = /^--(?:[a-z\d]+-)*(?:token|api-?key|secret|(?:secret|access)-key)[ \t]/;

/** The line with the value of a pair, where the line above has the name. */
const VALUE_LINE = /^[\s+-]{0,200}(?:\d{1,6}\u2192[\s+]{0,200})?["']?value["']?\s{0,8}[:=]/i;
/** The same, or the value of a property list. */
const VALUE_OR_STRING_LINE = new RegExp(`${VALUE_LINE.source}|^\\s{0,200}<string>`, "i");
/** From the name of a header to its value: as text, as two arguments of a call, or as the `name` and `value` of a HAR file. */
const HEADER_GAP = String.raw`\\?["']?\s*(?:[:=]|,(?:\s*\\?["']value\\?["']\s*:)?)\s*\\?["']?`;

export const SECRET_RULES: readonly SecretRule[] = [
  {
    id: "private-key",
    description: "Private key block",
    regex: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g,
  },
  {
    id: "aws-access-key",
    description: "AWS access key ID",
    // a presigned S3 URL names the key that signed it, and the ID alone opens nothing: a transcript
    // has hundreds of these download links of other services
    regex: /(?<!X-Amz-Credential=)\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    previewPrefix: "AKIA",
    rotate: "https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_access-keys.html",
  },
  {
    // The secret half has no prefix: 40 characters of A-Z a-z 0-9 / +. It is
    // only matched next to its name, as a credentials file, an env file or a
    // JSON response writes it.
    id: "aws-secret-key",
    description: "AWS secret access key",
    regex: /secret_?access_?key["']?\s*[:=]\s*["']?([A-Za-z0-9/+]{40})(?![A-Za-z0-9/+=])/gi,
    group: 1,
    rotate: "https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_access-keys.html",
  },
  {
    id: "github-token",
    description: "GitHub token",
    // The third form is the stateless installation token, ghs_APPID_JWT, about 520 characters:
    // https://github.blog/changelog/2026-10-02-stateless-github-app-installation-tokens-rolled-out/
    regex:
      /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,}|ghs_[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,})\b/g,
    previewPrefix: "ghp_",
    rotate: "https://github.com/settings/tokens",
  },
  {
    id: "gitlab-token",
    description: "GitLab access token",
    // The prefixes of https://docs.gitlab.com/security/tokens/#token-prefixes: personal, deploy, runner,
    // job, trigger, feed, mail, agent, workspace, SCIM, feature flag and OAuth. Newer tokens end in "."
    // plus 9 characters. The shorter prefixes also begin names, so the rest needs digits mixed with letters.
    regex: /\bgl(?:pat|oas|dt|rt|rtr|cbt|ptt|ft|imt|agent|wt|soat|ffct)-(?:[A-Za-z0-9_-]{27,}\.[0-9a-z]{9}\b|[A-Za-z0-9_-]{20,})/g,
    previewPrefix: "gl",
    accept: (value) => value.startsWith("glpat-") || /\d/.test(value) && /[A-Z]|\d[a-f]/.test(value.slice(5)),
    rotate: "https://docs.gitlab.com/security/tokens/",
  },
  {
    id: "anthropic-key",
    description: "Anthropic API key",
    regex: /\bsk-ant-[A-Za-z0-9_-]{24,}/g,
    previewPrefix: "sk-ant-",
    rotate: "https://console.anthropic.com/settings/keys",
  },
  {
    id: "openai-key",
    description: "OpenAI API key",
    regex: /\bsk-(?:(?:proj|svcacct|admin)-[A-Za-z0-9_-]{24,}|[A-Za-z0-9]{20}T3BlbkFJ[A-Za-z0-9]{20}\b)/g,
    previewPrefix: "sk-",
    rotate: "https://platform.openai.com/api-keys",
  },
  {
    id: "google-api-key",
    description: "Google API key",
    regex: /\bAIza[0-9A-Za-z_-]{35}\b/g,
    previewPrefix: "AIza",
    rotate: "https://console.cloud.google.com/apis/credentials",
  },
  {
    id: "slack-token",
    description: "Slack token",
    // app-level tokens begin with xapp-, rotating ones with xoxe. in front of their usual form
    regex: /\b(?:xoxe\.)?(?:xox[abeprs]-[A-Za-z0-9-]{10,}|xapp-\d-[A-Za-z0-9-]{20,})/g,
    previewPrefix: "x",
    rotate: "https://api.slack.com/apps",
  },
  {
    id: "slack-webhook",
    description: "Slack webhook URL",
    // incoming webhooks, and the two kinds of address that start a workflow
    regex: /https:\/\/hooks\.slack\.com\/(?:services\/T[A-Za-z0-9]+\/B[A-Za-z0-9]+\/[A-Za-z0-9]+|(?:workflows|triggers)\/[TE][A-Z0-9]{6,20}\/(?:[A-Z0-9]{6,20}\/)?\d{8,24}\/[A-Za-z0-9]{20,64})/g,
    previewPrefix: "https://hooks.slack.com/",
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
    previewPrefix: "sk_live_",
    rotate: "https://dashboard.stripe.com/apikeys",
  },
  {
    // Stripe and the services that sign with Standard Webhooks: whoever has it can send events that look genuine.
    id: "webhook-secret",
    description: "Webhook signing secret",
    regex: /\bwhsec_[A-Za-z0-9+/]{32,200}={0,2}(?![A-Za-z0-9+/_-])/g,
    previewPrefix: "whsec_",
    accept: (value) => /\d/.test(value) && /[A-Z]/.test(value.slice(6)),
    rotate: "https://docs.stripe.com/webhooks/signature",
  },
  {
    id: "npm-token",
    description: "npm access token",
    regex: /\bnpm_[A-Za-z0-9]{36}\b/g,
    previewPrefix: "npm_",
    rotate: "https://www.npmjs.com/settings/tokens",
  },
  {
    // Cloudflare documents three prefixes (cfk_ global key, cfut_ user token, cfat_ account token) and
    // gives neither the alphabet nor the checksum length; accept letters, digits, _ and - after the prefix, 40 or more.
    id: "cloudflare-token",
    description: "Cloudflare API token",
    // and the Origin CA key, which always starts with v1.0- (https://developers.cloudflare.com/fundamentals/api/get-started/ca-keys/)
    regex: /\b(?:(?:cfk|cfut|cfat)_[A-Za-z0-9_-]{40,}|v1\.0-[0-9a-f]{24}-[0-9a-f]{100,200}(?![0-9A-Za-z]))/g,
    previewPrefix: "cf",
    rotate: "https://dash.cloudflare.com/profile/api-tokens",
  },
  {
    id: "twilio-key",
    description: "Twilio API key SID",
    regex: /\bSK[0-9a-fA-F]{32}\b/g,
    previewPrefix: "SK",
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
    previewPrefix: "eyJ",
  },
  {
    // "sk-or-v1-" and 64 lowercase hex characters: https://openrouter.ai/docs/api/reference/authentication
    id: "openrouter-key",
    description: "OpenRouter API key",
    regex: /\bsk-or-v1-[0-9a-f]{64}\b/g,
    previewPrefix: "sk-or-v1-",
    rotate: "https://openrouter.ai/settings/keys",
  },
  {
    // 40 characters that start with "r8_": https://replicate.com/docs/topics/security/api-tokens
    id: "replicate-token",
    description: "Replicate API token",
    regex: /\br8_[A-Za-z0-9_-]{37}(?![A-Za-z0-9_-])/g,
    previewPrefix: "r8_",
    rotate: "https://replicate.com/account/api-tokens",
  },
  {
    id: "huggingface-token",
    description: "Hugging Face access token",
    regex: /\bhf_[A-Za-z0-9]{34,}\b/g,
    previewPrefix: "hf_",
    rotate: "https://huggingface.co/settings/tokens",
  },
  {
    // "SG.", two parts, 69 characters in all (SendGrid support: keys are always 69 characters long)
    id: "sendgrid-key",
    description: "SendGrid API key",
    regex: /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/g,
    previewPrefix: "SG.",
    rotate: "https://app.sendgrid.com/settings/api_keys",
  },
  {
    // "gsk_" followed by 52 letters and digits. The prefix is confirmed in
    // Groq's security onboarding guide; the length is from the issue report.
    id: "groq-key",
    description: "Groq API key",
    regex: /\bgsk_[A-Za-z0-9]{52}\b/g,
    previewPrefix: "gsk_",
    rotate: "https://console.groq.com/keys",
  },
  {
    // PyPI documents "pypi-" followed by at least 85 characters from A-Z, a-z, 0-9, - and _, with no upper limit.
    id: "pypi-token",
    description: "PyPI API token",
    regex: /\bpypi-[A-Za-z0-9_-]{85,}/g,
    previewPrefix: "pypi-",
    rotate: "https://pypi.org/manage/account/token/",
    },
    {
    // Grafana service account tokens: 32 alphanumeric characters and an 8-character lowercase CRC32 checksum.
    // Grafana Cloud access policy tokens: glc_ and Base64 (https://grafana.com/docs/grafana-cloud/developer-resources/api-reference/cloud-api/).
    id: "grafana-token",
    description: "Grafana token",
    regex: /\b(?:glsa_[A-Za-z0-9]{32}_[0-9a-f]{8}\b|glc_(?=[A-Za-z+/]{0,400}\d)[A-Za-z0-9+/]{32,400}={0,2}(?![A-Za-z0-9+/_-]))/g,
    previewPrefix: "gl",
    rotate: "https://grafana.com/docs/grafana/latest/administration/service-accounts/",
  },
  {
    // rubygems.org generates the key as "rubygems_" and SecureRandom.hex(24): 48 lowercase hex characters.
    id: "rubygems-key",
    description: "RubyGems.org API key",
    regex: /\brubygems_[0-9a-f]{48}\b/g,
    previewPrefix: "rubygems_",
    rotate: "https://rubygems.org/profile/api_keys",
  },
  {
    // Doppler documents seven kinds (ct, pt, st, sa, said, scim and audit) with a
    // 40-44 character alphanumeric body; a service token may carry a config name
    // (2-35 of a-z, 0-9, - and _) and a dot after the prefix:
    // https://docs.doppler.com/reference/auth-token-formats
    id: "doppler-token",
    description: "Doppler token",
    regex: /\bdp\.(?:(?:ct|pt|said|scim|audit|sa)\.|st\.(?:[a-z0-9_-]{2,35}\.)?)[A-Za-z0-9]{40,44}\b/g,
    previewPrefix: "dp.",
    rotate: "https://docs.doppler.com/docs/service-tokens",
  },
  {
    // The prefixed kinds of https://docs.sentry.io/security-legal-pii/security/token-formats/:
    // hex for u (personal), a and i (reserved); base64 payload, `_` and 43 characters
    // for s (organization), m (service account) and c (CLI setup code); 43 characters
    // for h (agent handoff code). The payload grows with the organization slug or URL,
    // about 250 characters in all; the limit leaves room and keeps a long line linear.
    id: "sentry-token",
    description: "Sentry auth token",
    regex: /\bsntry(?:[uai]_[a-f0-9]{64}(?![A-Za-z0-9_])|[smc]_[A-Za-z0-9+/=]{1,1000}_[A-Za-z0-9+/]{43}(?![A-Za-z0-9+/=_])|h_[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-]))/g,
    previewPrefix: "sntry",
    rotate: "https://docs.sentry.io/account/auth-tokens/",
  },
  {
    // `cio` and 32 letters and digits with no separator, as crates.io builds
    // it. The fixed length matters: the bare prefix also starts ordinary words.
    id: "crates-io-token",
    description: "crates.io API token",
    regex: /\bcio[A-Za-z0-9]{32}\b/g,
    previewPrefix: "cio",
    rotate: "https://crates.io/settings/tokens",
  },
  {
    id: "digitalocean-token",
    description: "DigitalOcean access token",
    regex: /\b(?:dop|doo|dor)_v1_[0-9a-f]{64}\b/g,
    rotate: "https://cloud.digitalocean.com/account/api/tokens",
  },
  {
    // An age X25519 identity: `AGE-SECRET-KEY-1` and 58 characters of the
    // upper-case Bech32 alphabet. No rotate link: a key is replaced with
    // age-keygen, there is no page to revoke it.
    id: "age-secret-key",
    description: "age secret key",
    regex: /\bAGE-SECRET-KEY-1[QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L]{58}\b/g,
    previewPrefix: "AGE-SECRET-KEY-1",
  },
  {
    // Microsoft writes the key into a connection string as AccountKey=<key>; a
    // storage account key is 512 bits, which base64 writes as 86 characters
    // and "==". The key alone has no prefix and is not matched. "==" ends the
    // key, so a "/" after it (a path that holds the string) does not stop a match.
    id: "azure-storage-key",
    description: "Azure Storage account key",
    regex: /\bAccountKey=([A-Za-z0-9+/]{86}==)(?![A-Za-z0-9+=])/gi,
    group: 1,
    rotate: "https://learn.microsoft.com/en-us/azure/storage/common/storage-account-keys-manage",
  },
  {
    // Supabase documents "sb_secret_" for secret keys and "sb_publishable_" for public keys
    // (not reported). It gives no length; require 20-200 characters so long lines stay linear
    // and skip lowercase-only snake_case names such as `sb_secret_key_for_the_local_project`.
    id: "supabase-secret-key",
    description: "Supabase secret key",
    regex: /\bsb_secret_[A-Za-z0-9_-]{20,200}(?![A-Za-z0-9_-])/g,
    previewPrefix: "sb_secret_",
    accept: (value) => /[0-9A-Z]/.test(value.slice("sb_secret_".length)),
    rotate: "https://supabase.com/docs/guides/api/api-keys",
  },
  {
    // Shopify documents "shpat_" for offline/online access tokens and "shppa_" for delegate
    // access tokens. It gives no length; require 20-200 characters so long lines stay linear
    // and skip lowercase-only names such as `shpat_token_for_the_test_store`.
    id: "shopify-token",
    description: "Shopify access token",
    regex: /\bshp(?:at|pa)_[A-Za-z0-9_-]{20,200}(?![A-Za-z0-9_-])/g,
    previewPrefix: "shp",
    accept: (value) => /[0-9A-Z]/.test(value.slice(6)),
    rotate: "https://shopify.dev/docs/apps/build/authentication-authorization/access-tokens",
  },
  {
    // HashiCorp Vault 1.10+ tokens: "hvs." (service), "hvb." (batch), and "hvr." (recovery),
    // followed by 24 or more random characters. Upper bound keeps long lines linear.
    id: "vault-token",
    description: "HashiCorp Vault token",
    regex: /\bhv[sbr]\.[A-Za-z0-9_-]{24,200}(?![A-Za-z0-9_-])/g,
    previewPrefix: "hv",
    accept: (value) => /\d/.test(value.slice(4)),
    rotate: "https://developer.hashicorp.com/vault/docs/concepts/tokens",
  },
  {
    // Tailscale key prefixes: "tskey-<type>-<id>-<secret>" where type is one of api, auth,
    // client, scim, or webhook. Docs give no fixed length; require 8-32 chars for the id and
    // 16-128 chars for the secret so long lines stay linear.
    id: "tailscale-key",
    description: "Tailscale key",
    regex: /\btskey-(?:api|auth|client|scim|webhook)-[A-Za-z0-9]{8,32}-[A-Za-z0-9_-]{16,128}(?![A-Za-z0-9_-])/g,
    previewPrefix: "tskey-",
    accept: (value) => /\d/.test(value.replace(/^tskey-[a-z]+-/, "")),
    rotate: "https://tailscale.com/kb/1277/key-prefixes",
  },
  {
    // Notion internal integration tokens made since 25 September 2024 start with `ntn_`.
    // Notion's changelog gives no length; gitleaks expects 11 digits then 35 alphanumeric chars.
    id: "notion-token",
    description: "Notion token",
    regex: /\bntn_[0-9]{11}[A-Za-z0-9]{35}\b/g,
    previewPrefix: "ntn_",
    rotate: "https://www.notion.so/profile/integrations",
  },
  {
    // `curl -u user:password` and `--user user:password`. A lone user name
    // (curl prompts) and shell variables are not findings. The gap between
    // "curl" and the flag is bounded so a long line stays linear.
    id: "curl-user-password",
    description: "Password in a curl command",
    regex: /\bcurl\b[^\n]{0,300}?\s(?:-u|--user)[\s=]+\\?["']?[^\s:"'`$\\]{1,64}:([^\s"'`$\\]{4,})/g,
    group: 1,
    accept: (value) => !CAPITALS.test(value) && !BARE_WORD.test(value) && !FILL_IN.test(value),
  },
  {
    // An HTTP header as a command, a log or a JSON string writes it; the
    // character set is the one RFC 6750 gives a bearer token. "Token" is the
    // scheme some APIs use for the same thing (Authorization: Token <key>).
    id: "bearer-token",
    description: "Bearer token in an Authorization header",
    regex: new RegExp(String.raw`\bAuthorization${HEADER_GAP}(?:Bearer|Token)\s+([A-Za-z0-9._~+/=-]{20,})`, "gi"),
    pair: VALUE_LINE,
    group: 1,
    accept: (value) => !SETTING_NAME.test(value) && !isMadeUp("token", value),
  },
  {
    // RFC 7617: the value is base64 of "user:password", which anyone can
    // decode. Only a value that decodes to exactly that is a finding; what
    // does not decode is left to the check of approved commands.
    id: "basic-auth-header",
    description: "Password in an Authorization: Basic header",
    regex: new RegExp(String.raw`\bAuthorization${HEADER_GAP}Basic\s+([A-Za-z0-9+/]{8,}={0,2})`, "gi"),
    pair: VALUE_LINE,
    group: 1,
    accept: isBasicCredential,
  },
  {
    // The header most HTTP APIs use for a key that is not a bearer token.
    id: "api-key-header",
    description: "Key in an X-API-Key header",
    regex: /\bX-API-Key\\?["']?\s*[:=]\s*\\?["']?([A-Za-z0-9._~+/=-]{20,})/gi,
    group: 1,
    accept: (value) => !SETTING_NAME.test(value),
  },
  {
    // A password typed as an argument of a command that takes one: it stays
    // in the shell history and in every transcript of the session. Shell
    // variables are not findings. The gap between the command and the flag is
    // bounded so a long line stays linear. mysql takes the password attached
    // to -p (a space after -p means "ask"; the port is -P), and kubectl takes
    // it as --from-literal=name=value, where only a name that says so counts.
    id: "command-password",
    description: "Password in a command line",
    regex: new RegExp(
      "(?:" +
        // a short flag after a common word gives false alarms, so here the name must be the command;
        // "-password" is a long option written with one dash, not a password
        COMMAND_START + "(?:(?:mysql|mysqldump|mariadb)" + FLAG_GAP + "-p(?!assword\\b)|redis-cli" + FLAG_GAP + "-a[\\s=]+)" +
        "|\\b(?:sshpass\\s+-p|docker\\s+login" + FLAG_GAP + "(?:-p|--password)|(?:mysql|mysqldump|mariadb|wget)" + FLAG_GAP + "--password|aws\\s+configure\\s+set\\s+aws_(?:secret_access_key|session_token))[\\s=]+" +
        // a tool that takes a key as a flag: `deploy --token …`, `tool --api-key …`; with "=" it is a config line
        "|(?<=\\s)--(?:[a-z\\d]{1,20}-){0,3}(?:token|api-?key|secret|(?:secret|access)-key)[ \\t]{1,8}(?=\\\\?[\"']?[^\\s\"'`$\\\\<]{16})" +
        "|\\bkubectl" + FLAG_GAP + "--from-literal[\\s=]+[\\w.-]{0,40}(?:[Pp]assword|PASSWORD|[Pp]asswd|[Ss]ecret|SECRET|[Tt]oken|TOKEN|api[_-]?key|API[_-]?KEY)[\\w.-]{0,40}=" +
        // a secret of a repository, and a line of a .netrc as scripts write it
        "|\\bgh\\s+secret\\s+set" + FLAG_GAP + "(?:-b|--body)[\\s=]+" +
        "|\\bmachine\\s+\\S{1,200}\\s+login\\s+\\S{1,200}\\s+password\\s+" +
        // echo 'password' | sudo -S …: what is piped into a command that reads a password from its input
        "|\\becho\\s+(?:-n\\s+)?(?=[^|\\n]{6,200}\\|\\s*(?:sudo\\b(?:\\s+-[A-Za-z]+){0,4}\\s+(?:-[A-Za-z]*S\\b|--stdin\\b)|(?:sudo\\s+)?[\\w./-]{1,60}\\s[^|;&\\n]{0,200}?(?:--password-stdin|--with-token)\\b))" +
        // the password of a user in SQL: CREATE USER app WITH PASSWORD '…', IDENTIFIED BY '…'
        "|\\b(?:(?:WITH|with|(?:USER|user|ROLE|role)\\s+\\S{1,100})\\s+(?:(?:ENCRYPTED|encrypted)\\s+)?(?:PASSWORD|password)|(?:IDENTIFIED|identified)\\s+(?:(?:WITH|with)\\s+\\S{1,60}\\s+)?(?:BY|by))\\s+(?=\\\\?[\"'][^\\s\"']{8,200}[\"'])(?=\\D{2,200}\\d)(?=[^A-Za-z]{1,200}[A-Za-z])" +
        ")\\\\?[\"']?([^\\s\"'`$\\\\<]{6,})",
      "gm",
    ),
    // a password flag, or what echo is piped into
    gate: /\b(?:mysql|mariadb|redis-cli|sshpass|docker\s+login|aws\s+configure\s+set|(?<=--)(?:password|from-literal|with-token|(?:[a-z\d]{1,20}-){0,3}(?:token|api-?key|secret|(?:secret|access)-key)[ \t])|sudo\s+-|gh\s+secret\s+set|machine\s+\S{1,200}\s+login|(?:PASSWORD|password)\s+\\?["']|(?:IDENTIFIED|identified)\s(?:\S{1,60}\s{1,20}){0,3}(?:BY|by)\s+\\?["'])/,
    group: 1,
    accept: (value, match) => !CAPITALS.test(value) && !BARE_WORD.test(value) && !FILL_IN.test(value) && (!KEY_FLAG.test(match) || isEnvSecret(value)),
  },
  {
    // A key in the query string of a URL ends up in logs, histories and
    // transcripts. Only parameter names that say "this is a credential", and
    // only inside an http(s) or JDBC URL, or in the form that asks for an OAuth token; the distance from the scheme is bounded. The link that
    // Firebase makes for a file is how an app shows it, and opens that one file.
    id: "url-query-secret",
    description: "Secret in the query string of a URL",
    regex:
      /\b(?:(?:https?|jdbc:[a-z\d:]{2,30}):\/\/(?!firebasestorage\.googleapis\.com\/v0\/b\/[^\s"'<>`\\?]{1,300}\?alt=media&token=)[^\s"'<>`\\]{1,300}?[?&]|(?:grant_type|client_id)=[^\s"'<>`\\]{1,300}?&)(?:api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|token|secret|password|passwd)=([A-Za-z0-9._~+%-]{16,})/gi,
    group: 1,
    accept: (value) => !isMadeUp("token", value),
  },
  {
    id: "url-credentials",
    description: "Password inside a URL",
    // a user name as its own password on this computer (postgres:postgres@localhost) is the default
    // of a development database and opens nothing elsewhere
    regex:
      /\b[a-z][a-z0-9+.-]{0,31}:\/\/(?!([^\s:/@'"]+):\1@(?:localhost|127\.0\.0\.1|\[::1\])(?![\w.-]))[^\s:/@'"]+:([^\s:/@'"]{6,})@[^\s/'"]+/gi,
    gate: /:\/\/[^\s:/@'"]+:[^\s:/@'"]{6,}@/,
    group: 2,
    // the word itself, as documentation writes it: scheme://user:password@host
    accept: (value) => !CAPITALS.test(value) && !BARE_WORD.test(value) && !SHELL_VARIABLE.test(value) && !FILL_IN.test(value) && !isMadeUp("password", value),
  },
  {
    // ADO.NET, ODBC and Azure: `Server=…;User Id=sa;Password=…;`. The word alone is not enough,
    // another `Name=value` has to stand next to it, with a semicolon between the two.
    id: "connection-password",
    description: "Password in a connection string",
    regex:
      /(?:;\s{0,4}(?:password|pwd|sharedaccesskey)|(?<![\w;.$-])(?:password|pwd)(?=\s?=[^;\n"'`]{8,128};\s?[a-z][a-z ]{1,30}=))\s?=\s?([^\s"'`;<>{}\\]{8,128})(?=[\s"'`;\\]|$)/gi,
    gate: /=(?<=(?:password|pwd|sharedaccesskey)\s?=)/i,
    group: 1,
    // `password=decrypt(input);` is code
    accept: (value) => isEnvSecret(value) && !FILL_IN.test(value) && !/^[a-z_][\w.]*\([^()]*\)$/i.test(value),
  },
  {
    // The name and the value apart: an environment variable in a Kubernetes manifest or a task
    // definition, a setting in a web.config or a settings.xml.
    id: "named-secret",
    description: "Hard-coded secret in a name and value pair",
    regex: new RegExp(`(?:${NAME_AND_VALUE}|${DEFAULT_VALUE}|${XML_ELEMENT}|${PLIST_PAIR})([^\\s"'\x60<>{}\\\\]{12,512})(?=[\\s"'\x60<}\\\\]|$)`, "gi"),
    gate: /\bvalue["']?\s{0,8}[:=]|>[^\s"'\x60<>{}\\]{12}|\$\{[\w.:-]{3,80}:/i,
    pair: VALUE_OR_STRING_LINE,
    group: 1,
    accept: (value, match) => isEnvSecret(value) && !isPageToken(match),
  },
  {
    // Backticks quote a template string in code but also any word in Markdown
    // ("Token: `src/tokens.css`"), so between them the value needs a digit and
    // must not be a path.
    id: "generic-secret",
    description: "Hard-coded secret assignment",
    regex: new RegExp("\\b[A-Za-z0-9_.-]{0,64}" + QUOTED_SECRET, "gi"),
    gate: new RegExp(QUOTED_SECRET, "i"),
    group: 1,
  },
  {
    // A constant of WordPress (the password of its database, and the eight keys that sign the cookies), the
    // password in a call that opens a database, and the key of a Laravel app in its config; and a key
    // that the build of an Android app puts into it; in any language a call that sets a key. After `generic-secret`, which has always found a part of these.
    id: "code-secret",
    description: "Password or key in a call or a constant",
    regex: new RegExp(
      String.raw`\b(?:define\(\s{0,4}["'](?:\w{0,40}PASS(?:WORD|WD)?|(?:AUTH|SECURE_AUTH|LOGGED_IN|NONCE)_(?:KEY|SALT))["']\s{0,4},\s{0,16}["']` +
        String.raw`|(?:new\s{1,4}(?:PDO|mysqli)|mysqli?_connect)\(\s{0,8}${PHP_ARGUMENT}${PHP_ARGUMENT}["']` +
        String.raw`|key["']\s{0,8}=>\s{0,8}["'](?=base64:[A-Za-z0-9+/]{43}=["'])` +
        String.raw`|${GRADLE_CALL}|${SETTER_CALL})([^"'\n\\]{8,128})\\{0,3}["']`,
      "gi",
    ),
    group: 1,
    // the keys of WordPress have spaces and every kind of character, a password is judged like one in a config
    accept: (value, match) => (/^define\(\s*["']\w+_(?:KEY|SALT)/i.test(match) ? value.length >= 40 && /\d/.test(value) : !/\s/.test(value) && isEnvSecret(value)),
  },
  {
    // A line of a .env file or a shell, without quotes: DB_PASSWORD=…
    // The name is in capitals and ends with the word (TOKEN_LIMIT does not), and
    // does not say that the value is public or only an identifier. The value ends
    // where a shell, JSON or Markdown would end it, and is not a function call.
    // The lookahead with \1 takes the whole value at once, without backtracking.
    id: "env-secret",
    description: "Hard-coded secret in an environment variable",
    regex: new RegExp(
      // "-" before the name is a flag (-DAPI_KEY=…), at the start of a line it is a line that a diff removes
      "(?:(?<![\\w$.?&%{-])|(?<=\\\\[nrt]|^-))" +
        `(?=[A-Z0-9_]{0,64}(?:(?:API|_)KEY|SECRET|TOKEN|PASSWORD|PASSWD|PASSPHRASE|_PWD|_PASS)(?:_(?:${ENV_NAME_ENDINGS}))?[= ])` +
        "(?![A-Z0-9_]{0,64}(?:PUBLIC|PUB|PUBLISHABLE|SITE|CACHE|SORT|PRIMARY|FOREIGN|PARTITION|IDEMPOTENCY)_)" +
        // csh, fish and a Dockerfile put a space between the two: `setenv X …`, `set -gx X …`, `ENV X …`;
        // so does a notebook: `%env X …`
        "[A-Z][A-Z0-9_]{0,96}(?:=(?!=)(?:[\"'](?=[^\\s\"']{12,15}[\"']))?|(?<=(?:\\b(?:setenv|set -[A-Za-z]{1,4}|ENV)|%env) [A-Z0-9_]{1,97}) {1,4}[\"']?)(?=([^\\s\"'`\\\\<>;|()]{12,}))\\1(?!\\()",
      "gm",
    ),
    gate: [
      new RegExp(`=(?<=(?:KEY|SECRET|TOKEN|PASSWORD|PASSWD|PASSPHRASE|_PWD|_PASS)(?:_(?:${ENV_NAME_ENDINGS}))?=)`),
      / (?<=(?:setenv|set -[A-Za-z]{1,4}|ENV|%env) )[A-Z]/,
    ],
    group: 1,
    accept: isEnvSecret,
  },
  {
    // YAML, INI or a properties file: `password: …`, `client_secret = …`. The name ends
    // with the word, and the value is not followed by what code puts there.
    id: "config-secret",
    description: "Hard-coded secret in a config line",
    regex: new RegExp(
      // a "$" before the name is a variable that is read, or in PHP one that gets its value
      "(?:(?<![\\w$.?&%{-])|(?<=^-)|(?<=\\$)(?=\\w{1,64} {0,8}= {0,8}[\"']))" +
        // tokens of a page, a form or a cache, and keys that are not secret
        "(?![\\w.-]{0,64}(?:public|publishable|csrf|xsrf|next|page|sort|cache|continuation|idempotency)[_.-]?)" +
        // the middle of an ARN and not a name: `arn:aws:secretsmanager:…:secret:app/db-AbC1dE`
        "(?!(?<=[\\d*}]:)secret:\\S)" +
        "[\\w.-]{0,64}" + CONFIG_VALUE,
      "gim",
    ),
    gate: new RegExp(
      `[:=>](?<=(?:passwords?|passwd|passphrase|secret|token|(?:api|private|secret)[ _-]?key|access[ _-]?key|${SHORT_PASS}|${OTHER_KEY})` +
        `["']?\\]?[ \\t]*(?::=|=>|[:=]))\\*{0,2}[ \\t]*["']?${PLAIN}{12}`,
      "i",
    ),
    group: 1,
    // `config.API_KEY_2`, a name that code reads the value from
    accept: (value) => isEnvSecret(value) && !/^[A-Za-z_]\w*(?:\.\w+)*\.[A-Z][A-Z0-9_]*$/.test(value),
  },
];

const PLACEHOLDER =
  /^(?:x+|\*+|\.+|<.*>|\$\$?\{.*\}|\{\{.*\}\}|%.*%)$|your[_-]|example|placeholder|changeme|change[_-]me|replace[_-]?(?:me|with)|change[_-]?this|a{4}b{4}|deadbeef|a{8}-b{4}|0123456789abcdef|\*{4}|redacted|dummy|sample|abcdefghijklm|process\.env|os\.environ|xxxx/i;

/**
 * Built-in filter for rules that match a token format on its own (no capture
 * group). Narrow on purpose: a real key must never contain these by chance, so
 * the words are upper case as in vendor documentation (`AKIAIOSFODNN7EXAMPLE`)
 * and a run of `x` needs eight characters, the alphabet half of its letters. A key that was only altered at the
 * end of a documented sample is still a finding.
 */
const SAMPLE_TOKEN = /EXAMPLE|PLACEHOLDER|YOUR[_-]|x{8}|X{8}|abcdefghijklm/;

/** Longest part of a value that an `allowPatterns` regex sees. It bounds the work; it does not make a nested quantifier such as `(a+)+$` safe. */
export const ALLOW_INPUT_LIMIT = 512;

/** Compiled `secrets.allowPatterns`, shared with the Claude settings check. */
export function allowPatterns(config?: SecretsConfig): readonly RegExp[] {
  return (config?.allowPatterns ?? []).map((pattern) => new RegExp(pattern));
}

/** True when `secrets.allowPatterns` accepts the value, bounded like every other rule. */
export function matchesAllowPatterns(value: string, allow: readonly RegExp[] | undefined): boolean {
  if (!allow?.length) return false;
  const head = value.slice(0, ALLOW_INPUT_LIMIT);
  return allow.some((pattern) => pattern.test(head));
}

/** True when the value is a documented sample or matches one of the rule's `allowPatterns`. */
function isSuppressed(rule: SecretRule, value: string): boolean {
  if (rule.group === undefined && rule.id !== "private-key" && SAMPLE_TOKEN.test(value)) return true;
  return matchesAllowPatterns(value, rule.allow);
}

/** SHA-256 of keys that a vendor publishes, each the same on every computer. */
const PUBLISHED_KEYS_SHA256 = new Set([
  // the devstoreaccount1 account of the storage emulator (Azurite)
  "0011cc25eb4320717494d2703e8cba85743e71b500283c21c8b88147992f9059",
  // https://learn.microsoft.com/en-us/azure/cosmos-db/emulator
  "aa6547439583c3a275d4542a0df6c1ad6a863971be9f2a2220f027cc02aef615",
  // secret_key in conf/defaults.ini of Grafana
  "f3c3964ca854e172366f81d8bdb327da487c2f8a15f954b116e28961dd6585c0",
]);

/** True for the public key of an emulator or a value that a product is shipped with, which is not a secret. */
function isPublishedKey(value: string): boolean {
  return (value.length === 88 || value.length === 20) && PUBLISHED_KEYS_SHA256.has(createHash("sha256").update(value).digest("hex"));
}

/** Pairs that documentation uses for HTTP Basic; the first is the example of RFC 7617. */
const BASIC_SAMPLES = new Set(["Aladdin:open sesame", "user:password", "username:password", "user:pass"]);

/**
 * True when a Basic value is valid base64 of printable `user:password` text
 * with a password of four characters or more that is not a placeholder. The decoded text stays in this
 * function: it is never returned, logged or put in an error.
 */
function isBasicCredential(value: string): boolean {
  if (value.length % 4 !== 0) return false;
  const bytes = Buffer.from(value, "base64");
  // Buffer.from drops what it cannot read, so a round trip proves the value was base64
  if (bytes.toString("base64") !== value) return false;
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return false;
  }
  if (/[\u0000-\u001f\u007f]/.test(text)) return false;
  const colon = text.indexOf(":");
  if (colon < 1) return false;
  const password = text.slice(colon + 1);
  // four characters at least, as for a password in a curl command
  if (password.length < 4 || BASIC_SAMPLES.has(text)) return false;
  return !PLACEHOLDER.test(password);
}

/**
 * Values that a tool encrypted so that they can be committed: SOPS and hiera-eyaml
 * (`ENC[AES256_GCM,data:…`, `ENC[PKCS7,MII…`), Jasypt (`ENC(…)`), Spring Cloud Config
 * (`{cipher}…`), dotenvx (`encrypted:B…`) and Sealed Secrets, where the value starts with the
 * length of an RSA block of 512 bytes. Each needs its marker and ciphertext after it, so a
 * password that only begins with the same word is still a finding.
 */
const ENCRYPTED_VALUE =
  /^(?:ENC\[(?:AES256_GCM,data:|PKCS7,MII)|ENC\([A-Za-z0-9+/]{22,}={0,2}\)?$|\{cipher\}(?:\{[\w.-]{1,32}:[\w.-]{1,64}\}){0,2}[A-Za-z0-9+/]{32}|encrypted:B[A-Za-z0-9+/]{80}|Ag[A-D][A-Za-z0-9+/]{600})/;

function looksLikePlaceholder(value: string): boolean {
  if (PLACEHOLDER.test(value)) return true;
  // a single repeated character or a plain word is not a secret
  return new Set(value).size < 6;
}

/** Values that are cut short, masked or typed for an example: `whsec_k3J9...`, `sk-***`, `abc123def456`. */
const TYPED_SAMPLE = /\.{3}|\u2026|\*{3}|xxx|abc123|123456|abcdefgh|fake|mock|replace|insert|todo|[_-]here\b/i;
/** Words, versions and small numbers joined by separators: `node-modules-v2`, `secrets/openai.key`, `gpt4_tokens_2026`. */
const WORDS_VALUE = /^(?:[A-Z][a-z]*|[a-z]+)?\d{0,4}(?:[-_./:,@+](?:[A-Z][a-z]*|[a-z]+)?\d{0,4})+$/;

/**
 * True when the unquoted value of an environment variable can be a secret. It
 * needs a letter and a digit; a reference, a path, a URL, an example and
 * readable words with a number are not one.
 */
function isEnvSecret(value: string): boolean {
  if (!/[A-Za-z]/.test(value) || !/\d/.test(value)) return false;
  if (/^(?:[${[]|%\w+%|arn:|[a-z][a-z0-9+.-]{0,31}:\/\/)/i.test(value)) return false;
  return !TYPED_SAMPLE.test(value) && !WORDS_VALUE.test(value) && !isMember(value) && !looksLikeReference(value);
}

/**
 * True when the name says that the value is not a secret or is made for one page or request: a form
 * field such as `name="authenticity_token"`, a key that is public, the place in a list. Most pairs
 * with the lone name `token` are a form field too.
 */
function isPageToken(match: string): boolean {
  const pair = /^(?:name|key)["']?\s*[:=]\s*["']?([\w.:-]+)|\bname=["']([\w.:-]+)/i.exec(match);
  const name = pair?.[1] ?? pair?.[2] ?? /^<([\w.:-]+)/.exec(match)?.[1] ?? "";
  if (/public|publishable|csrf|xsrf|authenticity|verification|(?<![a-z])(?:form|next|page|sync|continuation)[_.-]?token/i.test(name)) return true;
  // a form field has a `name`; with `key` it is the setting of a request in Postman
  return pair !== null && /^_?token$/.test(name) && !/^key/i.test(match);
}

/** A value that code reads from an object: `stripe3DSData.paymentIntent.clientSecret`. */
function isMember(value: string): boolean {
  const parts = value.split(".");
  return parts.length > 1 && parts.every((part) => /^[a-z_]\w*$/.test(part) && part.replace(/\D/g, "").length < 3) && /[a-z]{4}/.test(parts.at(-1)!);
}

const VARIABLE = /\$\{[^}]*\}|\$[A-Za-z_]\w*/g;

/**
 * True when a quoted value points at a secret instead of being one: a file
 * path, a URL without credentials, a `${VAR}` reference or the name of an
 * environment variable. Agent config files are full of keys such as
 * `apiKeyHelper` or `token_endpoint` whose values are exactly that.
 */
function looksLikeReference(value: string): boolean {
  if (/^(?:\/|~\/|\.\.?\/|[A-Za-z]:[\\/])/.test(value)) return true;
  // a password inside a URL is still reported by the url-credentials rule
  if (/^https?:\/\/[^\s@]+$/i.test(value)) return true;
  if (/^[A-Z][A-Z0-9_]*(?:,[A-Z][A-Z0-9_]*)*$/.test(value)) return true;
  // names in a vault, one or a list: `UPLOAD-KEYSTORE-PASSWORD,SLACK-WEBHOOK-TEAM`; a licence key does not say what it is
  if (/^[A-Z]+(?:[-_,][A-Z]+)+$/.test(value) && /KEY|TOKEN|SECRET|PASSWORD|WEBHOOK/.test(value)) return true;
  // what a command prints, as in `$(<"$PASSWORD_FILE")`, or another text of a translation: `[%key:common::password%]`
  if (/^\$\(.*\)$|^\[%.*%\]$/.test(value)) return true;
  // the last one is a setting of an Azure VM extension
  if (/^(?:(?:env|file|op|vault):\/\/|PrivateSettingsRef:)/i.test(value)) return true;
  // the name of a resource, a digest of something, or a string that code puts together (`#{user.token}` in Ruby)
  if (/^(?:urn|arn):|^sha(?:256|384|512):[0-9a-f]{64,128}$|#\{[a-z_][\w.:]{3,}/i.test(value)) return true;
  // a secret in Google Cloud by its name: `projects/12345/secrets/app/versions/7`
  if (/^projects\/[\w-]+\/secrets\/[\w-]+(?:\/versions\/\w+)?$/.test(value)) return true;
  // what Grafana reads at the start, `$__file{/run/secrets/db}`, and what a script fills in later: `#jwtsecret#`
  if (/^\$__(?:env|file|vault)\{|^#(?=.*(?:pass|secret|token|key))[a-z_]+(?:\d[a-z_]+)?#$/i.test(value)) return true;
  // the rules for a field of a form in Laravel: `required|string|max:255`
  if (/^(?:required|nullable|sometimes|bail|string)(?:\|[a-z_]{2,20}(?::[^|]{1,80})?)+$/.test(value)) return true;
  // the Supabase CLI reads the variable: `env(OPENAI_API_KEY)`; and the number of a type in LDAP or X.509
  if (/^env\([A-Z][A-Z0-9_]*\)$|^[0-2](?:\.\d{1,10}){5,}$/.test(value)) return true;
  // the ways of RFC 7591 and OpenID Connect in which a client proves who it is
  if (/^(?:client_secret_(?:basic|post|jwt)|private_key_jwt)$/.test(value)) return true;
  // a name that a template or a batch file fills in: `@@DB_PASSWORD@@`, `__DB_PASSWORD__`, `!DB_PASSWORD!`, or a path in JSON
  if (/^(@{1,2}|__|!)[A-Z]+(?:_[A-Z\d]+)+\1$|^\$\.[A-Za-z_]+(?:\.[A-Za-z_]+)*$/.test(value)) return true;
  // the place of a secret in a store: `forgejo/admin-password`
  if (/^[a-z]+(?:[-_][a-z]+)*(?:\/[a-z]+(?:[-_][a-z]+)*)+$/.test(value) && /(?:password|secret|token|key|credential)s?$/.test(value)) return true;
  // a name under a domain, as Kubernetes labels and session keys have: `example.com/stages/consent/token`
  if (/^(?:[a-z\d-]+\.)+[a-z]{2,}\/[a-z%][a-z_./%-]*$/i.test(value)) return true;
  // a template with named fields and no digit around them: `oauth:{client_id}:access_token:{token}`
  const around = value.replace(/\{[a-z_][a-z\d_.]*\}/gi, "");
  if (around !== value && /^[a-z_./:-]*$/i.test(around)) return true;
  const rest = value.replace(VARIABLE, "");
  return rest !== value && /^[\w./:~\\-]*$/.test(rest);
}

/**
 * Names that say the value is a digest of something, not the thing itself. The
 * word must end the name: `secret_hash` is a digest, `HASH_SECRET` and
 * `hmac_sha256_secret` are keys.
 */
const DIGEST_NAME = /(?:hash|sha1|sha256|sha512|md5|digest|checksum|fingerprint)(?:_?hex)?$/i;
/** Hex in one case, at the lengths of MD5, SHA-1, SHA-256 and SHA-512. */
const DIGEST_VALUE = /^(?:[0-9a-f]{32}|[0-9a-f]{40}|[0-9a-f]{64}|[0-9a-f]{128}|[0-9A-F]{32}|[0-9A-F]{40}|[0-9A-F]{64}|[0-9A-F]{128})$/;
/**
 * Names that say the value points at a secret and is not one: the name of a
 * header, of a variable, of a stored secret, or a path to it. As with digests
 * the word must end the name (`secret_name`, not `NAME_SECRET`).
 */
const POINTER_WORDS = "name|header|label|field|param|path|file|env|var|ref|type|prefix|attr|policy|audience|action|button|tag|store|backend|provider|method|variable|image|repository|source|template|filename";
const POINTER_NAME = new RegExp(`(?:[_.-](?:${POINTER_WORDS}|${POINTER_WORDS.toUpperCase()})|${POINTER_WORDS.replace(/\b[a-z]/g, (c) => c.toUpperCase())})$`);
/** Words of letters only, joined by separators: `x-secret-key-name`, `prod/db/primary-credentials`, the prefix `api_token_active:`. No digit anywhere. */
const POINTER_VALUE = /^[./]{0,2}[A-Za-z]+(?:[-_/.:][A-Za-z]+)+[-_/.:]?$/;
/** Words written as one, as the test tag or the action of a screen is: `MasterPasswordField`. */
const CAMEL_VALUE = /^_{0,2}[A-Z]?[a-z]+(?:[A-Z][a-z]+)+$/;
/** True for words of four letters or more on average; random letters change their case far more often. */
const isCamelWords = (value: string): boolean => CAMEL_VALUE.test(value) && value.length >= 4 * (value.match(/[A-Z]/g)?.length ?? 0);
/** Helm charts name the Kubernetes secret to read that way: `auth.existingSecret: "etcd-root-password"`. */
const EXISTING_NAME = /(?:^|[._-])existing[A-Za-z]*$/;
const UUID_VALUE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * True when the catch-all rule matched a digest or an identifier whose name
 * only contains a word such as `secret` or `token`: `secret_hash` set to hex
 * of a digest's length, or `client_secret_id` set to a UUID. The name and the
 * value must both fit; a key-shaped value under such a name is still a secret.
 */
function looksLikeDigestOrId(match: string, value: string): boolean {
  const name = /^[A-Za-z0-9_.-]*/.exec(match)?.[0] ?? "";
  if (DIGEST_NAME.test(name) && DIGEST_VALUE.test(value)) return true;
  if (POINTER_NAME.test(name) && (POINTER_VALUE.test(value) || isCamelWords(value) || (/[a-z\d][-_./:]/i.test(value) && hasShortDigitWords(value)))) return true;
  // a strong name in .NET: `publicKeyToken="31bf3856ad364e35"` is the short form of a public key
  if (/publicKeyToken$/i.test(name) && /^[0-9a-f]{16}$/i.test(value)) return true;
  if (EXISTING_NAME.test(name) && POINTER_VALUE.test(value)) return true;
  return /(?:_id|Id)$/.test(name) && (UUID_VALUE.test(value) || (POINTER_VALUE.test(value) && value.includes("/")));
}

/** Letters and the separators of identifiers, and no digit. */
const LETTERS_VALUE = /^[A-Za-z_.:/-]+$/;

/** The words of an identifier in lower case: `newApiKey`, `new-api-key` and `NEW_API_KEY` are the same three. */
const wordsOf = (text: string): string[] =>
  text
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    // `FieldAWSSecretKey`: the last capital of a run starts the next word, but not in `IDs` or `OAuth`
    .replace(/(?<=[A-Z])([A-Z])(?=[A-Z](?!s(?![a-z]))[a-z])/g, "$1 ")
    .toLowerCase()
    .split(/[^a-z\d]+/)
    .filter(Boolean)
    .map((word) => (word.length > 3 ? word.replace(/s$/, "") : word));

/**
 * Words in one case each, where one with a digit has six characters at most, as in `auth0-client-secret` or
 * `com.x8bit.app.ACTION_GET_PASSWORD`. Too little for a key, as long as the rest are words of the name.
 */
function hasShortDigitWords(value: string): boolean {
  const words = value.split(/[-_./:]+/).filter(Boolean);
  return value.replace(/\D/g, "").length < 3 && words.every((word) => (/\d/.test(word) ? /^(?:[a-z\d]{1,6}|[A-Z\d]{1,6})$/ : /^(?:[a-z]+|[A-Z]+)$/).test(word));
}

/**
 * True when the value only repeats its own name, as constants and message ids
 * do: `changePassword: "label.change-password"`, `CSRF_TOKEN_KEY = "csrf_token"`.
 * The name must have two words, and the value no digits unless it is the very
 * same identifier.
 */
function repeatsName(name: string, value: string): boolean {
  const inName = wordsOf(name);
  const inValue = wordsOf(value);
  if (inName.length < 2 || inValue.length < 2) return false;
  if (inName.join() === inValue.join()) return true;
  // the same with a version: `TOKEN_KEY = "pref_access_token_v2"`
  if (/^token_?key$/i.test(name) && inValue.includes("token") && hasShortDigitWords(value.replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase())) return true;
  if (!LETTERS_VALUE.test(value)) return hasShortDigitWords(value) && inName.every((word) => inValue.includes(word));
  // the key under which an app keeps a setting: `KEY_GITHUB_TOKEN = "copilot_github_token"`, `tokenExpiryKey = "AppTokenExpiry"`
  if (/^_?KEY_|(?:token|secret|password|api_?keys?)[a-z_]*key$/i.test(name) && inValue.filter((word) => inName.includes(word)).length > 1) return true;
  return inName.every((word) => inValue.includes(word)) || inValue.every((word) => inName.includes(word));
}

/** Lower-case words and short or counted-up numbers: `login-test-key-32-bytes`, `test-pane-token-0123456789`. */
const NAME_LIKE = /^[a-z]{1,16}(?:[-_](?:[a-z]{1,16}|\d{1,3}|0?12345\d{0,5}))+$/;
/** No word of a language has five consonants in a row at its start or is that long without a vowel; random letters do. */
const UNREADABLE = /(?:^|[-_])[b-df-hj-np-tv-xz]{5}|[b-df-hj-np-tv-xz]{6}/;
/** What a test calls the value it made up. */
const MADE_UP = /(?:^|[-_])(?:fake|mock|fixture|synthetic)(?=$|[-_])|^(?:must|should)[-_](?:not|never)[-_]|^not[-_]a[-_](?:real|valid)[-_]/;
const TEST_WORD = /(?:^|[-_])tests?(?=$|[-_])/;
const CREDENTIAL_WORD = /(?:^|[-_])(?:token|key|secret|password|credential|session|bearer)s?(?=$|[-_])/;

/**
 * True when readable words say that a test made the value up: `queue-test-secret`, `fake-access-token-001`.
 * It has to say so itself and name what it stands for, because a passphrase is made of words too. People do type
 * `my-test-password`, so under the name of a password the word "test" is not enough.
 */
function isMadeUp(name: string, value: string): boolean {
  if (!NAME_LIKE.test(value) || UNREADABLE.test(value) || !CREDENTIAL_WORD.test(value)) return false;
  return MADE_UP.test(value) || (TEST_WORD.test(value) && !/passw|pwd/i.test(name));
}

/**
 * True when the catch-all rule matched text and no secret: a sentence in a
 * script that is written without spaces (translations of "Wrong password"), a
 * value that repeats its name, or the setting of a tokenizer.
 */
function looksLikeText(match: string, value: string, before: string): boolean {
  // a translation: `"Encryption password": "Krypteringspassord"`, one capitalised word under a key that is a phrase
  if (/["'][^"'=:;,(){}]+ $/.test(before) && /^\p{Lu}[\p{Ll}-]+$/u.test(value)) return true;
  if (/[^\0-\u024f]{3}/.test(value) && !/[!-~]{12}/.test(value)) return true;
  // a pattern for a token and not one: `gh[a-z]_[A-Za-z0-9]{36}`
  if (/\[[^\]\s]*[a-z\d]-[a-z\d][^\]\s]*\][{+*]/i.test(value)) return true;
  const name = /^[A-Za-z0-9_.-]*/.exec(match)?.[0] ?? "";
  if (repeatsName(name, value) || isMadeUp(name, value)) return true;
  return LETTERS_VALUE.test(value) && /tokeni[sz]/i.test(name) && !/api[_-]?key|secret|token(?!i[sz])|passw(?:or)?d|private[_-]?key/i.test(name);
}

function redact(secret: string, rule: SecretRule): string {
  // Only the rule's fixed public prefix may be shown, and only when this
  // match actually starts with it (a rule can have several prefix variants).
  const prefix = rule.previewPrefix && secret.startsWith(rule.previewPrefix) ? rule.previewPrefix : "";
  return `${prefix}${"*".repeat(8)} (${secret.length} chars)`;
}

/** Redaction rules used by `redactText` when a caller does not pass its own. */
let activeRedactionRules: readonly SecretRule[] = SECRET_RULES;

/** Sets the rules used to mask config, git and CLI output for the current run. */
export function setRedactionRules(rules?: readonly SecretRule[]): void {
  activeRedactionRules = rules?.length ? rules : SECRET_RULES;
}

/**
 * Masks every secret-looking substring in arbitrary text before it is printed:
 * config errors, git output and report paths can echo a token from a file name
 * or a message. Custom rules from the config are included in `rules`.
 */
export function redactText(text: string, rules: readonly SecretRule[] = activeRedactionRules): string {
  // path.join and path.resolve collapse "://" to ":/" in file paths, so a
  // webhook URL in a path is detected only after restoring the scheme slashes.
  // Bound the scheme: an unbounded `[a-z0-9+.-]*` backtracks from every start
  // on long dotted text ("a.a.a…"), which takes quadratic time.
  const repair = (value: string) => value.replace(/\b([a-z][a-z0-9+.-]{0,31}):\/([^/])/gi, "$1://$2");
  const sources = [text, repair(text)];
  // On Windows the same path is written "https:\host\…", with every slash turned.
  if (text.includes("\\")) sources.push(repair(text.replaceAll("\\", "/")));
  const secrets = new Set<string>();
  for (const source of sources) {
    for (const line of source.split(/\r\n|\r|\n/)) {
      for (const rule of rules) {
        for (const m of matchesOf(rule, line)) {
          const secret = m[rule.group ?? 0] ?? m[0];
          if (secret) secrets.add(secret);
        }
      }
    }
  }
  const masked = new Set<string>();
  for (const secret of secrets) {
    for (const form of [secret, secret.replace("://", ":/")]) masked.add(form).add(form.replaceAll("/", "\\"));
  }
  let out = text;
  for (const secret of [...masked].sort((a, b) => b.length - a.length)) {
    out = out.replaceAll(secret, "********");
  }
  return out;
}

/** True when the buffer looks like binary data (NUL byte in the first 8 KB). */
export function isBinary(buf: Uint8Array): boolean {
  const end = Math.min(buf.length, 8192);
  for (let i = 0; i < end; i++) if (buf[i] === 0) return true;
  return false;
}

// Characters that print nothing: soft hyphen, zero-width characters, bidi controls, BOM.
const INVISIBLE = /[\u00ad\u034f\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g;
const ESCAPE = /\\u([0-9a-f]{4})|\\x([0-9a-f]{2})|%([0-9a-f]{2})|&#x([0-9a-f]{1,6});|&#(\d{1,7});|=(3D)/gi;

// A terminal color or style, as the byte ESC or as JSON and source code write it (`\u001b[1m`, `\033[0m`).
// Its last letter would stand right before a key and hide it from every rule that starts at a word.
const TERMINAL_STYLE = /(?:\x1b|(?<!\\)\\+(?:u001b|x1b|033|e))\[[\d;:?]{0,40}[A-Za-z]/gi;

/**
 * The line as a reader or a program would see it: invisible characters and
 * terminal colors removed, and JSON, shell, URL and HTML escapes of printable
 * ASCII decoded once.
 */
function plainForm(line: string): string {
  return line
    .replace(ESCAPE, (whole, u?: string, x?: string, pct?: string, hex?: string, dec?: string, mail?: string) => {
      const code = dec === undefined ? parseInt((u ?? x ?? pct ?? hex ?? mail)!, 16) : Number(dec);
      if (code >= 0x20 && code <= 0x7e) return String.fromCharCode(code);
      // `%0A` or `\u000a` ends in a letter or digit that would hide a value right after it
      if (code === 0x09 || code === 0x0a || code === 0x0d) return code === 0x09 ? " " : "\n";
      return code <= 0xffff && String.fromCharCode(code).replace(INVISIBLE, "") === "" ? "" : whole;
    })
    .replace(INVISIBLE, "")
    .replace(TERMINAL_STYLE, "");
}

/**
 * Text inside a JSON string, as a session transcript keeps tool calls and
 * results, without its escapes: `\"password\": \"…\"` reads as written, and `\n`
 * starts a line: as written, its `n` would stand right before a key at the start
 * of that line and hide it. One pass over the line, for any depth of nesting, and
 * no JSON is parsed: a transcript line can be megabytes long or cut short. The
 * lookbehind starts each run of backslashes once, which keeps the search linear.
 */
function unescapeJson(line: string): string {
  if (!line.includes("\\")) return line;
  return line.replace(/(?<!\\)\\+(["nrt])/g, (_, c: string) => (c === '"' ? c : c === "t" ? " " : "\n"));
}

/** Lines that one wrapped token may span. */
const MAX_WRAP = 4;
// a shell ends such a line with `\`, an e-mail with `=`
// the lookbehind tries each run once: from every one of its characters it took a third of a millisecond a line
const WRAP_TAIL = /(?<![\w.:/-])[\w.:/-]{8,}(?=[\\=]?$)/;
const WRAP_HEAD = /^[ \t]*([\w.:/-]{8,})/;

/**
 * A token that a terminal or an editor broke over several lines, put together
 * again, or null. `at` is where the first line ends, `end` the line after the last one. The second half must hold
 * a letter and a digit, so two ordinary words are never joined.
 */
function joinWrapped(lines: readonly string[], i: number, skip: (line: number) => boolean): { text: string; at: number; end: number } | null {
  if (i + 1 >= lines.length) return null;
  const tail = WRAP_TAIL.exec(lines[i]!.slice(-512))?.[0];
  if (tail === undefined) return null;
  let text = tail;
  let end = i + 1;
  for (let j = i + 1; j < lines.length && j < i + MAX_WRAP && !skip(j); j++) {
    const line = lines[j]!.slice(0, 512);
    const head = WRAP_HEAD.exec(line);
    if (!head || (j === i + 1 && !(/\d/.test(head[1]!) && /[a-z]/i.test(head[1]!)))) break;
    text += head[1]!;
    end = j + 1;
    if (!/^\\?$/.test(line.slice(head[0].length))) break;
  }
  return text === tail ? null : { text, at: tail.length, end };
}

export function scanText(
  text: string,
  rules: readonly SecretRule[] = SECRET_RULES,
  /** false for text the user did not write by hand, where a marker proves nothing (generated session pages, file names) */
  honorMarkers = true,
  /** decode base64 values (levels and byte limit for this text); omitted: base64 is not looked into */
  decode?: DecodeBudget,
): SecretFinding[] {
  return scanLines(text, rules, honorMarkers, decode).findings;
}

/**
 * Whether a global regex matches at all, leaving it ready for `matchAll`.
 * `matchAll` copies the regex on every call, which cost more than the search
 * itself: nearly every line matches no rule.
 */
function mayMatch(regex: RegExp, text: string): boolean {
  regex.lastIndex = 0;
  const found = regex.test(text);
  regex.lastIndex = 0;
  return found;
}

/**
 * True when the `\b` at the start of a regex holds for all of it, so that it can be taken off and put before
 * several: no `|` outside of a group (`\ba|b`), and no reference to a group by its number.
 */
function startsAtEdge(source: string): boolean {
  let rest = source.replace(/\\[^1-9]/g, "").replace(/\[[^\]]*\]/g, "");
  for (let before = ""; before !== rest; ) {
    before = rest;
    rest = rest.replace(/\([^()]*\)/g, "");
  }
  return source.startsWith("\\b") && !rest.includes("|") && !/\\[1-9]/.test(source);
}

/**
 * The built-in rules that start at the edge of a word, nearly all of them a token with its own prefix, and for
 * each set of flags one regex that matches where any of them does; of a rule with a gate, where its gate does.
 * Most lines hold no token, and one search for thirty rules takes a fourth of the time of thirty. A new rule
 * is in by itself.
 */
export const JOINED_RULES: readonly { any: RegExp; members: readonly SecretRule[] }[] = ["", "i"].map((flags) => {
  const start = ({ gate, regex }: SecretRule) => (gate instanceof RegExp ? gate : gate ? undefined : regex);
  const members = SECRET_RULES.filter((rule) => startsAtEdge(start(rule)?.source ?? "") && start(rule)!.flags.replace("g", "") === flags);
  return { any: new RegExp(`\\b(?:${members.map((rule) => start(rule)!.source.slice(2)).join("|")})`, flags), members };
});
const JOINED_REGEXES = JOINED_RULES.map(({ any, members }) => ({ any, regexes: new Set(members.map((rule) => rule.regex)) }));

/** The rules that can match in the text; the order stays. */
function rulesFor(text: string, rules: readonly SecretRule[]): readonly SecretRule[] {
  let left = rules;
  for (const { any, regexes } of JOINED_REGEXES) {
    try {
      if (!any.test(text)) left = left.filter((rule) => !regexes.has(rule.regex));
    } catch (err) {
      // a run of millions of characters: `matchesOf` reads it in pieces
      if (!(err instanceof RangeError)) throw err;
    }
  }
  return left;
}

/** Characters of one piece when a line is read in pieces, and how far a piece reaches into the next one. */
const PIECE = 1 << 20;
const PIECE_OVERLAP = 1 << 16;

/**
 * Every match of a rule in the text. A regex engine gives up with a RangeError
 * on a run of millions of characters without a break (a signed file in one
 * line, say), which must not end the whole scan. Such a text is read in pieces;
 * of a value longer than the overlap the first part is then the match, or
 * nothing is, so `onPieces` lets the caller say that it was not fully checked.
 */
function matchesOf({ regex, gate }: SecretRule, text: string, onPieces?: () => void): Iterable<RegExpMatchArray> {
  const open = () => !gate || (gate instanceof RegExp ? gate.test(text) : gate.some((one) => one.test(text)));
  try {
    return open() && mayMatch(regex, text) ? [...text.matchAll(regex)] : [];
  } catch (err) {
    if (!(err instanceof RangeError)) throw err;
  }
  onPieces?.();
  const found: RegExpMatchArray[] = [];
  for (let at = 0; at < text.length; at += PIECE) {
    for (const match of text.slice(at, at + PIECE + PIECE_OVERLAP).matchAll(regex)) found.push(match);
  }
  return found;
}

interface LineScan {
  findings: SecretFinding[];
  suppressed: number;
  /** a line was too long for a rule to read in one piece */
  pieces: boolean;
}

/** Base64 characters in the shortest private key there is: an Ed25519 key in PKCS#8 has 64. */
const SHORTEST_KEY = 60;
const KEY_BLOCK_PART = /-----(BEGIN|END) |\\+[nrt]|[A-Za-z0-9+/]/g;

/**
 * True for the sample of documentation, a key block that is closed and has no room for a key:
 * `-----BEGIN PRIVATE KEY-----`, `...`, `-----END PRIVATE KEY-----`. A block without its end is
 * never one, since the text may have been cut there. Each walk stops at the next marker, so
 * many headers cost no more than one.
 */
function isEmptyKeyBlock(text: string, from: number, lines: readonly string[], i: number): boolean {
  let count = 0;
  for (let k = i; k < lines.length && k <= i + SHORTEST_KEY; k++) {
    KEY_BLOCK_PART.lastIndex = k === i ? from : 0;
    for (let m; (m = KEY_BLOCK_PART.exec(k === i ? text : lines[k]!)); ) {
      if (m[1]) return m[1] === "END";
      if (!m[0].startsWith("\\") && ++count >= SHORTEST_KEY) return false;
    }
  }
  return false;
}

/** `scanText` that also counts the findings dropped by the built-in sample filter or `allowPatterns`. */
function scanLines(
  text: string,
  rules: readonly SecretRule[],
  honorMarkers: boolean,
  decode?: DecodeBudget,
  /** every match that counts, also one that overlaps a reported finding, with the lines it spans (`end` is exclusive) */
  onMatch?: (rule: SecretRule, secret: string, line: number, end: number) => void,
): LineScan {
  const findings: SecretFinding[] = [];
  let suppressed = 0;
  let pieces = false;
  const lines = text.split(/\r\n|\r|\n/);
  // base64 that `base64` wrapped over several lines: decoded as one text, reported on its first line
  const wrapped64 = decode && decode.depth > 0 ? wrappedBase64(lines) : null;
  const pairs = rules.filter((rule) => rule.pair);
  const skip = (i: number) =>
    honorMarkers && (hasAllowMarker(lines[i]!) || (i > 0 && NEXT_LINE_ALLOW.test(lines[i - 1]!)));
  for (let i = 0; i < lines.length; i++) {
    if (skip(i)) continue;
    const line = lines[i]!;
    const seen = new Set<string>();
    const dropped = new Set<string>();
    const report = (rule: SecretRule, secret: string, note = "", end = i + 1) => {
      onMatch?.(rule, secret, i, end);
      // report each secret once per line, by the most specific rule
      if (seen.has(secret) || [...seen].some((s) => s.includes(secret) || secret.includes(s))) return;
      seen.add(secret);
      findings.push({
        rule: rule.id,
        description: rule.description + note,
        line: i + 1,
        preview: redact(secret, rule),
        digest: createHash("sha256").update(secret).digest("hex"),
        ...(rule.rotate ? { rotate: rule.rotate } : {}),
      });
    };
    const scan = (text: string, note = "", end?: number, only = rules) => {
      for (const rule of rulesFor(text, only)) {
        for (const m of matchesOf(rule, text, () => (pieces = true))) {
          const secret = m[rule.group ?? 0] ?? m[0];
          if (rule.group !== undefined && (looksLikePlaceholder(secret) || isPublishedKey(secret) || ENCRYPTED_VALUE.test(secret))) continue;
          if (rule.accept && !rule.accept(secret, m[0])) continue;
          if (rule.id === "private-key" && isEmptyKeyBlock(text, m.index! + m[0].length, lines, i)) continue;
          // only the catch-all rule reads a path or a variable name as "not a secret";
          // a value matched by its own format (an AWS secret key may start with "/") is one
          if (rule.id === "generic-secret" && (looksLikeReference(secret) || looksLikeDigestOrId(m[0], secret) || looksLikeText(m[0], secret, text.slice(Math.max(0, m.index! - 60), m.index)))) continue;
          if (isSuppressed(rule, secret)) {
            // the decoded spelling of a dropped value is not a second one
            if (!dropped.has(secret) && !dropped.has(plainForm(secret))) suppressed++;
            dropped.add(secret);
            continue;
          }
          report(rule, secret, note, end);
        }
      }
    };
    scan(line);
    const above = i > 0 ? pairs.filter((rule) => rule.pair!.test(line)) : [];
    if (above.length) scan(`${lines[i - 1]!.slice(-300)}\n${line}`, "", undefined, above);
    const plain = plainForm(line);
    if (plain !== line) {
      // the same secret in its decoded spelling is not a second finding
      for (const secret of [...seen]) seen.add(plainForm(secret));
      scan(plain);
    }
    const unescaped = unescapeJson(plain);
    if (unescaped !== plain) scan(unescaped);
    if (decode) {
      // the finding stays on this line; the decoded text is only where it was found
      const block = wrapped64?.starts.get(i);
      if (block !== undefined) {
        let any = false;
        for (const decoded of base64Texts(block.text, decode)) {
          any = true;
          scan(decoded, " (inside base64)", block.end);
        }
        // joined text that is not text (a stray line after the run, such as `---`): decode the lines one by one
        if (!any) {
          for (let k = i; k < block.end; k++) {
            for (const decoded of base64Texts(lines[k]!, decode)) scan(decoded, " (inside base64)", block.end);
          }
        }
      } else if (!wrapped64?.members.has(i)) {
        for (const decoded of base64Texts(line, decode)) scan(decoded, " (inside base64)");
      }
    }
    const wrapped = joinWrapped(lines, i, skip);
    if (!wrapped) continue;
    // only formats that are recognisable on their own, and only across the break
    for (const rule of rules) {
      if (rule.group !== undefined) continue;
      if (!mayMatch(rule.regex, wrapped.text)) continue;
      for (const m of wrapped.text.matchAll(rule.regex)) {
        if (m.index > wrapped.at - 8 || m.index + m[0].length < wrapped.at + 8) continue;
        if (looksLikePlaceholder(m[0])) continue;
        if (isSuppressed(rule, m[0])) {
          if (!dropped.has(m[0])) suppressed++;
          dropped.add(m[0]);
          continue;
        }
        report(rule, m[0], "", wrapped.end);
      }
    }
  }
  return { findings, suppressed, pieces };
}

const KEY_BEGIN = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY/;
const KEY_END = /-----END (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/;
/** How far below its first line the last line of a private key is looked for. */
const KEY_LINES = 200;
/** What may stand before the key text in quoted, numbered or diff output, and after it in code. */
const KEY_LEAD = /^\s*(?:\d+\s*[:|\u2192\t]\s*)?[\s>|+"'`\u2502-]*/;
const KEY_TRAIL = /(?:\\[nr])*["'`,;+\\\s]*$/;

/**
 * The line after the last one of a private key that starts on line `i`. The
 * scan reports only the first line, but all of the key has to go. Without a
 * last line (a shortened tool result) everything that looks like key text does.
 */
function privateKeyEnd(lines: readonly string[], i: number): number {
  if (KEY_END.test(plainForm(lines[i]!))) return i + 1;
  const limit = Math.min(lines.length, i + 1 + KEY_LINES);
  for (let k = i + 1; k < limit; k++) {
    if (KEY_END.test(plainForm(lines[k]!))) return k + 1;
    // text of a page is indented, so this is the next heading or a note of the page itself
    if (/^\S/.test(lines[k]!) && /^\s/.test(lines[i]!)) break;
  }
  let end = i + 1;
  for (let k = end; k < lines.length; k++) {
    const core = lines[k]!.replace(KEY_LEAD, "").slice(0, 4096).replace(KEY_TRAIL, "");
    if (core === "") continue; // dropped only when more of the key follows
    const text = /^[A-Za-z0-9+/=]+$/.test(core);
    const full = (text && core.length >= 24) || /[A-Za-z0-9+/]{40}/.test(core) || /^[A-Z][A-Za-z]*-[A-Z][A-Za-z]*: /.test(core);
    // the last line of a key can be short; a lone word after a lone first line is not part of one
    if (!full && !(text && end > i + 1)) break;
    end = k + 1;
    if (!full) break;
  }
  return end;
}

/** A value this long that mixes letters and digits is masked wherever the text repeats it; "postgres" is not. */
const isDistinct = (secret: string) => secret.length >= 12 && /\d/.test(secret) && /[A-Za-z]/.test(secret);

const MASK_PASSES = 10;

/**
 * The text with every finding replaced by `[REDACTED:<rule>]`, and how many
 * values each rule found. A value that is not in the line as it was found
 * (escaped, in base64, broken over lines) takes its whole line or lines with
 * it. The result is scanned again until nothing is left; what remains after
 * the last pass is for the caller's own scan to report.
 */
export function maskSecrets(
  text: string,
  rules: readonly SecretRule[] = SECRET_RULES,
  decodeDepth: number = DEFAULT_DECODE_DEPTH,
): { text: string; masked: Record<string, number> } {
  const masked: Record<string, number> = {};
  for (let pass = 0; pass < MASK_PASSES; pass++) {
    const found: { rule: SecretRule; secret: string; line: number; end: number }[] = [];
    // an allow marker in a transcript was not put there by the owner of the archive
    const { findings } = scanLines(text, rules, false, newDecodeBudget(decodeDepth), (rule, secret, line, end) =>
      found.push({ rule, secret, line, end }),
    );
    if (!found.length) break;
    for (const { rule } of findings) masked[rule] = (masked[rule] ?? 0) + 1;
    // lines at even places, the line breaks between them at odd ones
    const parts = text.split(/(\r\n|\r|\n)/);
    const lines = parts.filter((_, i) => i % 2 === 0);
    const values = new Map<string, string>();
    const byLine = new Map<number, typeof found>();
    for (const match of found) {
      const list = byLine.get(match.line);
      if (list) list.push(match);
      else byLine.set(match.line, [match]);
      // the first rule is the most specific one, as in the report
      if (match.rule.id !== "private-key" && isDistinct(match.secret) && !values.has(match.secret)) values.set(match.secret, match.rule.id);
    }
    const gone = new Set<number>();
    for (const [i, matches] of byLine) {
      const line = lines[i]!;
      const key = matches.find((m) => m.rule.id === "private-key");
      if (key && KEY_BEGIN.test(plainForm(line))) {
        const end = privateKeyEnd(lines, i);
        const begin = line.search(KEY_BEGIN);
        const last = KEY_END.exec(line);
        const rest = begin >= 0 && last && last.index > begin ? line.slice(last.index + last[0].length) : "";
        parts[2 * i] = (begin >= 0 ? line.slice(0, begin) : /^\s*/.exec(line)![0]) + marker("private-key") + rest;
        for (let k = i + 1; k < end; k++) gone.add(k);
        continue;
      }
      const inLine = new Map(matches.filter((m) => line.includes(m.secret)).reverse().map((m) => [m.secret, m.rule.id]));
      if (inLine.size) {
        parts[2 * i] = replaceValues(line, inLine);
        continue;
      }
      parts[2 * i] = /^\s*/.exec(line)![0] + marker(matches[0]!.rule.id);
      for (let k = i + 1; k < Math.max(...matches.map((m) => m.end)); k++) gone.add(k);
    }
    text = replaceValues(parts.filter((_, at) => !gone.has(Math.ceil(at / 2))).join(""), values);
  }
  return { text, masked };
}

const marker = (rule: string) => `[REDACTED:${rule}]`;

/** Replaces the values in one go, the longest first, so a marker is never searched. */
function replaceValues(text: string, values: ReadonlyMap<string, string>): string {
  if (!values.size) return text;
  const any = [...values.keys()].sort((a, b) => b.length - a.length).map((v) => v.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&"));
  return text.replace(new RegExp(any.join("|"), "g"), (value) => marker(values.get(value)!));
}

/** Decodes a text file (UTF-16 with a BOM, UTF-8 otherwise), or null for binary data. */
export function decodeText(buf: Uint8Array): string | null {
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder("utf-16le").decode(buf);
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder("utf-16be").decode(buf);
  if (isBinary(buf)) return null;
  // TextDecoder strips a UTF-8 BOM
  return new TextDecoder("utf-8").decode(buf);
}

/** Why a file is listed as not fully scanned when its base64 values were not all decoded. */
export const BASE64_LIMIT_REASON = "base64 values over the decode limit";

/** Why a file is listed as not fully scanned when a line has millions of characters without a break. */
export const LONG_LINE_REASON = "a line too long to read in one piece";

export interface FileScan {
  findings: SecretFinding[];
  /** findings dropped by the built-in sample filter or `secrets.allowPatterns` */
  suppressed: number;
  /** why the file could not be read, or null when it was scanned */
  unscanned: string | null;
}

/**
 * Scans the bytes of one file to be archived. Gzip, zstd and ZIP (which includes
 * .docx and .xlsx) are opened in memory first, up to `maxBytes` of output, so a
 * compressed note is scanned like a plain one. Of a tar archive, as it is or in
 * a gzip, each file is scanned on its own. Only one level is opened. Of a
 * file that is corrupt or over the size limit once decompressed the first part
 * is scanned. Such a file, and a binary one, is reported as unscanned instead
 * of passing silently.
 */
export function scanFile(
  buf: Uint8Array,
  maxBytes: number,
  honorMarkers = true,
  rules: readonly SecretRule[] = SECRET_RULES,
  /** how many levels of base64 to look into (0 switches it off) */
  decodeDepth: number = DEFAULT_DECODE_DEPTH,
): FileScan {
  let content = buf;
  let partly: string | undefined;
  const packed = isGzip(buf) ? "gzip" : isZstd(buf) && canUnpackZstd ? "zstd" : null;
  if (packed) {
    const { data, problem } = unpack(packed, buf, maxBytes);
    content = data;
    if (problem) partly = `${packed} file not fully checked: ${problem === "corrupt" ? "corrupt" : "larger than the size limit once unpacked"}`;
  }
  const budget = newDecodeBudget(decodeDepth);
  if (isTar(content)) {
    const entries: ContainerEntry[] = [];
    const { problems, rest } = readTar(content, (entry) => entries.push(entry));
    const scan = scanEntries("tar", scanContent(rest, honorMarkers, rules, budget), (onEntry) => {
      entries.forEach(onEntry);
      return problems;
    });
    // the part of a gzip that could be unpacked ends in the middle of an entry
    return partly ? { ...scan, unscanned: partly } : scan;
  }
  const outer = scanContent(content, honorMarkers, rules, budget);
  if (partly) return { ...outer, unscanned: partly };
  // a ZIP inside a gzip is a second level, which stays closed
  if (content !== buf || !isZip(content)) return outer;
  return scanEntries("ZIP", outer, (onEntry) => readZip(content, maxBytes, onEntry));

  /** Adds the findings in the files of a container to those in its raw bytes. */
  function scanEntries(format: string, outer: FileScan, read: (onEntry: (entry: ContainerEntry) => void) => Iterable<string>): FileScan {
    const findings: SecretFinding[] = [];
    let suppressed = outer.suppressed;
    let text = false;
    let nested = false;
    let limited = false;
    let long = outer.unscanned === LONG_LINE_REASON;
    const key = (f: SecretFinding) => `${f.rule}\0${f.digest}`;
    const problems: string[] = [
      ...read(({ name, data }) => {
        if (isZip(data) || isGzip(data) || isZstd(data)) nested = true;
        const inner = scanContent(data, honorMarkers, rules, budget);
        if (inner.unscanned !== "binary") text = true;
        if (inner.unscanned === LONG_LINE_REASON) long = true;
        const joined = isOfficeText(name) ? scanOfficeText(data, honorMarkers, rules, decodeDepth) : null;
        if (joined?.unscanned) limited = true;
        // both read the same text, so neither the counts nor the findings are added up
        suppressed += Math.max(inner.suppressed, joined?.suppressed ?? 0);
        const known = new Set(inner.findings.map(key));
        const found = [...inner.findings, ...(joined?.findings.filter((f) => !known.has(key(f))) ?? [])];
        for (const finding of found) findings.push({ ...finding, member: name });
      }),
    ];
    if (nested) problems.push("another archive inside");
    if (budget.truncated || limited) problems.push(BASE64_LIMIT_REASON);
    if (long) problems.push(LONG_LINE_REASON);
    // An entry stored without compression was already found in the raw bytes: name its place once.
    const inside = new Set(findings.map(key));
    return {
      findings: [...outer.findings.filter((f) => !inside.has(key(f))), ...findings],
      suppressed,
      unscanned: problems.length ? `${format} file not fully checked: ${problems.join(", ")}` : text ? null : "binary",
    };
  }
}

interface ContainerEntry {
  name: string;
  data: Uint8Array;
}

const isGzip = (buf: Uint8Array) => buf[0] === 0x1f && buf[1] === 0x8b;
const isZstd = (buf: Uint8Array) => buf[0] === 0x28 && buf[1] === 0xb5 && buf[2] === 0x2f && buf[3] === 0xfd;

/** Scans the paragraphs of an Office document, with the text runs of each put together. Findings point at lines of the XML. */
function scanOfficeText(data: Uint8Array, honorMarkers: boolean, rules: readonly SecretRule[], decodeDepth: number): FileScan {
  const { lines, at } = officeText(decodeText(data) ?? "");
  const budget = newDecodeBudget(decodeDepth);
  const { findings, suppressed } = scanLines(lines.join("\n"), rules, honorMarkers, budget);
  return {
    findings: findings.map((f) => ({ ...f, line: at[f.line - 1]! })),
    suppressed,
    unscanned: budget.truncated ? BASE64_LIMIT_REASON : null,
  };
}

/** Scans bytes as they are: text, or the readable part of a binary file. */
function scanContent(content: Uint8Array, honorMarkers: boolean, rules: readonly SecretRule[], budget: DecodeBudget): FileScan {
  // a file that hit the decode limit was not fully checked, whatever else is true of it
  const done = ({ findings, suppressed, pieces }: LineScan, unscanned: string | null): FileScan => ({
    findings,
    suppressed,
    unscanned: budget.truncated ? BASE64_LIMIT_REASON : pieces ? LONG_LINE_REASON : unscanned,
  });
  const text = decodeText(content);
  // One NUL byte must not switch the scan off. Token formats are ASCII, so
  // read the bytes as Latin-1 and drop the NULs, which also turns UTF-16
  // text without a BOM back into readable lines. Four or more in a row are
  // filler (UTF-32 has three): what stands on either side is not one word. The
  // file still counts as not fully scanned. The upper bound keeps megabytes of
  // zeros, as in a disk image, within the stack of the regex engine.
  if (text === null) {
    const readable = Buffer.from(content).toString("latin1").replace(/\0{4,1000}/g, " ").replaceAll("\0", "");
    return done(scanLines(readable, rules, honorMarkers, budget), "binary");
  }
  // Text in another encoding (Latin-1, Windows-1252) decodes to replacement
  // characters. Token formats are ASCII, so the findings are still right, but
  // the file is counted as "not text" instead of passing as a clean scan.
  if (!isUtf16(content) && !isValidUtf8(content)) {
    return done(scanLines(text, rules, honorMarkers, budget), "not text");
  }
  return done(scanLines(text, rules, honorMarkers, budget), null);
}

/** Scans a part of a text file that is too large to be read at once. */
export function scanPiece(content: Uint8Array, rules: readonly SecretRule[], decodeDepth: number = DEFAULT_DECODE_DEPTH): FileScan {
  return scanContent(content, true, rules, newDecodeBudget(decodeDepth));
}

const isUtf16 = (buf: Uint8Array) => (buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff);

function isValidUtf8(buf: Uint8Array): boolean {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(buf);
    return true;
  } catch {
    return false;
  }
}

export function scanBuffer(buf: Uint8Array): SecretFinding[] {
  const text = decodeText(buf);
  return text === null ? [] : scanText(text);
}

/** The `secrets` section of the config: built-in rules to switch off, the user's own rules and values to let through. */
export interface SecretsConfig {
  disabledRules: string[];
  /** regular expressions; a finding whose value matches one is dropped (and counted) */
  allowPatterns?: string[];
  rules: { id: string; description: string; pattern: string; flags: string }[];
}

/** The rules a run scans with: the built-in ones that are not disabled, then the custom ones. */
export function buildSecretRules(config?: SecretsConfig): readonly SecretRule[] {
  if (!config || (config.disabledRules.length === 0 && config.rules.length === 0 && !config.allowPatterns?.length)) return SECRET_RULES;
  const allow = allowPatterns(config);
  const withAllow = <T extends SecretRule>(rule: T): T => (allow.length ? { ...rule, allow } : rule);
  return [
    ...SECRET_RULES.filter((rule) => !config.disabledRules.includes(rule.id)).map(withAllow),
    ...config.rules.map((rule) =>
      withAllow({
        id: rule.id,
        description: rule.description,
        // every rule is used with matchAll, which needs the global flag
        regex: new RegExp(rule.pattern, `g${rule.flags}`),
      }),
    ),
  ];
}

/** One line that keeps a weakened scan visible, or null when no rule is disabled. */
export function disabledRulesNotice(config?: SecretsConfig): string | null {
  return config?.disabledRules.length ? `secret rules disabled: ${config.disabledRules.join(", ")}` : null;
}

/** One line for the summary: how many findings were let through, or null when nothing was and no pattern is set. */
export function suppressedNotice(count: number, config?: SecretsConfig): string | null {
  if (count === 0 && !config?.allowPatterns?.length) return null;
  const by = config?.allowPatterns?.length ? "the built-in sample filter or secrets.allowPatterns" : "the built-in sample filter";
  return `${count} ${count === 1 ? "finding" : "findings"} let through by ${by}`;
}
