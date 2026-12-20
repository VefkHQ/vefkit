import { closeSync, openSync, readFileSync, rmSync, statSync, writeSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import * as git from "./git.js";

/** A lock held by another live vefkit archive run in the same repo. Exit code 3. */
export class LockError extends Error {
  override name = "LockError";
}

export const LOCK_FILE = "vefkit.lock";
/** A lock from another host, or one this old, is replaced: its pid cannot be checked. */
export const STALE_AFTER_MS = 24 * 60 * 60 * 1000;
/** A lock still being written (created, JSON not yet in it) is not stale yet. */
const WRITING_GRACE_MS = 10 * 1000;

interface LockInfo {
  pid: number;
  host: string;
  started: string;
}

export interface ArchiveLock {
  release(): void;
}

function readLock(file: string): LockInfo | null {
  try {
    const info = JSON.parse(readFileSync(file, "utf8")) as Partial<LockInfo>;
    if (typeof info.pid !== "number" || typeof info.host !== "string") return null;
    return { pid: info.pid, host: info.host, started: String(info.started ?? "unknown time") };
  } catch {
    return null;
  }
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: the process exists but belongs to someone else.
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Take the archive lock for a repo: a file in its git directory, created with the `wx` flag,
 * so two runs can never both create it. A live run on this host blocks with LockError.
 * A dead pid, or a lock older than STALE_AFTER_MS, is logged, removed and replaced.
 */
export function acquireLock(
  repo: string,
  log: (line: string) => void,
  now: Date = new Date(),
  host: string = os.hostname(),
): ArchiveLock {
  const file = path.join(git.gitDir(repo), LOCK_FILE);
  const info: LockInfo = { pid: process.pid, host, started: now.toISOString() };

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(file, "wx");
      writeSync(fd, `${JSON.stringify(info)}\n`);
      closeSync(fd);
      return makeLock(file, info.pid);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }

    const held = readLock(file);
    const now_ms = now.getTime();
    const mtime = statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? now_ms;
    if (held === null && now_ms - mtime < WRITING_GRACE_MS) {
      throw new LockError("another vefkit archive is starting in this repo, try again");
    }
    const tooOld = now_ms - mtime >= STALE_AFTER_MS;
    // A pid can only be checked on the host that wrote it; elsewhere a young lock is treated as held.
    const held_here = held !== null && held.host === host && pidAlive(held.pid);
    if (held && !tooOld && (held_here || held.host !== host)) {
      throw new LockError(`another vefkit archive is running in this repo (pid ${held.pid}, started ${held.started})`);
    }
    log(
      held
        ? `! removing stale archive lock: pid ${held.pid} on ${held.host} ${tooOld ? "is over a day old" : "is not running"} (started ${held.started})`
        : "! removing an unreadable archive lock",
    );
    rmSync(file, { force: true });
  }
  throw new LockError("could not take the archive lock; another run keeps taking it, try again");
}

function makeLock(file: string, pid: number): ArchiveLock {
  let released = false;
  const onSignal = (signal: NodeJS.Signals) => {
    release();
    // With our listener removed, re-raising the signal gives the default exit.
    process.kill(process.pid, signal);
  };
  const release = () => {
    if (released) return;
    released = true;
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    process.off("exit", release);
    if (readLock(file)?.pid === pid) rmSync(file, { force: true });
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  process.once("exit", release);
  return { release };
}
