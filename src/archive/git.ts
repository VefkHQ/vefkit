import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

export class GitError extends Error {
  override name = "GitError";
}

function git(cwd: string, args: string[]): string {
  try {
    return execFileSync("git", ["-c", "core.quotepath=false", ...args], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (err) {
    const e = err as { stderr?: string; message: string; code?: string };
    if (e.code === "ENOENT") throw new GitError("git is not installed or not on PATH");
    throw new GitError(`git ${args[0]} failed: ${(e.stderr || e.message).trim()}`);
  }
}

export function isGitRepo(dir: string): boolean {
  if (!existsSync(dir)) return false;
  try {
    return git(dir, ["rev-parse", "--is-inside-work-tree"]).trim() === "true";
  } catch {
    return false;
  }
}

export interface StagedChange {
  status: "A" | "M" | "D";
  /** path relative to the repo, `/`-separated */
  path: string;
}

/** Stages everything under `paths` (additions, edits and deletions). */
export function stage(repo: string, paths: readonly string[]): StagedChange[] {
  const known = paths.filter(
    (p) => existsSync(path.join(repo, p)) || git(repo, ["ls-files", "-z", "--", p]).length > 0,
  );
  if (known.length === 0) return [];
  git(repo, ["add", "-A", "--", ...known]);
  const out = git(repo, ["diff", "--cached", "--name-status", "--no-renames", "-z", "--", ...known]);
  const parts = out.split("\0").filter(Boolean);
  const changes: StagedChange[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const code = parts[i]![0];
    const status = code === "A" || code === "D" ? code : "M";
    changes.push({ status, path: parts[i + 1]! });
  }
  return changes;
}

export function unstage(repo: string, paths: readonly string[]): void {
  // `git reset` needs a HEAD; on a repo without commits fall back to `git rm --cached`
  try {
    git(repo, ["reset", "-q", "--", ...paths]);
  } catch {
    git(repo, ["rm", "-r", "-q", "--cached", "--ignore-unmatch", "--", ...paths]);
  }
}

/** Commits only the given paths and returns the short hash. */
export function commit(repo: string, message: string, paths: readonly string[]): string {
  git(repo, ["commit", "-q", "-m", message, "--", ...paths]);
  return git(repo, ["log", "-1", "--format=%h"]).trim();
}

export function push(repo: string): void {
  try {
    execFileSync("git", ["push"], { cwd: repo, stdio: "inherit" });
  } catch {
    throw new GitError(`git push failed (see the output above)`);
  }
}
