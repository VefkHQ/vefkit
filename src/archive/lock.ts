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
    if (createLockFile(file, info)) return makeLock(file, info.pid);

    const raw = readRaw(file);
    const held = parseLock(raw);
    const now_ms = now.getTime();
    const mtime = statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? now_ms;
    if (held === null && now_ms - mtime < WRITING_GRACE_MS) {
      throw new LockError("another vefkit archive is starting in this repo, try again");
    }
    // Known limit: three runs can still race here. If run B pauses between its rename and its restore,
    // run C can take the lock in that gap; B then deletes its parked copy, which is C's live lock, and
    // A and C both hold it. The gap is microseconds, so this is rare. The fix under consideration is a
    // second lock, created with wx, that serializes the takeover itself.
    const tooOld = now_ms - mtime >= STALE_AFTER_MS;
    // A pid can only be checked on the host that wrote it; elsewhere a young lock is treated as held.
    const held_here = held !== null && held.host === host && pidAlive(held.pid);
    if (held && !tooOld && (held_here || held.host !== host)) {
      throw new LockError(`another vefkit archive is running in this repo (pid ${held.pid}, started ${held.started}); if none is, remove the lock file ${file}`);
    }
    // Move the judged file away by name first. If it is no longer the same content, another run
    // created a live lock in between: put it back and do not remove it.
    const parked = `${file}.stale-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    try {
      renameSync(file, parked);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw err;
    }
    if (readRaw(parked) !== raw) {
      try {
        linkSync(parked, file);
      } catch {
        // the name was taken again; the other run's lock stays where it is
      }
      rmSync(parked, { force: true });
      throw new LockError("another vefkit archive is starting in this repo, try again");
    }
    log(
      held
        ? `! removing stale archive lock: pid ${held.pid} on ${held.host} ${tooOld ? "is over a day old" : "is not running"} (started ${held.started})`
        : "! removing an unreadable archive lock",
    );
    rmSync(parked, { force: true });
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
