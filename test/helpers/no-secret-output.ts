import assert from "node:assert/strict";

/**
 * Asserts that no line of output contains any substring of `secret` longer than
 * `allowedPrefix` (the rule's fixed public prefix, or "" for generic rules).
 * Shared by text, JSON and SARIF redaction tests.
 *
 * Substrings shorter than four characters, or made only of punctuation, are
 * ignored: ordinary report text and temp paths can contain a single "-", " "
 * or "a" by chance. Every substring of four or more characters that includes a
 * letter or digit is checked, so a pre-prefix head leak is always caught.
 *
 * The six random characters that `mkdtemp` puts at the end of a temp folder of
 * these tests are left out: they can spell four characters of the secret.
 */
export function assertNoSecretInOutput(
  lines: readonly string[] | string,
  secret: string,
  allowedPrefix = "",
): void {
  const rows = typeof lines === "string" ? [lines] : lines;
  const min = Math.max(4, allowedPrefix.length + 1);
  for (const row of rows) {
    const line = row.replace(/(\bvefkit-[a-z-]+-)[A-Za-z0-9]{6}(?![A-Za-z0-9])/g, "$1");
    for (let len = min; len <= secret.length; len++) {
      for (let i = 0; i + len <= secret.length; i++) {
        const window = secret.slice(i, i + len);
        if (!/[a-z0-9]/i.test(window)) continue;
        assert.ok(!line.includes(window), `output leaked a secret substring: ${JSON.stringify(window)}`);
      }
    }
  }
}
