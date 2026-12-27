import type { LintFile, LintFinding } from "./types.js";

/**
 * `vefkit lint --fix`: applies the repairs that have exactly one correct
 * outcome. Everything that needs judgement (a vague description, a broken
 * reference, a hard-coded secret) is left to the user.
 */

export interface FixedFile {
  file: LintFile;
  before: string;
  after: string;
  /** number of findings repaired in this file */
  fixed: number;
}

/**
 * Applies the fixes of `findings` to the text of their files, in memory.
 * Overlapping fixes are dropped (the first one wins; the next run picks up the
 * rest). A file with a finding that marks it unreadable is not touched at all:
 * an edit computed from a file that did not parse could land anywhere.
 */
export function applyFixes(files: readonly LintFile[], findings: readonly LintFinding[]): FixedFile[] {
  const out: FixedFile[] = [];
  for (const file of files) {
    const own = findings.filter((finding) => finding.file === file.rel);
    if (own.some((finding) => finding.unparseable)) continue;
    const edits = own
      .filter((finding) => finding.fix !== undefined)
      .map((finding) => finding.fix!)
      .filter((edit) => edit.start >= 0 && edit.end >= edit.start && edit.end <= file.text.length)
      .sort((a, b) => a.start - b.start || a.end - b.end);
    const accepted: typeof edits = [];
    let lastEnd = -1;
    for (const edit of edits) {
      // two insertions at one offset, or an edit that begins inside the previous one, overlap
      if (edit.start < lastEnd || (edit.start === lastEnd && accepted.at(-1)?.start === edit.start)) continue;
      accepted.push(edit);
      lastEnd = edit.end;
    }
    if (accepted.length === 0) continue;
    let after = file.text;
    // bottom-up, so earlier offsets stay valid
    for (const edit of accepted.reverse()) after = after.slice(0, edit.start) + edit.text + after.slice(edit.end);
    if (after !== file.text) out.push({ file, before: file.text, after, fixed: accepted.length });
  }
  return out;
}

/** The same file with new text, for the second run of the rules. */
export function withText(file: LintFile, text: string): LintFile {
  return { ...file, text, bytes: Buffer.byteLength(text, "utf8"), lines: text.split(/\r\n|\r|\n/) };
}

const CONTEXT = 3;

function splitKeepingEnds(text: string): string[] {
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  return lines;
}

/** A unified diff of one file, in the format `patch` and `git apply` read. Empty when nothing changed. */
export function unifiedDiff(rel: string, before: string, after: string): string[] {
  if (before === after) return [];
  const a = splitKeepingEnds(before);
  const b = splitKeepingEnds(after);
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < a.length - prefix && suffix < b.length - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++;
  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);

  // longest common subsequence of the changed middle; fixes are small, so this stays tiny
  const rows = midA.length + 1;
  const cols = midB.length + 1;
  const table = new Uint32Array(rows * cols);
  for (let i = midA.length - 1; i >= 0; i--) {
    for (let j = midB.length - 1; j >= 0; j--) {
      table[i * cols + j] = midA[i] === midB[j] ? table[(i + 1) * cols + j + 1]! + 1 : Math.max(table[(i + 1) * cols + j]!, table[i * cols + j + 1]!);
    }
  }
  type Op = { kind: " " | "-" | "+"; text: string };
  const ops: Op[] = a.slice(0, prefix).map((text) => ({ kind: " " as const, text }));
  let i = 0;
  let j = 0;
  while (i < midA.length || j < midB.length) {
    if (i < midA.length && j < midB.length && midA[i] === midB[j]) {
      ops.push({ kind: " ", text: midA[i]! });
      i++;
      j++;
    } else if (i < midA.length && (j >= midB.length || table[(i + 1) * cols + j]! >= table[i * cols + j + 1]!)) {
      ops.push({ kind: "-", text: midA[i++]! });
    } else {
      ops.push({ kind: "+", text: midB[j++]! });
    }
  }
  for (const text of a.slice(a.length - suffix)) ops.push({ kind: " ", text });

  const out = [`--- a/${rel}`, `+++ b/${rel}`];
  let index = 0;
  while (index < ops.length) {
    if (ops[index]!.kind === " ") {
      index++;
      continue;
    }
    // a hunk: the change, its context, and any change close enough to share that context
    const start = Math.max(0, index - CONTEXT);
    let end = index;
    let quiet = 0;
    for (let k = index; k < ops.length; k++) {
      if (ops[k]!.kind === " ") {
        if (++quiet > CONTEXT * 2) break;
      } else {
        quiet = 0;
        end = k;
      }
    }
    end = Math.min(ops.length - 1, end + CONTEXT);
    const hunk = ops.slice(start, end + 1);
    const oldStart = ops.slice(0, start).filter((op) => op.kind !== "+").length + 1;
    const newStart = ops.slice(0, start).filter((op) => op.kind !== "-").length + 1;
    const oldCount = hunk.filter((op) => op.kind !== "+").length;
    const newCount = hunk.filter((op) => op.kind !== "-").length;
    out.push(`@@ -${oldCount ? oldStart : oldStart - 1},${oldCount} +${newCount ? newStart : newStart - 1},${newCount} @@`);
    for (const op of hunk) {
      const ended = op.text.endsWith("\n");
      out.push(op.kind + (ended ? op.text.slice(0, -1) : op.text));
      if (!ended) out.push("\\ No newline at end of file");
    }
    index = end + 1;
  }
  return out;
}
