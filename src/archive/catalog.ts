import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ConfigError, type ArchiveConfig, type SessionFormat } from "../config.js";
import { createExcludeMatcher, isProtectedPath } from "./exclude.js";
import * as git from "./git.js";
import { generatedMarkdown, markdownLabel, relativeLink, withoutClosingHashes } from "./markdown.js";
import { sessionTitle } from "./claude.js";
import { sessionHeaders, sessionNames } from "./session-page.js";
import { decodeText, maskSecrets, scanFile, type SecretFinding, type SecretRule } from "./secrets.js";
import { walkSource, type SourcePlan } from "./sync.js";

export const INDEX = "INDEX.md";
const HEADER = "<!-- vefkit:archive-index -->\n# Archive\n";
const matcher = createExcludeMatcher([], []);

interface Entry {
  rel: string;
  time: number;
  /** title text; unused when `line` is set */
  title: string;
  /** a line kept from the previous page, already escaped */
  line?: string;
}

interface Kept {
  area: string;
  entry: Entry;
}

const ENTRY_LINE = /^- (\d{4}-\d{2}-\d{2}) \[(.*)\]\(\.\/([^()\s]+)\)$/;

/**
 * Entries from an earlier run that name files still in the repo but outside
 * this machine's folders. Another machine that shares the archive wrote them.
 */
function keptEntries(old: Buffer | undefined, repo: string, owned: (rel: string) => boolean): Kept[] {
  if (!old) return [];
  const kept: Kept[] = [];
  const seen = new Set<string>();
  let area: string | undefined;
  for (const line of old.toString("utf8").split("\n")) {
    if (line.startsWith("## ")) {
      // already rendered on the old page, so it is kept as written
      area = line.slice(3);
      continue;
    }
    const match = ENTRY_LINE.exec(line.replace(/\r$/, ""));
    if (!match || area === undefined) continue;
    let rel: string;
    try {
      rel = decodeURIComponent(match[3]!);
    } catch {
      continue;
    }
    const normal = path.posix.normalize(rel);
    if (normal !== rel || rel.startsWith("../") || rel === INDEX || owned(rel) || seen.has(rel)) continue;
    const file = lstatSync(path.join(repo, rel), { throwIfNoEntry: false });
    if (!file?.isFile()) continue;
    seen.add(rel);
    const time = Date.parse(match[1] + "T00:00:00.000Z");
    kept.push({ area, entry: { rel, time, title: "", line: line.replace(/\r$/, "") } });
  }
  return kept;
}

export interface IndexPage {
  content: Buffer;
  changed: boolean;
  counts: Map<string, number>;
  findings: SecretFinding[];
}

/** Ignore examples in fenced blocks, HTML comments and YAML front matter. */
function heading(text: string): string | undefined {
  let fence = "";
  let previous = "";
  const lines = text.split(/\r\n?|\n/);
  const frontMatterEnd = lines[0] === "---"
    ? lines.findIndex((line, i) => i > 0 && /^(?:---|\.\.\.)\s*$/.test(line))
    : -1;
  for (let i = frontMatterEnd + 1; i < lines.length; i++) {
    const line = lines[i]!;
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker || fence) {
      if (!fence) fence = marker!;
      else if (marker?.startsWith(fence) && line.trim() === marker) fence = "";
      previous = "";
      continue;
    }
    const comment = /^ {0,3}<!--/.exec(line);
    if (comment) {
      // the rest of the line with the end of the comment belongs to it
      if (!line.includes("-->", comment[0].length - 2)) {
        const end = lines.findIndex((next, k) => k > i && next.includes("-->"));
        if (end < 0) return undefined;
        i = end;
      }
      previous = "";
      continue;
    }
    const atx = /^ {0,3}#{1,6}[ \t]+([^]+)$/.exec(line);
    if (atx) {
      const title = withoutClosingHashes(atx[1]!.trim());
      if (title) return title;
    }
    if (previous && /^ {0,3}(?:=+|-+)[ \t]*$/.test(line)) return previous;
    previous = /^(?: {4}|\t)/.test(line) ? "" : line.trim();
  }
  return undefined;
}

