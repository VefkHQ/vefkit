import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import type { ArchiveConfig } from "../config.js";
import { generatedMarkdown } from "./markdown.js";
import {
  MAX_SESSION_BYTES, renderIndex, renderSession, sessionEntry, sessionLines, typedInClaude, type SessionEntry,
} from "./claude.js";
import { renderGemini } from "./gemini.js";
import { recordSession, sessionCoverage } from "./session-coverage.js";
import { sessionHeaders, sessionRecords, SessionSkip } from "./session-page.js";
import { readExport, renderAntigravity, renderCodex, renderMuse, renderOpenCode, typedInCodex } from "./transcripts.js";
import { maskSecrets, type SecretRule } from "./secrets.js";
import type { SourcePlan } from "./sync.js";

export interface SessionInput {
  rel: string;
  abs: string;
  size: number;
}

/** Plan only generated pages and indexes. Never mirror-delete unrelated files. */
export function planSessions(
  config: ArchiveConfig,
  plan: SourcePlan,
  root: string,
  inputs: SessionInput[],
  existing: string[],
  rules?: readonly SecretRule[],
): void {
  const { source } = plan;
  const headers = sessionHeaders(source.sessionFormat);
  const coverage = sessionCoverage(inputs.length);
  plan.coverage = coverage;
  const render = ({ abs, size }: SessionInput) => {
    const max = config.maxFileSize;
    switch (source.sessionFormat) {
      case "opencode": return renderOpenCode(readExport(abs, size), max);
      case "muse": return renderMuse(readExport(abs, size), max);
      case "antigravity": return renderAntigravity(sessionLines(abs), max);
      case "codex": return renderCodex(sessionLines(abs), max);
      case "gemini":
        return renderGemini(abs.endsWith(".json") ? [readExport(abs, size)] : sessionRecords(sessionLines(abs)), max);
      default: return renderSession(sessionLines(abs), max, source.toolResultLines);
    }
  };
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
  const hide = (content: Buffer) => maskSecrets(content.toString("utf8"), rules, config.decodeDepth);
  const mask = (rel: string, content: Buffer): Buffer => {
    if (source.onSecret !== "redact") return content;
    const { text, masked } = hide(content);
    if (!Object.keys(masked).length) return content;
    maskedPages.set(source.to + "/" + rel, masked);
    return Buffer.from(text);
  };
  const maskedPages = new Map<string, Record<string, number>>();
  const exposed = new Set<string>();

  for (const input of inputs) {
    const { rel, size } = input;
    const output = source.sessionFormat === "antigravity"
      ? rel.split("/")[0] + ".session.md"
      : rel.replace(/\.jsonl?$/, ".session.md");
    try {
      if (size > MAX_SESSION_BYTES) throw new SessionSkip("session exceeds 1 GiB");
      const content = mask(output, render(input));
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
    if (!config.mirror || retain.has(rel)) addEntry(rel, source.onSecret === "redact" ? Buffer.from(hide(old).text) : old);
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
