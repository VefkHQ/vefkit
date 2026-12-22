import { closeSync, linkSync, openSync, readFileSync, renameSync, rmSync, statSync, writeSync } from "node:fs";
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

function readRaw(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function parseLock(raw: string | null): LockInfo | null {
  if (raw === null) return null;
  try {
    const info = JSON.parse(raw) as Partial<LockInfo>;
    if (typeof info.pid !== "number" || typeof info.host !== "string") return null;
    return { pid: info.pid, host: info.host, started: String(info.started ?? "unknown time") };
  } catch {
    return null;
  }
}

/** Create the lock file with `wx`; if the write fails, close the handle and remove the empty file. */
function createLockFile(file: string, info: LockInfo): boolean {
  let fd: number;
  try {
    fd = openSync(file, "wx");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw err;
  }
  let written = false;
  try {
    writeSync(fd, `${JSON.stringify(info)}\n`);
    closeSync(fd);
    written = true;
  } finally {
    if (!written) {
      try {
        closeSync(fd);
      } catch {
        // already closed by the failed call
      }
      rmSync(file, { force: true });
    }
  }
  return true;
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

const TAKEOVER_FILE = "vefkit.lock.takeover";

/** Remove a lock file only if it still holds this pid. */
function removeOwn(file: string, pid: number): void {
  if (parseLock(readRaw(file))?.pid === pid) rmSync(file, { force: true });
}

/**
 * Hold the takeover lock while the main lock is judged, removed or created. It is a second file,
 * created with `wx`, so at most one run is inside that step. Without it, a run that judged a lock
 * stale could rename away a live lock another run had just taken in the gap, and both runs would
 * hold the archive. A takeover file older than WRITING_GRACE_MS can only come from a run that
 * crashed inside the step; it is moved aside by name and removed only if it still has that content.
 */
function claimTakeover(dir: string, info: LockInfo, now: Date): () => void {
  const file = path.join(dir, TAKEOVER_FILE);
  const busy = () => new LockError("another vefkit archive is starting in this repo, try again");
  if (!createLockFile(file, info)) {
    const raw = readRaw(file);
    const mtime = statSync(file, { throwIfNoEntry: false })?.mtimeMs;
    if (mtime === undefined || now.getTime() - mtime < WRITING_GRACE_MS) throw busy();
    const parked = `${file}.abandoned-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    try {
      renameSync(file, parked);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") throw busy();
      throw err;
    }
    if (readRaw(parked) !== raw) {
      // another run created a live takeover in the gap: put it back, and keep the parked copy if that fails
      try {
        linkSync(parked, file);
        rmSync(parked, { force: true });
      } catch {
        // the name was taken again; the other run's takeover stays where it is
      }
      throw busy();
    }
    rmSync(parked, { force: true });
    if (!createLockFile(file, info)) throw busy();
  }
  return () => removeOwn(file, info.pid);
}

/**
 * Take the archive lock for a repo: a file in its git directory, created with the `wx` flag,
 * so two runs can never both create it. A live run on this host blocks with LockError.
 * A dead pid, or a lock older than STALE_AFTER_MS, is logged, removed and replaced.
 * The judging and removing happen under the takeover lock (see claimTakeover).
 */
export function acquireLock(
  repo: string,
  log: (line: string) => void,
  now: Date = new Date(),
  host: string = os.hostname(),
): ArchiveLock {
  const dir = git.gitDir(repo);
  const file = path.join(dir, LOCK_FILE);
  const info: LockInfo = { pid: process.pid, host, started: now.toISOString() };

  for (let attempt = 0; attempt < 2; attempt++) {
    const releaseTakeover = claimTakeover(dir, info, now);
    try {
      if (createLockFile(file, info)) return makeLock(file, info.pid);

      const raw = readRaw(file);
      const held = parseLock(raw);
      const now_ms = now.getTime();
      const mtime = statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? now_ms;
      if (held === null && now_ms - mtime < WRITING_GRACE_MS) {
        throw new LockError("another vefkit archive is starting in this repo, try again");
      }
      const tooOld = now_ms - mtime >= STALE_AFTER_MS;
      // A pid can only be checked on the host that wrote it; elsewhere a young lock is treated as held.
      const held_here = held !== null && held.host === host && pidAlive(held.pid);
      if (held && !tooOld && (held_here || held.host !== host)) {
        throw new LockError(`another vefkit archive is running in this repo (pid ${held.pid}, started ${held.started}); if none is, remove the lock file ${file}`);
      }
      // Only a takeover can remove the lock, and only a takeover can create one, so the file is the
      // one judged above unless its owner released it meanwhile.
      log(
        held
          ? `! removing stale archive lock: pid ${held.pid} on ${held.host} ${tooOld ? "is over a day old" : "is not running"} (started ${held.started})`
          : "! removing an unreadable archive lock",
      );
      rmSync(file, { force: true });
    } finally {
      releaseTakeover();
    }
  }
  throw new LockError("could not take the archive lock; another run keeps taking it, try again");
}

function makeLock(file: string, pid: number): ArchiveLock {
  let released = false;
  // No signal listeners: runArchive is synchronous, so a handler could not run until the
  // work was done, and it would replace Node's default exit. A run killed by a signal leaves
  // its lock behind with a pid that is no longer alive, and the next run replaces it.
  const release = () => {
    if (released) return;
    released = true;
    process.off("exit", release);
    if (parseLock(readRaw(file))?.pid === pid) rmSync(file, { force: true });
  };
  process.once("exit", release);
  return { release };
}
