import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import type { ArchiveConfig } from "../config.js";
import {
  INDEX_HEADER, MAX_SESSION_BYTES, PAGE_HEADER, renderIndex, renderSession,
  sessionEntry, sessionLines, SessionSkip, type SessionEntry,
} from "./claude.js";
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
): void {
  const { source } = plan;
  const projects = new Map<string, SessionEntry[]>();
  const pending = new Set(existing);
  const retain = new Set<string>();
  const addEntry = (rel: string, content: Buffer) => {
    const dir = path.posix.dirname(rel);
    const entries = projects.get(dir) ?? [];
    entries.push(sessionEntry(path.posix.basename(rel), content));
    projects.set(dir, entries);
  };

  const schedule = (rel: string, content: Buffer, header: string) => {
    const dest = path.join(root, rel);
    const parent = lstatSync(path.dirname(dest), { throwIfNoEntry: false });
    if (parent && !parent.isDirectory()) throw new Error("Expected a session directory at " + path.dirname(dest));
    const stat = lstatSync(dest, { throwIfNoEntry: false });
    if (stat) {
      if (!stat.isFile() || !pending.delete(rel)) throw new Error("Session output conflict at " + dest);
      const old = readFileSync(dest);
      if (!old.subarray(0, header.length).equals(Buffer.from(header))) {
        throw new Error("Refusing to overwrite an existing file at " + dest);
      }
      if (content.equals(old)) {
        plan.unchanged++;
        return;
      }
    }
    const changes = stat ? plan.modify : plan.add;
    changes.push({ rel: source.to + "/" + rel, dest, size: content.length, content });
  };

  for (const { rel, abs, size } of inputs) {
    const output = rel.replace(/\.jsonl$/, ".session.md");
    try {
      if (size > MAX_SESSION_BYTES) throw new SessionSkip("session exceeds 1 GiB");
      const content = renderSession(sessionLines(abs), config.maxFileSize, source.toolResultLines);
      schedule(output, content, PAGE_HEADER);
      addEntry(output, content);
    } catch (err) {
      if (!(err instanceof SessionSkip)) throw err;
      plan.skipped.push({ rel, reason: err.message });
      // A failed conversion is not a source deletion, even with mirror on.
      retain.add(output);
    }
  }

  // Rebuild indexes from the resulting tree. A retained page must remain discoverable.
  for (const rel of pending) {
    if (!rel.endsWith(".session.md")) continue;
    const file = path.join(root, rel);
    if (!lstatSync(file).isFile()) continue;
    const old = readFileSync(file);
    if (!old.subarray(0, PAGE_HEADER.length).equals(Buffer.from(PAGE_HEADER))) continue;
    if (!config.mirror || retain.has(rel)) addEntry(rel, old);
    else plan.remove.push(source.to + "/" + rel);
  }
  for (const [dir, entries] of projects) {
    const rel = path.posix.join(dir, "INDEX.md");
    const content = renderIndex(entries);
    if (content.length > config.maxFileSize) throw new Error(rel + " exceeds maxFileSize");
    schedule(rel, content, INDEX_HEADER);
  }
  if (config.mirror) {
    for (const rel of pending) {
      if (path.posix.basename(rel) !== "INDEX.md") continue;
      const file = path.join(root, rel);
      if (lstatSync(file).isFile() && readFileSync(file, "utf8").startsWith(INDEX_HEADER)) {
        plan.remove.push(source.to + "/" + rel);
      }
    }
    plan.remove.sort();
  }
}
