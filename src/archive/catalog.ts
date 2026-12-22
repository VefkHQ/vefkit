import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ConfigError, type ArchiveConfig } from "../config.js";
import { createExcludeMatcher, isProtectedPath } from "./exclude.js";
import * as git from "./git.js";
import { generatedMarkdown, markdownLabel, relativeLink } from "./markdown.js";
import { decodeText, scanFile, type SecretFinding, type SecretRule } from "./secrets.js";
import { walkSource, type SourcePlan } from "./sync.js";

export const INDEX = "INDEX.md";
const HEADER = "<!-- vefkit:archive-index -->\n# Archive\n";
const matcher = createExcludeMatcher([], []);

interface Entry {
  rel: string;
  time: number;
  title: string;
}

export interface IndexPage {
  content: Buffer;
  changed: boolean;
  counts: Map<string, number>;
  findings: SecretFinding[];
}

/** Ignore examples in fenced blocks and YAML front matter. */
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
    const atx = /^ {0,3}#{1,6}[ \t]+(.+)$/.exec(line);
    if (atx) {
      const title = atx[1]!.trim().replace(/[ \t]+#+$/, "");
      if (title) return title;
    }
    if (previous && /^ {0,3}(?:=+|-+)[ \t]*$/.test(line)) return previous;
    previous = /^(?: {4}|\t)/.test(line) ? "" : line.trim();
  }
  return undefined;
}

function title(rel: string, bytes: Buffer): string {
  const { base, name } = path.posix.parse(rel);
  if (/\.jsonl(?:\.|$)/i.test(base)) return base;
  const text = decodeText(bytes);
  if (text === null) return base;
  return heading(text) || name;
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
    for (const { to } of config.sources) {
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
    this.dates = git.firstAdded(config.repo, config.sources.map((s) => s.to));
  }

  capture = (rel: string, bytes: Buffer): void => {
    this.pending.set(rel, title(rel, bytes));
  };

  render(preview = false): IndexPage {
    const { repo, sources, maxFileSize } = this.config;
    const old = previousIndex(path.join(repo, INDEX));
    const groups = new Map<string, Entry[]>();
    for (const { to, area } of sources) {
      const entries = groups.get(area) ?? [];
      groups.set(area, entries);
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
          add(rel, byName ? path.posix.basename(file) : title(rel, readFileSync(abs)), mtime);
        }, []);
      }
      if (preview) {
        for (const [rel, name] of this.pending) {
          if (name !== null && rel.startsWith(to + "/")) add(rel, name, this.commitTime!);
        }
      }
    }

    const lines = [HEADER];
    const counts = new Map<string, number>();
    for (const [area, entries] of groups) {
      counts.set(area, entries.length);
      lines.push("## " + markdownLabel(oneLine(area)), "");
      entries.sort((a, b) => b.time - a.time || (a.rel < b.rel ? -1 : a.rel === b.rel ? 0 : 1));
      for (const { rel, title, time } of entries) {
        const date = new Date(time).toISOString().slice(0, 10);
        lines.push(`- ${date} [${markdownLabel(oneLine(title))}](${relativeLink(rel)})`);
      }
      lines.push("");
    }
    const content = Buffer.from(lines.join("\n"));
    if (content.length > maxFileSize) throw new ConfigError(INDEX + " exceeds maxFileSize");
    const findings = scanFile(content, maxFileSize, true, this.rules).findings;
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
