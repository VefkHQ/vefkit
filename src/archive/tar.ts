/**
 * A reader for tar archives, only as much as the secret scan needs: it hands
 * out the bytes of each file with its name. Nothing is written to disk and a
 * name is never used as a path. Format:
 * https://pubs.opengroup.org/onlinepubs/9799919799/utilities/pax.html
 *
 * The archive may be damaged or made to mislead a scanner, so every byte that
 * does not reach `onEntry` comes back in `rest`, which is scanned as well.
 */

/** A header takes 512 bytes, so an archive at the default size limit cannot hold this many. */
export const MAX_TAR_ENTRIES = 50_000;

export interface TarEntry {
  name: string;
  data: Uint8Array;
}

/** What kept an entry, or a part of the archive, from being read as a file. */
export type TarProblem = "corrupt" | "a sparse file" | "more entries than the limit";

export interface TarRead {
  problems: Set<TarProblem>;
  /**
   * The headers and everything that was not handed out as a file. A file that
   * was handed out is left as its line breaks, so a line here is the same line
   * of the archive.
   */
  rest: Buffer;
}

const BLOCK = 512;
const SIZE = 124;
const CHECKSUM = 148;
const TYPE = 156;
const MAGIC = 257;
const PREFIX = 345;
/** Where GNU tar says that more blocks with a map of a sparse file follow. */
const SPARSE_MORE = 482;
const SPARSE_MORE_AGAIN = 504;

const SPACE = Buffer.from(" ");

/** The text of a header field, up to the first NUL. */
function field(buf: Buffer, at: number, length: number): string {
  const end = buf.indexOf(0, at);
  return buf.toString("utf8", at, end < 0 || end > at + length ? at + length : end);
}

/** A number in a header field: octal digits, or base 256 for a large one. -1 when it is neither. */
function number(buf: Buffer, at: number, length: number): number {
  if (buf[at] === 0x80) {
    let value = 0;
    for (let i = at + 1; i < at + length; i++) value = value * 256 + buf[i]!;
    return Number.isSafeInteger(value) ? value : -1;
  }
  const text = field(buf, at, length).trim();
  return /^[0-7]*$/.test(text) ? parseInt(text || "0", 8) : -1;
}

/** True when the block at `at` is a tar header: the magic word, and a checksum that fits. */
function isHeader(buf: Buffer, at: number): boolean {
  if (at + BLOCK > buf.length || buf.toString("latin1", at + MAGIC, at + MAGIC + 5) !== "ustar") return false;
  // the checksum field itself counts as eight spaces
  let sum = 8 * 0x20;
  for (let i = 0; i < BLOCK; i++) if (i < CHECKSUM || i >= CHECKSUM + 8) sum += buf[at + i]!;
  return number(buf, at + CHECKSUM, 8) === sum && number(buf, at + SIZE, 12) >= 0;
}

const asBuffer = (bytes: Uint8Array) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** Recognised by its content, whatever the file is called. */
export function isTar(bytes: Uint8Array): boolean {
  return isHeader(asBuffer(bytes), 0);
}

/** The records of a pax header, `LENGTH KEY=VALUE\n` each. Reading stops at a record that does not fit. */
function paxRecords(data: Buffer): Map<string, string> {
  const records = new Map<string, string>();
  for (let at = 0; at < data.length; ) {
    const space = data.indexOf(0x20, at);
    if (space < 0 || space - at > 10) break;
    const end = at + Number(data.toString("latin1", at, space));
    const equals = data.indexOf(0x3d, space);
    if (!(end > space) || end > data.length || equals < 0 || equals >= end) break;
    records.set(data.toString("utf8", space + 1, equals), data.toString("utf8", equals + 1, end - 1));
    at = end;
  }
  return records;
}

/** NULs as one space each run: they only fill a field or a block, and text next to them is a word of its own. */
function withoutNuls(part: Buffer): Buffer {
  return Buffer.from(part.toString("latin1").replace(/\0{1,1000}/g, " "), "latin1");
}

