import { inflateRawSync } from "node:zlib";

/**
 * A reader for ZIP containers (.docx, .xlsx, .pptx, .epub, .zip), only as much
 * as the secret scan needs: it hands out the bytes of each entry and says what
 * it could not read. Nothing is written to disk and an entry name is never used
 * as a path. Format: https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT
 *
 * The file may be made to mislead a scanner, so a size in a header is never
 * trusted for memory, and data the index leaves out is reported.
 */

export const MAX_ZIP_ENTRIES = 10_000;

export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

/** What kept an entry, or the whole container, from being read. */
export type ZipProblem =
  | "corrupt"
  | "ZIP64"
  | "encrypted entries"
  | "an unsupported compression method"
  | "overlapping entries"
  | "data its index does not list"
  | "more entries than the limit"
  | "larger than the size limit once unpacked";

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const LOCAL_BYTES = Buffer.from("PK\x03\x04", "latin1");

const END_SIZE = 22;
const CENTRAL_SIZE = 46;
const LOCAL_SIZE = 30;

export function isZip(buf: Uint8Array): boolean {
  if (buf.length < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b) return false;
  return (buf[2] === 3 && buf[3] === 4) || (buf[2] === 5 && buf[3] === 6);
}

interface Listed {
  name: string;
  flags: number;
  method: number;
  packed: number;
  offset: number;
}

/** The end record: the last one whose comment fits in the file. */
function findEnd(buf: Buffer): number {
  const lowest = Math.max(0, buf.length - END_SIZE - 0xffff);
  for (let at = buf.length - END_SIZE; at >= lowest; at--) {
    if (buf.readUInt32LE(at) === END && at + END_SIZE + buf.readUInt16LE(at + 20) <= buf.length) return at;
  }
  return -1;
}

/** The index at the end of the file, or why it cannot be read. */
function readIndex(buf: Buffer, maxEntries: number): { listed: Listed[]; start: number; cut: boolean } | ZipProblem {
  const end = findEnd(buf);
  if (end < 0) return "corrupt";
  const total = buf.readUInt16LE(end + 10);
  const size = buf.readUInt32LE(end + 12);
  const start = buf.readUInt32LE(end + 16);
  if (end >= 20 && buf.readUInt32LE(end - 20) === ZIP64_LOCATOR) return "ZIP64";
  if (total === 0xffff || size === 0xffffffff || start === 0xffffffff) return "ZIP64";
  if (start + size !== end) return "corrupt";

  const listed: Listed[] = [];
  let at = start;
  while (at < end) {
    if (listed.length === maxEntries) return { listed, start, cut: true };
    if (at + CENTRAL_SIZE > end || buf.readUInt32LE(at) !== CENTRAL) return "corrupt";
    const nameEnd = at + CENTRAL_SIZE + buf.readUInt16LE(at + 28);
    const next = nameEnd + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
    if (next > end) return "corrupt";
    listed.push({
      name: buf.toString("utf8", at + CENTRAL_SIZE, nameEnd),
      flags: buf.readUInt16LE(at + 8),
      method: buf.readUInt16LE(at + 10),
      packed: buf.readUInt32LE(at + 20),
      offset: buf.readUInt32LE(at + 42),
    });
    at = next;
  }
  return listed.length === total ? { listed, start, cut: false } : "corrupt";
}

/** Inflates one entry, or says why not. The limit is counted while inflating. */
function inflate(packed: Uint8Array, limit: number): Uint8Array | ZipProblem {
  try {
    const { buffer, engine } = inflateRawSync(packed, { maxOutputLength: Math.max(1, limit), info: true }) as unknown as {
      buffer: Buffer;
      engine: { bytesWritten: number };
    };
    if (buffer.length > limit) return "larger than the size limit once unpacked";
    // bytes after the end of the compressed stream would go unseen
    return engine.bytesWritten === packed.length ? buffer : "corrupt";
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE" ? "larger than the size limit once unpacked" : "corrupt";
  }
}

/**
 * Calls `onEntry` for every entry that can be read, one at a time, and returns
 * what stood in the way of the others. `maxBytes` is the limit for all entries
 * together, `maxEntries` for their number.
 */
export function readZip(
  bytes: Uint8Array,
  maxBytes: number,
  onEntry: (entry: ZipEntry) => void,
  maxEntries: number = MAX_ZIP_ENTRIES,
): Set<ZipProblem> {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const problems = new Set<ZipProblem>();
  const index = readIndex(buf, maxEntries);
  if (typeof index === "string") return problems.add(index);
  if (index.cut) problems.add("more entries than the limit");

  let left = maxBytes;
  let covered = 0;
  const unlisted = (from: number, to: number) => {
    // a cut index says nothing about what is unlisted
    if (!index.cut && to > from && buf.subarray(from, to).includes(LOCAL_BYTES)) problems.add("data its index does not list");
  };
  // In file order each byte is read once, so overlapping entries cannot multiply the work.
  for (const entry of index.listed.sort((a, b) => a.offset - b.offset)) {
    if (entry.packed === 0xffffffff || entry.offset === 0xffffffff) {
      problems.add("ZIP64");
      continue;
    }
    if (entry.offset + LOCAL_SIZE > index.start || buf.readUInt32LE(entry.offset) !== LOCAL) {
      problems.add("corrupt");
      continue;
    }
    if (entry.offset < covered) {
      problems.add("overlapping entries");
      continue;
    }
    const from = entry.offset + LOCAL_SIZE + buf.readUInt16LE(entry.offset + 26) + buf.readUInt16LE(entry.offset + 28);
    const to = from + entry.packed;
    if (to > index.start) {
      problems.add("corrupt");
      continue;
    }
    unlisted(covered, entry.offset);
    covered = to;
    if (entry.flags & 1 || buf.readUInt16LE(entry.offset + 6) & 1) {
      problems.add("encrypted entries");
      continue;
    }
    if (entry.method !== buf.readUInt16LE(entry.offset + 8)) {
      problems.add("corrupt");
      continue;
    }
    if (entry.packed === 0) continue; // a folder or an empty file
    const packed = buf.subarray(from, to);
    let data: Uint8Array | ZipProblem;
    if (entry.method === 0) data = packed.length > left ? "larger than the size limit once unpacked" : packed;
    else if (entry.method === 8) data = inflate(packed, left);
    else data = "an unsupported compression method";
    if (typeof data === "string") {
      problems.add(data);
      // the limit is for the whole container: do not go on spending it
      if (data === "larger than the size limit once unpacked") return problems;
      continue;
    }
    left -= data.length;
    onEntry({ name: entry.name, data });
  }
  unlisted(covered, index.start);
  return problems;
}
