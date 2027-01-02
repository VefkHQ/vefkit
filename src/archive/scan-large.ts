import { closeSync, openSync, readSync } from "node:fs";
import { scanPiece, type FileScan, type SecretFinding, type SecretRule } from "./secrets.js";

const MB = 1024 * 1024;
/** How much of a large file is in memory at a time, unless one line is longer. */
export const PIECE_BYTES = 8 * MB;
/** A line over this is cut, and the file is then listed as not fully checked. */
const MAX_LINE_BYTES = 64 * MB;
/** Each piece starts with the end of the one before, for a value that is spread over lines. */
const OVERLAP_BYTES = 16 * 1024;

/** Gzip, zstd, ZIP, tar and text in UTF-16 cannot be read a piece at a time. */
function isWhole(start: Uint8Array): boolean {
  const magic = (at: number, ...bytes: number[]) => bytes.every((byte, i) => start[at + i] === byte);
  return magic(0, 0x1f, 0x8b) || magic(0, 0x28, 0xb5, 0x2f, 0xfd) || magic(0, 0x50, 0x4b, 3, 4) || magic(0, 0xff, 0xfe) || magic(0, 0xfe, 0xff) || magic(257, 0x75, 0x73, 0x74, 0x61, 0x72);
}

/** Line breaks as the scanner counts them: \r\n, \r and \n. */
function countBreaks(bytes: Uint8Array): number {
  let count = 0;
  for (let i = 0; i < bytes.length; i++) if (bytes[i] === 10 || (bytes[i] === 13 && bytes[i + 1] !== 10)) count++;
  return count;
}

/**
 * Scans a text file of any size, a piece of whole lines at a time. Gives null
 * for a file that is not text, which would have to be in memory as a whole.
 */
export function scanLargeText(
  file: string,
  rules: readonly SecretRule[],
  decodeDepth?: number,
  pieceBytes: number = PIECE_BYTES,
  maxLineBytes: number = MAX_LINE_BYTES,
): FileScan | null {
  const fd = openSync(file, "r");
  try {
    let buffer = Buffer.allocUnsafe(pieceBytes + OVERLAP_BYTES);
    let filled = 0;
    /** lines before the first byte of the buffer */
    let before = 0;
    let first = true;
    const result: FileScan = { findings: [], suppressed: 0, unscanned: null };
    // findings in the overlap are seen twice
    let recent = new Set<string>();
    for (;;) {
      let ended = false;
      while (filled < buffer.length) {
        const n = readSync(fd, buffer, filled, buffer.length - filled, null);
        if (!n) {
          ended = true;
          break;
        }
        filled += n;
      }
      if (first && isWhole(buffer.subarray(0, filled))) return null;
      let end = ended ? filled : buffer.lastIndexOf(10, filled - 1) + 1;
      if (!ended && end <= OVERLAP_BYTES) {
        if (buffer.length < maxLineBytes) {
          // one line fills the buffer: read more of it
          buffer = Buffer.concat([buffer], Math.min(buffer.length * 2, maxLineBytes));
          continue;
        }
        end = filled;
        result.unscanned = `a line over ${maxLineBytes / MB} MB was checked in parts`;
      }
      const piece = buffer.subarray(0, end);
      const scan = scanPiece(piece, rules, decodeDepth);
      // one that starts in the middle can look binary further on; the first piece decides what the file is
      if (first && scan.unscanned === "binary") return null;
      first = false;
      const seen = new Set<string>();
      for (const found of scan.findings) {
        const finding: SecretFinding = { ...found, line: found.line + before };
        const key = `${finding.rule}\0${finding.line}\0${finding.digest}`;
        seen.add(key);
        if (!recent.has(key)) result.findings.push(finding);
      }
      recent = seen;
      result.suppressed += scan.suppressed;
      result.unscanned ??= scan.unscanned;
      if (ended) return result;
      // whole lines, as many as fit
      const from = end - OVERLAP_BYTES;
      const cut = from > 0 ? piece.indexOf(10, from) + 1 : 0;
      const keep = cut > 0 ? cut : end;
      before += countBreaks(piece.subarray(0, keep));
      buffer.copyWithin(0, keep, filled);
      filled -= keep;
    }
  } finally {
    closeSync(fd);
  }
}
