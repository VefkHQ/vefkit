import { TextDecoder } from "node:util";

/**
 * Base64 values inside text, for the secret scan: a token that a person pasted
 * as `echo … | base64` or a Kubernetes secret hides its plain text from the
 * rules. Each token is decoded and the decoded text is scanned like any other.
 */

/** Tokens shorter than this are not decoded (a short value is a word, not a pasted file). */
export const MIN_BASE64_LENGTH = 24;
/** `archive.decodeDepth` when the config does not set it: decode a token once. */
export const DEFAULT_DECODE_DEPTH = 1;
/** The highest `archive.decodeDepth` (base64 inside base64 inside base64). */
export const MAX_DECODE_DEPTH = 3;
/** Decoded bytes the scan of one file may produce, over all tokens and levels. */
export const MAX_DECODED_BYTES = 8 * 1024 * 1024;

// The payload of an image, audio or video data: URL is a file, not text.
const MEDIA_DATA_URL_HEAD = /data:(?:image|audio|video)\/[\w.+-]+(?:;[\w.=+-]+)*;base64,/gi;

// Standard and URL-safe alphabets. `{24,}` over a multi-megabyte run overflows the
// regex engine's stack while `+` does not, so runs are found with `+` and measured.
const RUN = /[A-Za-z0-9+/_-]+/g;

/** Runs of base64 characters of at least MIN_BASE64_LENGTH, with their `=` padding; media data: payloads are skipped. */
function* tokens(line: string): Generator<string> {
  const media = new Set<number>(); // where the payload of each image, audio or video data: URL starts
  if (line.includes("base64,")) for (const m of line.matchAll(MEDIA_DATA_URL_HEAD)) media.add(m.index + m[0].length);
  for (const m of line.matchAll(RUN)) {
    if (m[0].length < MIN_BASE64_LENGTH || media.has(m.index)) continue;
    let end = m.index + m[0].length;
    for (let pad = 0; pad < 2 && line.charCodeAt(end) === 61; pad++) end++; // `=` padding
    yield line.slice(m.index, end);
  }
}

// Text only: no control characters except tab, newline and carriage return.
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const UTF8 = new TextDecoder("utf-8", { fatal: true });

/** What the scan of one file may still decode. */
export interface DecodeBudget {
  depth: number;
  bytesLeft: number;
}

export const newDecodeBudget = (depth: number = DEFAULT_DECODE_DEPTH): DecodeBudget => ({
  depth,
  bytesLeft: MAX_DECODED_BYTES,
});

function decodeToken(token: string): string | null {
  const bare = token.replace(/=+$/, "");
  if (bare.length % 4 === 1) return null;
  const bytes = Buffer.from(bare, "base64");
  let text: string;
  try {
    text = UTF8.decode(bytes);
  } catch {
    return null; // not UTF-8: an image, an archive, a hash
  }
  return CONTROL.test(text) ? null : text;
}

/**
 * The text of every base64 token in `line`, and of the base64 tokens inside
 * those, down to `budget.depth` levels. Payloads of image, audio and video
 * `data:` URLs are skipped, and so is everything once `budget.bytesLeft` is
 * used up. Decoding costs the size of the token even when the result is
 * binary, so a large blob cannot slow a run.
 */
export function* base64Texts(line: string, budget: DecodeBudget, level = 1): Generator<string> {
  if (level > budget.depth || line.length < MIN_BASE64_LENGTH) return;
  for (const value of tokens(line)) {
    const size = Math.floor((value.length * 3) / 4);
    if (size > budget.bytesLeft) {
      budget.bytesLeft = 0; // the limit is reached: nothing later in the file is decoded
      return;
    }
    budget.bytesLeft -= size;
    const text = decodeToken(value);
    if (text === null) continue;
    yield text;
    yield* base64Texts(text, budget, level + 1);
  }
}
