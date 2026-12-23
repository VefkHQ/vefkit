import path from "node:path";

/**
 * Makes text from disk safe to print on one terminal line. A file name can
 * hold a line break or a terminal escape sequence; printed raw, it could forge
 * a line of the report ("✓ Secret scan: clean.") or erase its own finding.
 * Control characters become visible escapes; everything else, including
 * spaces, non-ASCII letters and emoji, is kept.
 *
 * Escaped: C0 controls (U+0000-U+001F, with \n, \r and \t spelled out), DEL,
 * C1 controls (U+0080-U+009F), the line and paragraph separators
 * (U+2028, U+2029) and the bidirectional controls that reorder a line
 * (U+202A-U+202E, U+2066-U+2069).
 */
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
const NAMED: Record<string, string> = { "\n": "\\n", "\r": "\\r", "\t": "\\t" };

export function printable(text: string): string {
  return text.replace(UNSAFE, (char) => {
    const code = char.charCodeAt(0);
    return NAMED[char] ?? (code <= 0xff ? `\\x${code.toString(16).padStart(2, "0")}` : `\\u${code.toString(16).padStart(4, "0")}`);
  });
}

/**
 * A path as vefkit prints and writes it: with "/" on every operating system,
 * so a report, a JSON document or a baseline made on Windows matches one made
 * on Linux. A no-op where the separator already is "/".
 */
export function portable(file: string, separator: string = path.sep): string {
  return separator === "/" ? file : file.split(separator).join("/");
}

/** A path ready for one terminal line: portable, with control characters escaped. */
export const printablePath = (file: string): string => printable(portable(file));
