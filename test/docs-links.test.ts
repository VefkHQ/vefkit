import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

const pages = (dir: string) => readdirSync(dir).filter((name) => name.endsWith(".md")).map((name) => path.posix.join(dir, name));
const FILES = [...pages("."), ...pages("docs"), ...pages("docs/guides")];

/** Text of a Markdown file without its fenced blocks, where "# ..." is a comment and not a heading. */
const prose = (file: string) => readFileSync(file, "utf8").replace(/^```[^]*?^```/gm, "");

/** The heading anchors as GitHub makes them. */
function anchors(file: string): Set<string> {
  const seen = new Map<string, number>();
  return new Set(
    [...prose(file).matchAll(/^#{1,6} (.+)$/gm)].map((m) => {
      const slug = m[1]!.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").trim().replace(/\s/g, "-");
      const n = seen.get(slug) ?? 0;
      seen.set(slug, n + 1);
      return n ? `${slug}-${n}` : slug;
    }),
  );
}

test("every relative link in the README and docs/ points at a file and a heading that exist", () => {
  const broken: string[] = [];
  let links = 0;
  for (const file of FILES) {
    for (const [link, target, anchor] of prose(file).replace(/`[^`\n]*`/g, "").matchAll(/\]\((?!https?:|mailto:)([^)\s#]*)(?:#([^)\s]+))?\)/g)) {
      links++;
      const to = target ? path.posix.join(path.posix.dirname(file), target) : file;
      if (!existsSync(to) || (anchor && to.endsWith(".md") && !anchors(to).has(anchor))) broken.push(`${file}: ${link}`);
    }
  }
  assert.ok(links > 80, `only ${links} links found`);
  assert.deepEqual(broken, []);
});

test("every page in docs/ is linked from the README", () => {
  const readme = readFileSync("README.md", "utf8");
  // for maintainers, linked from CONTRIBUTING
  const internal = ["docs/releasing.md"];
  const missing = [...pages("docs"), ...pages("docs/guides")].filter((page) => !internal.includes(page) && !readme.includes(`](${page}`));
  assert.deepEqual(missing, []);
});
