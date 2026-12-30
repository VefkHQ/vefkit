/**
 * The text of an Office document as its reader sees it. Word, PowerPoint and
 * Excel store a paragraph (or a cell) as text runs, and start a new run where
 * the formatting changes or a word was edited later. A token cut in two that
 * way is whole only after the runs are put together again.
 *
 * This is not an XML parser. It reads tags from left to right, once, and takes
 * what it understands; broken XML gives less text, never an error.
 */

/** Entries of a .docx, .pptx or .xlsx that hold text. */
export function isOfficeText(name: string): boolean {
  return /^(?:word|ppt|xl)\/.+\.xml$/i.test(name);
}

export interface OfficeText {
  /** paragraphs, one per line, with an empty line after each so that two of them are never read as one */
  lines: string[];
  /** for each of `lines`, the 1-based line of the XML where its paragraph starts */
  at: number[];
}

// The prefix (w:, a:) is only a convention, so elements are told apart by their local name.
const TAG = /^\/?(?:[\w.-]+:)?([\w.-]+)/;
/** what holds the runs that belong together: a paragraph, or a shared string or inline string in Excel */
const BLOCKS = new Set(["p", "si", "is"]);
const BETWEEN: Record<string, string> = { tab: "\t", br: "\n", cr: "\n", noBreakHyphen: "-" };
const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decodeEntities(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(amp|lt|gt|quot|apos));/gi, (whole, dec?: string, hex?: string, name?: string) => {
    if (name) return NAMED[name] ?? whole;
    const code = dec ? Number(dec) : parseInt(hex!, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

export function officeText(xml: string): OfficeText {
  const out: OfficeText = { lines: [], at: [] };
  // a text box sits inside a run of another paragraph, so blocks can be nested
  const open: { parts: string[]; line: number }[] = [];
  let line = 1;
  // the next line break is looked up once: most of these files are a single line
  let newline = xml.indexOf("\n");
  const lineAt = (offset: number) => {
    for (; newline >= 0 && newline < offset; newline = xml.indexOf("\n", newline + 1)) line++;
    return line;
  };
  const close = () => {
    const block = open.pop();
    const text = block?.parts.join("");
    if (!block || !text) return;
    for (const part of [...text.split(/\r\n|\r|\n/), ""]) {
      out.lines.push(part);
      out.at.push(block.line);
    }
  };

  for (let lt = xml.indexOf("<"); lt >= 0; ) {
    if (xml.startsWith("<!--", lt)) {
      const end = xml.indexOf("-->", lt + 4);
      if (end < 0) break;
      lt = xml.indexOf("<", end + 3);
      continue;
    }
    const gt = xml.indexOf(">", lt + 1);
    if (gt < 0) break;
    const next = xml.indexOf("<", gt + 1);
    const name = TAG.exec(xml.slice(lt + 1, Math.min(gt, lt + 80)))?.[1];
    const closing = xml[lt + 1] === "/";
    const empty = xml[gt - 1] === "/";
    if (name === undefined) {
      // a declaration, or not XML at all
    } else if (BLOCKS.has(name)) {
      if (closing) close();
      else if (!empty) open.push({ parts: [], line: lineAt(lt) });
    } else if (name === "t" && !closing && !empty) {
      open.at(-1)?.parts.push(decodeEntities(xml.slice(gt + 1, next < 0 ? xml.length : next)));
    } else if (!closing && Object.hasOwn(BETWEEN, name)) {
      open.at(-1)?.parts.push(BETWEEN[name]!);
    }
    lt = next;
  }
  while (open.length) close();
  return out;
}