function title(rel: string, bytes: Buffer, rules?: readonly SecretRule[], decodeDepth?: number): string {
  const { base, name } = path.posix.parse(rel);
  if (/\.jsonl(?:\.|$)/i.test(base)) return base;
  const text = decodeText(bytes);
  if (text === null) return base;
  return shorten(visible(generatedTitle(rel, text, rules, decodeDepth) ?? heading(text) ?? "")) || name;
}

const GENERATED = (Object.keys(sessionNames) as SessionFormat[]).map((format) => ({ ...sessionHeaders(format), name: sessionNames[format] }));

/**
 * All session pages have the same first heading, and so have the indexes of all
 * projects. A page whose transcript is gone can hold a value that its source masks
 * today, so its title is masked before it is shortened.
 */
function generatedTitle(rel: string, text: string, rules?: readonly SecretRule[], decodeDepth?: number): string | undefined {
  if (!text.startsWith("<!-- vefkit:")) return undefined;
  const lf = text.replaceAll("\r\n", "\n");
  for (const { page, index, name } of GENERATED) {
    if (lf.startsWith(page)) return maskSecrets(sessionTitle(lf), rules, decodeDepth).text;
    if (lf.startsWith(index)) return `${name} sessions: ${path.posix.basename(path.posix.dirname(rel))}`;
  }
  return undefined;
}

/** Characters one title may have on the page. */
const MAX_TITLE = 160;

/** Cut between two words: half a key would pass the scan of the page. */
function shorten(title: string): string {
  if (title.length <= MAX_TITLE) return title;
  const end = title.lastIndexOf(" ", MAX_TITLE);
  return end > 0 ? title.slice(0, end) + "…" : "";
}

/** Without the characters that break a line or turn the text around them. */
function visible(text: string): string {
  return text.replace(/[\u0085\u2028\u2029]/g, " ").replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "").trim();
}

function oneLine(text: string): string {
  return text.replace(/[\x00-\x1f\x7f]/g, " ");
}

function previousIndex(file: string): Buffer | undefined {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return undefined;
  if (stat.isFile() && stat.nlink === 1) {
    const previous = generatedMarkdown(readFileSync(file), HEADER);
    if (previous) return previous;
  }
  throw new ConfigError("Refusing to overwrite " + file + ". Move it before generating the archive index.");
}

/**
 * Standalone indexing only walks archive targets. In archive mode the first
 * pass overlays planned titles and removals for the pre-copy scan and dry run.
 * After copying we read the targets again, reusing the same Git history.
 */
export class ArchiveIndex {
  readonly commitTime?: number;
  private readonly dates: Map<string, number>;
  private readonly pending = new Map<string, string | null>();
  private readonly active = new Set<string>();

  constructor(
    private readonly config: ArchiveConfig,
    plans?: readonly SourcePlan[],
    private readonly rules?: readonly SecretRule[],
  ) {
    for (const to of [...config.sources.map((s) => s.to), ...config.index.extraFolders]) {
      if (/^index\.md(?:\/|$)/i.test(to) || isProtectedPath(to)) {
        throw new ConfigError("Cannot index archive target " + to);
      }
    }
    if (plans) {
      this.commitTime = git.authorTime(config.repo);
      for (const p of plans) {
        if (!p.missing) this.active.add(p.source.to);
        for (const rel of p.remove) this.pending.set(rel, null);
      }
    }
    this.dates = git.firstAdded(config.repo, [...config.sources.map((s) => s.to), ...config.index.extraFolders]);
  }

  capture = (rel: string, bytes: Buffer): void => {
    this.pending.set(rel, title(rel, bytes, this.rules, this.config.decodeDepth));
  };