/** The line breaks of a part and nothing else, or a space. */
function lineBreaks(part: Buffer): Buffer {
  let count = 0;
  for (let at = part.indexOf(0x0a); at >= 0; at = part.indexOf(0x0a, at + 1)) count++;
  return count ? Buffer.alloc(count, 0x0a) : SPACE;
}

/**
 * Calls `onEntry` for every file in the archive, one at a time. Of a file that
 * is cut off it gets the part that is there. A block that should be a header
 * and is not one is skipped, so a damaged place does not hide what follows it.
 */
export function readTar(bytes: Uint8Array, onEntry: (entry: TarEntry) => void, maxEntries: number = MAX_TAR_ENTRIES): TarRead {
  const buf = asBuffer(bytes);
  const problems = new Set<TarProblem>();
  const rest: Buffer[] = [];
  /** Keeps bytes as they are; the space makes what comes next a word of its own. */
  const keep = (part: Buffer) => rest.push(part, SPACE);
  let entries = 0;
  /** name and size from a record in front of the entry they belong to */
  let longName: string | undefined;
  let longSize: number | undefined;
  /** start of a stretch of blocks that are no headers, or -1 */
  let unknown = -1;
  const endUnknown = (to: number) => {
    if (unknown < 0) return;
    const part = buf.subarray(unknown, to);
    unknown = -1;
    // blocks of zeros end an archive; another one may follow them
    if (!part.some((byte) => byte !== 0)) return;
    problems.add("corrupt");
    keep(part);
  };

  let at = 0;
  while (at < buf.length) {
    if (!isHeader(buf, at)) {
      if (unknown < 0) unknown = at;
      at += BLOCK;
      continue;
    }
    endUnknown(at);
    if (entries === maxEntries) {
      problems.add("more entries than the limit");
      keep(buf.subarray(at));
      break;
    }
    entries++;
    rest.push(withoutNuls(buf.subarray(at, at + BLOCK)));
    const type = String.fromCharCode(buf[at + TYPE]!);
    let from = at + BLOCK;
    if (type === "S") {
      for (let more = buf[at + SPARSE_MORE]; more && from + BLOCK <= buf.length; from += BLOCK) {
        more = buf[from + SPARSE_MORE_AGAIN];
        keep(buf.subarray(from, from + BLOCK));
      }
    }
    // links, devices and folders have no content; if something follows one anyway it is no header and is kept
    const size = /[1-6]/.test(type) ? 0 : (longSize ?? number(buf, at + SIZE, 12));
    const to = Math.min(from + size, buf.length);
    if (from + size > buf.length) problems.add("corrupt");
    const data = buf.subarray(from, to);
    at = from + Math.ceil(size / BLOCK) * BLOCK;

    // what fills the last block should be zeros
    const filler = buf.subarray(to, Math.min(at, buf.length));
    if (filler.some((byte) => byte !== 0)) keep(filler);

    if (type === "x") {
      keep(data);
      const records = paxRecords(data);
      longName = records.get("path") ?? longName;
      const wide = records.get("size");
      if (wide !== undefined && /^\d{1,15}$/.test(wide)) longSize = Number(wide);
      continue;
    }
    if (type === "L" || type === "K" || type === "g") {
      keep(data);
      if (type === "L") longName = field(data, 0, data.length);
      continue;
    }
    if (type === "S") {
      problems.add("a sparse file");
      keep(data);
    } else if (data.length) {
      const header = from - BLOCK;
      // GNU tar keeps other things where POSIX has the first part of a long name
      const prefix = buf[header + MAGIC + 5] === 0 ? field(buf, header + PREFIX, 155) : "";
      onEntry({ name: longName ?? (prefix ? `${prefix}/` : "") + field(buf, header, 100), data });
      rest.push(lineBreaks(data));
    }
    longName = undefined;
    longSize = undefined;
  }
  endUnknown(buf.length);
  return { problems, rest: Buffer.concat(rest) };
}
