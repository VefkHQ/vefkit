import { isUtf8 } from "node:buffer";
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

// Standard and URL-safe alphabets.
const IN_ALPHABET = new Uint8Array(128);
for (const char of "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/_-") IN_ALPHABET[char.charCodeAt(0)] = 1;

/**
 * Where each run of at least MIN_BASE64_LENGTH characters starts and ends. Such a run
 * covers one of every MIN_BASE64_LENGTH places, so only those are looked at: most of a
 * text is short words, and a regex would stop at each of them.
 */
function* runs(text: string): Generator<[start: number, end: number]> {
  const inRun = (i: number) => IN_ALPHABET[text.charCodeAt(i)] === 1;
  let from = 0; // no run that is still to be found starts before this
  let at = MIN_BASE64_LENGTH - 1;
  while (at < text.length) {
    let end = at;
    if (inRun(at)) {
      let start = at;
      while (start > from && inRun(start - 1)) start--;
      while (end < text.length && inRun(end)) end++;
      if (end - start >= MIN_BASE64_LENGTH) yield [start, end];
    }
    from = end + 1;
    at = end + MIN_BASE64_LENGTH;
  }
}

/** Runs of base64 characters of at least MIN_BASE64_LENGTH, with their `=` padding; media data: payloads are skipped. */
function* tokens(line: string): Generator<string> {
  const media = new Set<number>(); // where the payload of each image, audio or video data: URL starts
  if (line.includes("base64,")) for (const m of line.matchAll(MEDIA_DATA_URL_HEAD)) media.add(m.index + m[0].length);
  for (const [start, runEnd] of runs(line)) {
    if (media.has(start)) continue;
    let end = runEnd;
    for (let pad = 0; pad < 2 && line.charCodeAt(end) === 61; pad++) end++; // `=` padding
    yield line.slice(start, end);
  }
}

// Text only: no control characters except tab, newline and carriage return.
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const UTF8 = new TextDecoder("utf-8", { fatal: true });

/** What the scan of one file may still decode. */
export interface DecodeBudget {
  depth: number;
  bytesLeft: number;
  /** a value was left undecoded because the byte limit was reached */
  truncated: boolean;
}

export const newDecodeBudget = (depth: number = DEFAULT_DECODE_DEPTH): DecodeBudget => ({
  depth,
  bytesLeft: MAX_DECODED_BYTES,
  truncated: false,
});

function decodeToken(token: string): string | null {
  const bare = token.replace(/=+$/, "");
  if (bare.length % 4 === 1) return null;
  const bytes = Buffer.from(bare, "base64");
  if (!isUtf8(bytes)) return null; // an image, an archive, a hash, or just a long name
  const text = UTF8.decode(bytes);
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
      budget.truncated = true;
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

// `base64` wraps at 76 columns (Linux, MIME), `openssl base64` and PEM at 64.
const WRAP_WIDTHS = [76, 64];
const BASE64_LINE = /^[A-Za-z0-9+/_-]+$/;
const BASE64_TAIL = /^[A-Za-z0-9+/_-]*={0,2}$/;
const MEDIA_PAYLOAD_END = /data:(?:image|audio|video)\/[\w.+-]+(?:;[\w.=+-]+)*;base64,[A-Za-z0-9+/_=-]*$/i;

/**
 * Wrapped base64: runs of consecutive full-width lines (76 or 64 characters of
 * the alphabet) plus one last line (shorter, or full-width with `=` padding). `starts` maps the first line of
 * each run to its lines joined into one text and the line after the run; `members` holds every line of a
 * run, which is decoded only as part of that text. A run that follows the head
 * of an image, audio or video `data:` URL is a file and is left out. One pass,
 * and the joined text is decoded under the same byte limit as any other value.
 */
export function wrappedBase64(lines: readonly string[]): { starts: Map<number, { text: string; end: number }>; members: Set<number> } {
  const starts = new Map<number, { text: string; end: number }>();
  const members = new Set<number>();
  for (let i = 0; i < lines.length; ) {
    const width = lines[i]!.length;
    if (!WRAP_WIDTHS.includes(width) || !BASE64_LINE.test(lines[i]!)) {
      i++;
      continue;
    }
    let end = i + 1; // exclusive
    while (end < lines.length && lines[end]!.length === width && BASE64_LINE.test(lines[end]!)) end++;
    const tail = lines[end];
    const hasTail = tail !== undefined && tail.length > 0 && tail.length <= width && BASE64_TAIL.test(tail) && tail.replace(/=+$/, "").length % 4 !== 1;
    if (hasTail) end++;
    if (end - i >= 2 && !(i > 0 && MEDIA_PAYLOAD_END.test(lines[i - 1]!))) {
      starts.set(i, { text: lines.slice(i, end).join(""), end });
      for (let k = i; k < end; k++) members.add(k);
    }
    i = end;
  }
  return { starts, members };
}
