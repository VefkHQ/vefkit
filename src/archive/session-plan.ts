import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import type { ArchiveConfig, ArchiveSource, SessionFormat } from "../config.js";
import { generatedMarkdown } from "./markdown.js";
import { MAX_SESSION_BYTES, renderIndex, sessionEntry, typedInClaude, type SessionEntry } from "./claude.js";
import { recordSession, sessionCoverage } from "./session-coverage.js";
import { sessionHeaders, SessionSkip } from "./session-page.js";
import { renderPage, type PageResult } from "./session-render.js";
import { typedInCodex } from "./transcripts.js";
import { maskSecrets, type SecretRule } from "./secrets.js";
import type { SourcePlan } from "./sync.js";
import type { PageJob } from "../scan-pool.js";
import type { SessionCache } from "./session-cache.js";

export interface SessionInput {
  rel: string;
  abs: string;
  size: number;
}

/** The pages to make for a source, for the caller to spread over threads. */
export function pageJobs(config: ArchiveConfig, source: ArchiveSource, inputs: readonly SessionInput[]): PageJob<SessionInput>[] {
  return inputs.filter(({ size }) => size <= MAX_SESSION_BYTES).map((input) => ({
    key: input,
    // what it costs to read: a compressed session is about ten times as long
    size: input.rel.endsWith(".zst") ? input.size * 10 : input.size,
    task: {
      file: input.abs, size: input.size, format: source.sessionFormat ?? "claude-code", maxBytes: config.maxFileSize,
      toolResultLines: source.toolResultLines, redact: source.onSecret === "redact", decodeDepth: config.decodeDepth,
    },
  }));
}

/** Where the page of a session goes, relative to the folder of its source. */
export function pagePath(format: SessionFormat | undefined, rel: string): string {
  return format === "antigravity"
    ? rel.split("/")[0] + ".session.md"
    : rel.replace(/\.jsonl?(?:\.zst)?$/, ".session.md");
}

/** Plan only generated pages and indexes. Never mirror-delete unrelated files. */
export function planSessions(
  config: ArchiveConfig,
  plan: SourcePlan,
  root: string,
  inputs: SessionInput[],
  existing: string[],
  rules?: readonly SecretRule[],
  /** pages that are already made; one that is missing is made here */
  pages?: Map<SessionInput, PageResult>,
  cache?: SessionCache,
): void {
  const { source } = plan;
  const headers = sessionHeaders(source.sessionFormat);
  const coverage = sessionCoverage(inputs.length);
  plan.coverage = coverage;
  const typed = { "claude-code": typedInClaude, codex: typedInCodex }[source.sessionFormat as string];
  const projects = new Map<string, SessionEntry[]>();
  const pending = new Set(existing);
  const retain = new Set<string>();
  const addEntry = (rel: string, content: Buffer) => {
    const dir = path.posix.dirname(rel);
    const entries = projects.get(dir) ?? [];
    entries.push(sessionEntry(path.posix.basename(rel), content, headers.page));
    projects.set(dir, entries);
  };

  const schedule = (rel: string, content: Buffer, header: string) => {
    const dest = path.join(root, rel);
    const parent = lstatSync(path.dirname(dest), { throwIfNoEntry: false });
    if (parent && !parent.isDirectory()) throw new Error("Expected a session directory at " + path.dirname(dest));
    const stat = lstatSync(dest, { throwIfNoEntry: false });
    let previous: Buffer | undefined;
    if (stat) {
      if (!stat.isFile() || !pending.delete(rel)) throw new Error("Session output conflict at " + dest);
      const old = generatedMarkdown(readFileSync(dest), header);
      if (!old) {
        throw new Error("Refusing to overwrite an existing file at " + dest);
      }
      if (content.equals(old)) {
        plan.unchanged++;
        return;
      }
      previous = old;
    }
    const changes = stat ? plan.modify : plan.add;
    changes.push({ rel: source.to + "/" + rel, dest, size: content.length, content });
    return previous;
  };

  // Every page is masked on every run, so that one archived before the setting, or
  // before a newer rule, is cleaned too. A page already masked comes out the same.
  const redact = source.onSecret === "redact";
  const hide = (content: Buffer) => maskSecrets(content.toString("utf8"), rules, config.decodeDepth);
  const maskedPages = new Map<string, Record<string, number>>();
  const exposed = new Set<string>();

  const jobs = new Map(pageJobs(config, source, inputs).map(({ key, task }) => [key, task]));
  for (const input of inputs) {
    const { rel } = input;
    const output = pagePath(source.sessionFormat, rel);
    try {
      const task = jobs.get(input);
      if (!task) throw new SessionSkip("session exceeds 1 GiB");
      const page = pages?.get(input) ?? renderPage(task, rules);
      pages?.delete(input); // an unchanged page is not kept in memory
      cache?.keep(source.to, task, page);
      if ("skip" in page) throw new SessionSkip(page.skip, page.line);
      // a page from a thread arrives as a plain Uint8Array
      const content = Buffer.from(page.content.buffer, page.content.byteOffset, page.content.byteLength);
      if (Object.keys(page.masked).length) maskedPages.set(source.to + "/" + output, page.masked);
      const previous = schedule(output, content, headers.page);
      let earlier = previous;
      if (previous && maskedPages.has(source.to + "/" + output)) {
        // a value that is masked only now is not a lost message
        const { text, masked } = hide(previous);
        earlier = Buffer.from(text);
        if (Object.keys(masked).length) exposed.add(source.to + "/" + output);
      }
      recordSession(coverage, source.to + "/" + output, content, earlier, typed);
      addEntry(output, content);
    } catch (err) {
      if (!(err instanceof SessionSkip)) throw err;
      const reason = err.line === undefined ? err.message : `${err.message}, line ${err.line}`;
      plan.skipped.push({ rel, reason, conversion: true });
      coverage.skipped++;
      coverage.skipReasons[err.message] = (coverage.skipReasons[err.message] ?? 0) + 1;
      // A failed conversion is not a source deletion, even with mirror on.
      retain.add(output);
    }
  }

  const changed = [...plan.add, ...plan.modify].filter((file) => maskedPages.has(file.rel));
  if (changed.length) plan.redacted = changed.map(({ rel }) => ({
    rel, rules: maskedPages.get(rel)!, ...(exposed.has(rel) && { wasArchived: true as const }),
  }));

  // Rebuild indexes from the resulting tree. A retained page must remain discoverable.
  for (const rel of pending) {
    if (!rel.endsWith(".session.md")) continue;
    const file = path.join(root, rel);
    if (!lstatSync(file).isFile()) continue;
    const old = generatedMarkdown(readFileSync(file), headers.page);
    if (!old) continue;
    // The page stays as it is, but its title must not bring a value into the index.
    if (!config.mirror || retain.has(rel)) addEntry(rel, redact ? Buffer.from(hide(old).text) : old);
    else plan.remove.push(source.to + "/" + rel);
    if (retain.has(rel)) coverage.retained++;
  }
  for (const [dir, entries] of projects) {
    const rel = path.posix.join(dir, "INDEX.md");
    const content = renderIndex(entries, headers.index);
    if (content.length > config.maxFileSize) throw new Error(rel + " exceeds maxFileSize");
    schedule(rel, content, headers.index);
  }
  if (config.mirror) {
    for (const rel of pending) {
      if (path.posix.basename(rel) !== "INDEX.md") continue;
      const file = path.join(root, rel);
      if (lstatSync(file).isFile() && generatedMarkdown(readFileSync(file), headers.index)) {
        plan.remove.push(source.to + "/" + rel);
      }
    }
    plan.remove.sort();
  }
}