  render(preview = false): IndexPage {
    const { repo, sources, maxFileSize } = this.config;
    const indexFolders = this.config.index.extraFolders;
    const old = previousIndex(path.join(repo, INDEX));
    const owned = (rel: string) =>
      [...sources.map((s) => s.to), ...indexFolders].some((to) => rel === to || rel.startsWith(to + "/"));
    const groups = new Map<string, Entry[]>();
    const folders = [
      ...sources.map(({ to, area }) => ({ to, area })),
      ...indexFolders.map((to) => ({ to, area: to })),
    ];
    for (const { to, area } of folders) {
      const key = markdownLabel(oneLine(area));
      const entries = groups.get(key) ?? [];
      groups.set(key, entries);
      const add = (rel: string, title: string, mtime: number) => {
        const added = this.dates.get(rel) ?? (this.active.has(to) ? this.commitTime : undefined) ?? mtime;
        entries.push({ rel, title, time: added });
      };
      let root = repo;
      for (const segment of to.split("/")) {
        root = path.join(root, segment);
        const stat = lstatSync(root, { throwIfNoEntry: false });
        if (stat && !stat.isDirectory()) throw new ConfigError("Expected an archive directory at " + root);
      }
      if (lstatSync(root, { throwIfNoEntry: false })) {
        walkSource(root, matcher, Infinity, (file, abs, size, mtime) => {
          const rel = to + "/" + file;
          if (preview && this.pending.has(rel)) return;
          const byName = size > maxFileSize || /\.jsonl(?:\.|$)/i.test(file);
          add(rel, byName ? path.posix.basename(file) : title(rel, readFileSync(abs), this.rules, this.config.decodeDepth), mtime);
        }, []);
      }
      if (preview) {
        for (const [rel, name] of this.pending) {
          if (name !== null && rel.startsWith(to + "/")) add(rel, name, this.commitTime!);
        }
      }
    }

    // Keep another machine's entries under the heading they had before.
    for (const { area, entry } of keptEntries(old, repo, owned)) {
      const heading = area;
      const entries = groups.get(heading) ?? [];
      groups.set(heading, entries);
      entries.push(entry);
    }

    // Sections follow the heading text, not the order of folders on this machine,
    // so every machine that shares the archive writes the same page.
    const lines = [HEADER];
    const counts = new Map<string, number>();
    for (const heading of [...groups.keys()].sort()) {
      const entries = groups.get(heading)!;
      counts.set(heading, entries.length);
      lines.push("## " + heading, "");
      // the page shows days only, so sort by day: kept entries carry no time of day
      const day = (time: number) => Math.floor(time / 86_400_000);
      entries.sort((a, b) => day(b.time) - day(a.time) || (a.rel < b.rel ? -1 : a.rel === b.rel ? 0 : 1));
      for (const { rel, title, time, line } of entries) {
        if (line !== undefined) {
          lines.push(line);
          continue;
        }
        const date = new Date(time).toISOString().slice(0, 10);
        lines.push(`- ${date} [${markdownLabel(oneLine(title))}](${relativeLink(rel)})`);
      }
      lines.push("");
    }
    const content = Buffer.from(lines.join("\n"));
    if (content.length > maxFileSize) throw new ConfigError(INDEX + " exceeds maxFileSize");
    const findings = scanFile(content, maxFileSize, true, this.rules, this.config.decodeDepth).findings;
    return { content, changed: !old?.equals(content), counts, findings };
  }

  write(page: IndexPage): void {
    if (page.findings.length) throw new Error("Secret scan blocked " + INDEX);
    if (!page.changed) return;
    const file = path.join(this.config.repo, INDEX);
    const old = previousIndex(file);
    writeFileSync(file, page.content, { flag: old ? "w" : "wx", mode: 0o600 });
  }
}

export function reportIndex(page: IndexPage, log: (line: string) => void): void {
  log(INDEX + (page.changed ? " (changed)" : " (unchanged)"));
  for (const [area, count] of page.counts) log(`    ${oneLine(area)}: ${count} ${count === 1 ? "entry" : "entries"}`);
}
