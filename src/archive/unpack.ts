import * as zlib from "node:zlib";

const { constants, gunzipSync, inflateRawSync } = zlib;
/** Node 22.15 and 23.8 brought it; older versions leave a .zst file closed. */
const zstdDecompressSync = zlib.zstdDecompressSync as typeof zlib.zstdDecompressSync | undefined;
export const canUnpackZstd = zstdDecompressSync !== undefined;

export interface Unpacked {
  /** everything, or the first part of it when `problem` is set */
  data: Uint8Array;
  problem?: "too large" | "corrupt";
}

const FORMATS = {
  gzip: gunzipSync,
  deflate: inflateRawSync,
  zstd: zstdDecompressSync as unknown as typeof gunzipSync,
};
/** More frames than this are not unpacked: each costs time, however small it is. */
const MAX_FRAMES = 100_000;

/** Where the zstd or skippable frame at `start` ends (RFC 8878, section 3.1), or null when there is no whole one. */
function zstdFrameEnd(packed: Uint8Array, view: DataView, start: number): { end: number; skippable: boolean } | null {
  let at = start;
  if (at + 8 > packed.length) return null;
  const magic = view.getUint32(at, true);
  const skippable = magic >>> 4 === 0x184d2a5;
  if (skippable) {
    at += 8 + view.getUint32(at + 4, true);
  } else if (magic === 0xfd2fb528) {
    const flags = packed[at + 4]!;
    const single = (flags >> 5) & 1;
    const sizeBytes = flags >> 6 ? 1 << (flags >> 6) : single;
    at += 5 + (1 - single) + [0, 1, 2, 4][flags & 3]! + sizeBytes;
    for (let last = false; !last; ) {
      if (at + 3 > packed.length) return null;
      const block = packed[at]! | (packed[at + 1]! << 8) | (packed[at + 2]! << 16);
      last = (block & 1) === 1;
      // a run-length block holds one byte, whatever its size says
      at += 3 + (((block >> 1) & 3) === 1 ? 1 : block >> 3);
    }
    if (flags & 4) at += 4; // checksum
  } else {
    return null;
  }
  return at > packed.length ? null : { end: at, skippable };
}

/**
 * Unpacks a zstd file one frame at a time. Node 22 reads only the first frame
 * and says nothing about the rest, Node 24 reads them all.
 */
function unpackZstd(packed: Uint8Array, limit: number): Unpacked {
  const view = new DataView(packed.buffer, packed.byteOffset, packed.byteLength);
  const parts: Uint8Array[] = [];
  let left = limit;
  let problem: Unpacked["problem"];
  for (let at = 0, count = 0; at < packed.length && !problem; count++) {
    if (count === MAX_FRAMES) {
      problem = "too large";
      break;
    }
    const frame = zstdFrameEnd(packed, view, at);
    if (!frame?.skippable) {
      const one = unpackOne("zstd", packed.subarray(at, frame?.end), left);
      parts.push(one.data);
      left -= one.data.length;
      // what does not end as a frame does is cut off or something else
      problem = one.problem ?? (frame ? undefined : "corrupt");
    }
    at = frame?.end ?? packed.length;
  }
  return { data: parts.length === 1 ? parts[0]! : Buffer.concat(parts), ...(problem && { problem }) };
}

/** The end of a part is dropped back to a space or a line break, looked for this far. */
const MAX_TAIL = 4096;

/**
 * A part ends anywhere, also in the middle of a token, and half a token can
 * look like a shorter one. Drops the last, unfinished word.
 */
function wholeWords(data: Uint8Array): Uint8Array {
  const lowest = Math.max(0, data.length - MAX_TAIL);
  for (let end = data.length; end > lowest; end--) if (data[end - 1]! <= 0x20) return data.subarray(0, end);
  return data.subarray(0, lowest);
}

/**
 * Decompresses at most `limit` bytes. zlib gives nothing at all when the output
 * is over the limit or the input is damaged, so in that case the longest start
 * of the input that still works is looked for by halving. No attempt produces
 * more than `limit` bytes, whatever the input would grow to.
 */
export function unpack(format: keyof typeof FORMATS, packed: Uint8Array, limit: number): Unpacked {
  return format === "zstd" ? unpackZstd(packed, limit) : unpackOne(format, packed, limit);
}

function unpackOne(format: keyof typeof FORMATS, packed: Uint8Array, limit: number): Unpacked {
  const maxOutputLength = Math.max(1, limit);
  let problem: Unpacked["problem"];
  try {
    const { buffer, engine } = FORMATS[format](packed, { maxOutputLength, info: true }) as unknown as {
      buffer: Buffer;
      engine: { bytesWritten: number };
    };
    if (buffer.length > limit) problem = "too large";
    // bytes after the end of the compressed stream would go unseen
    else if (format !== "deflate" || engine.bytesWritten === packed.length) return { data: buffer };
    else return { data: buffer, problem: "corrupt" };
  } catch (err) {
    problem = (err as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE" ? "too large" : "corrupt";
  }
  if (limit < 1) return { data: new Uint8Array(), problem };

  /** the output of the first `length` bytes, as if the rest had yet to arrive */
  const start = (length: number): Uint8Array | null => {
    try {
      return FORMATS[format](packed.subarray(0, length), { maxOutputLength, finishFlush: format === "zstd" ? constants.ZSTD_e_flush : constants.Z_SYNC_FLUSH });
    } catch {
      return null;
    }
  };
  // a file that is only cut off works as a whole
  let best = start(packed.length);
  if (!best) {
    best = new Uint8Array();
    let works = 0;
    let fails = packed.length;
    // close enough to the limit is good enough; damage is narrowed down to the byte
    while (fails - works > 1 && best.length < limit * 0.95) {
      const middle = (works + fails) >>> 1;
      const data = start(middle);
      if (data) {
        works = middle;
        best = data;
      } else {
        fails = middle;
      }
    }
  }
  return { data: wholeWords(best), problem };
}
