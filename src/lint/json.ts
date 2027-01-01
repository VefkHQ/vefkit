/**
 * A JSON reader that keeps positions. `JSON.parse` says what a file holds but
 * not where, and a finding needs a line and a column, so rules for JSON files
 * work on this tree. It accepts exactly JSON: no comments, no trailing commas.
 */

export type JsonNode =
  | { type: "object"; start: number; end: number; members: JsonMember[] }
  | { type: "array"; start: number; end: number; items: JsonNode[] }
  | { type: "string"; start: number; end: number; value: string }
  | { type: "number"; start: number; end: number; value: number }
  | { type: "boolean"; start: number; end: number; value: boolean }
  | { type: "null"; start: number; end: number; value: null };

export interface JsonMember {
  key: string;
  /** offset of the opening quote of the key */
  start: number;
  /** offset after the value */
  end: number;
  value: JsonNode;
}

export class JsonSyntaxError extends Error {
  constructor(
    message: string,
    public offset: number,
  ) {
    super(message);
  }
}

const MAX_DEPTH = 200;

export function parseJsonTree(source: string): JsonNode {
  // a UTF-8 BOM is not JSON, but editors on Windows write one
  let i = source.charCodeAt(0) === 0xfeff ? 1 : 0;
  const fail = (message: string, at = i): never => {
    throw new JsonSyntaxError(message, at);
  };
  const space = () => {
    while (i < source.length && " \t\n\r".includes(source[i]!)) i++;
  };
  const string = (): { value: string; start: number; end: number } => {
    const start = i++;
    let value = "";
    for (;;) {
      if (i >= source.length) fail("string is not closed", start);
      const c = source[i]!;
      if (c === '"') break;
      if (c === "\n" || c === "\r") fail("string is not closed before the end of the line", start);
      if (c < " ") fail("control character in a string; write it as an escape such as \\t");
      if (c === "\\") {
        const e = source[i + 1];
        if (e === "u") {
          const hex = source.slice(i + 2, i + 6);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail("\\u needs four hex digits");
          value += String.fromCharCode(parseInt(hex, 16));
          i += 6;
        } else {
          const map: Record<string, string> = { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };
          if (e === undefined || !(e in map)) fail(`unknown escape \\${e ?? ""}`);
          value += map[e!];
          i += 2;
        }
      } else {
        value += c;
        i++;
      }
    }
    i++;
    return { value, start, end: i };
  };
  const node = (depth: number): JsonNode => {
    if (depth > MAX_DEPTH) fail("nested too deep");
    space();
    const start = i;
    const c = source[i];
    if (c === undefined) fail("unexpected end of file");
    if (c === "{") {
      i++;
      const members: JsonMember[] = [];
      space();
      if (source[i] === "}") return { type: "object", start, end: ++i, members };
      for (;;) {
        space();
        if (source[i] !== '"') fail(source[i] === "}" ? "trailing comma before }" : 'expected a "key"');
        const key = string();
        space();
        if (source[i] !== ":") fail("expected : after the key");
        i++;
        const value = node(depth + 1);
        members.push({ key: key.value, start: key.start, end: value.end, value });
        space();
        if (source[i] === ",") {
          i++;
          continue;
        }
        if (source[i] === "}") return { type: "object", start, end: ++i, members };
        fail(i >= source.length ? "object is not closed: missing }" : "expected , or }");
      }
    }
    if (c === "[") {
      i++;
      const items: JsonNode[] = [];
      space();
      if (source[i] === "]") return { type: "array", start, end: ++i, items };
      for (;;) {
        space();
        if (source[i] === "]") fail("trailing comma before ]");
        items.push(node(depth + 1));
        space();
        if (source[i] === ",") {
          i++;
          continue;
        }
        if (source[i] === "]") return { type: "array", start, end: ++i, items };
        fail(i >= source.length ? "array is not closed: missing ]" : "expected , or ]");
      }
    }
    if (c === '"') {
      const s = string();
      return { type: "string", ...s };
    }
    const literal = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)(?![A-Za-z0-9_.])/.exec(source.slice(i, i + 64));
    if (!literal) {
      if (c === "/" || c === "#") fail("comments are not allowed in JSON");
      if (c === "'") fail("strings need double quotes");
      fail("unexpected character");
    }
    const text = literal![0];
    i += text.length;
    if (text === "true" || text === "false") return { type: "boolean", start, end: i, value: text === "true" };
    if (text === "null") return { type: "null", start, end: i, value: null };
    return { type: "number", start, end: i, value: Number(text) };
  };
  const root = node(0);
  space();
  if (i < source.length) fail("unexpected text after the JSON value");
  return root;
}

/** The member of an object node with this key (the last one, as JSON.parse would keep), if any. */
export function member(node: JsonNode | undefined, key: string): JsonMember | undefined {
  if (node?.type !== "object") return undefined;
  for (let i = node.members.length - 1; i >= 0; i--) if (node.members[i]!.key === key) return node.members[i];
  return undefined;
}

/** "a string", "an object" … for messages. */
export function describe(node: JsonNode): string {
  return node.type === "object" || node.type === "array" ? `an ${node.type}` : node.type === "null" ? "null" : `a ${node.type}`;
}

/**
 * The text with its comments and trailing commas turned into spaces, so every
 * offset stays what it was. For files whose own documentation writes them that way.
 */
export function withoutComments(source: string): string {
  const blank = (text: string) => text.replace(/[^\r\n]/g, " ");
  const noComments = source.replace(/"(?:[^"\\\r\n]|\\.)*"?|\/\/[^\r\n]*|\/\*[^]*?(?:\*\/|$)/g, (m) => (m.startsWith("/") ? blank(m) : m));
  return noComments.replace(/"(?:[^"\\\r\n]|\\.)*"?|,(?=\s{0,2000}[}\]])/g, (m) => (m === "," ? " " : m));
}
