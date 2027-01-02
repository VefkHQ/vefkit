import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { version } from "../version.js";
import type { SecretsConfig } from "./secrets.js";
import type { PageResult, PageTask } from "./session-render.js";

/** In the git directory of the archive repo, so it is never committed and every clone has its own. */
export const SESSION_CACHE_FILE = "vefkit-sessions.json";
/** A file changed this recently may change again without a new size or time. */
const SETTLED_MS = 2000;

interface CachedPage {
  /** size, times and number of the session file when it was read */
  stamp: string;
  /** SHA-256 of the page that was made from it */
  page: string;
  masked: Record<string, number>;
}

interface CachedSource {
  settings: string;
  pages: Record<string, CachedPage>;
}

/**
 * Which session file each archived page was made from. Agents keep gigabytes of
 * sessions and few of them change between two runs, so a page is made again only
 * when something it depends on is different: the session file, the settings, the
 * secret rules, this version of vefkit or Node, or the page in the archive.
 *
 * It holds no text of a session. Losing the file costs one slow run.
 */
export class SessionCache {
  private readonly file: string;
  private readonly maker: string;
  private readonly sources: Record<string, CachedSource>;
  private readonly stamps = new Map<string, string>();
  private readonly renewed = new Set<string>();

  constructor(gitDir: string, secrets: SecretsConfig | undefined) {
    this.file = path.join(gitDir, SESSION_CACHE_FILE);
    this.maker = sha256(JSON.stringify([ownCode(), version(), process.version, secrets ?? null]));
    this.sources = this.read();
  }

  private read(): Record<string, CachedSource> {
    const sources: Record<string, CachedSource> = Object.create(null);
    try {
      const saved = JSON.parse(readFileSync(this.file, "utf8"));
      if (saved.maker === this.maker) Object.assign(sources, saved.sources);
    } catch {
      // none yet, or not readable: every page is made
    }
    return sources;
  }

  /**
   * The page of this session as it is in the archive, if making it again would give the same.
   * Has to be asked before the session is read: a line added while it is read then counts as a change.
   */
  find(to: string, task: PageTask, archived: string): PageResult | undefined {
    const stamp = stampOf(task.file);
    if (!stamp) return undefined;
    this.stamps.set(task.file, stamp);
    const source = this.sources[to];
    const known = source?.settings === settingsOf(task) ? source.pages?.[task.file] : undefined;
    if (known?.stamp !== stamp || !known.masked) return undefined;
    try {
      if (!lstatSync(archived).isFile()) return undefined;
      const content = readFileSync(archived);
      return sha256(content) === known.page ? { content, masked: known.masked } : undefined;
    } catch {
      return undefined; // not in the archive
    }
  }

  /** Remembers a page of this run. What earlier runs knew about the source is dropped with the first one. */
  keep(to: string, task: PageTask, page: PageResult): void {
    if (!this.renewed.has(to)) {
      this.renewed.add(to);
      this.sources[to] = { settings: settingsOf(task), pages: Object.create(null) };
    }
    const stamp = this.stamps.get(task.file);
    if (!stamp || "skip" in page) return;
    this.sources[to]!.pages[task.file] = { stamp, page: sha256(page.content), masked: page.masked };
  }

  save(): void {
    const temporary = `${this.file}.${process.pid}.tmp`;
    try {
      writeFileSync(temporary, JSON.stringify({ maker: this.maker, sources: this.sources }), { mode: 0o600 });
      renameSync(temporary, this.file);
    } catch {
      rmSync(temporary, { force: true }); // the next run is slow, which is no reason to fail this one
    }
  }
}

const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");

/** Everything in a task except which file it is about. */
const settingsOf = ({ file: _file, size: _size, ...settings }: PageTask) => JSON.stringify(settings);

/** Null for a file that is gone or was changed a moment ago. */
function stampOf(file: string): string | null {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat || stat.mtimeMs > Date.now() - SETTLED_MS) return null;
  return [stat.size, stat.mtimeMs, stat.ctimeMs, stat.ino].join(" ");
}

/** The code that makes and masks pages. The version alone stays the same while vefkit is developed. */
function ownCode(): string {
  const dir = new URL(".", import.meta.url);
  const hash = createHash("sha256");
  for (const name of readdirSync(dir).sort()) {
    if (/\.[jt]s$/.test(name)) hash.update(name).update(readFileSync(new URL(name, dir)));
  }
  return hash.digest("hex");
}
