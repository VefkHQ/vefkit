import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { redactText } from "./secrets.js";

export class GitError extends Error {
  override name = "GitError";
  constructor(message: string) {
    // Git errors echo paths and git's own stderr, either of which can hold a token.
    super(redactText(message));
  }
}

function git(cwd: string, args: string[], input?: string): string {
  try {
    // Paths come from the config and the file system, never from a person
    // typing a pathspec: `*`, `?`, `[` and a leading `:` are part of the name.
    // Without this, a target called `p*` or `:(top)` would stage and commit
    // files outside the configured folders.
    return execFileSync("git", ["--literal-pathspecs", "-c", "core.quotepath=false", ...args], {
      cwd,
      encoding: "utf8",
      ...(input === undefined ? {} : { input }),
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (err) {
    const e = err as { stderr?: string; message: string; code?: string };
    if (e.code === "ENOENT") throw new GitError("git is not installed or not on PATH");
    throw new GitError(`git ${args[0]} failed: ${(e.stderr || e.message).trim()}`);
  }
}

/** The installed git version ("2.47.1"), or null when git is not on PATH. */
export function gitVersion(): string | null {
  try {
    const out = execFileSync("git", ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return /(\d+\.\d+(?:\.\d+)?)/.exec(out)?.[1] ?? out.trim();
  } catch {
    return null;
  }
}

/** Names of the remotes configured in `repo`; empty when there is none or `repo` is not a git repo. */
export function remotes(repo: string): string[] {
  try {
    return git(repo, ["remote"]).split("\n").map((l) => l.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

/** The upstream branch of HEAD (`origin/main`), or null when the current branch has none. */
export function upstream(repo: string): string | null {
  try {
    return git(repo, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]).trim() || null;
  } catch {
    return null;
  }
}

/**
 * `upstream`, after a fetch when the branch is set to follow one that this
 * repository has not seen yet. That is the second machine of two that cloned
 * the same empty repository, once the first one has pushed.
 */
export function findUpstream(repo: string): string | null {
  const known = upstream(repo);
  if (known) return known;
  let remote: string;
  try {
    const branch = git(repo, ["symbolic-ref", "--short", "HEAD"]).trim();
    git(repo, ["config", "--get", `branch.${branch}.merge`]);
    remote = git(repo, ["config", "--get", `branch.${branch}.remote`]).trim();
  } catch {
    return null; // detached HEAD, or a branch that follows nothing
  }
  git(repo, ["fetch", "--", remote]);
  return upstream(repo);
}

/** The branch HEAD is on, or null when HEAD is detached (or `repo` is not a git repo). */
export function currentBranch(repo: string): string | null {
  try {
    return git(repo, ["symbolic-ref", "--quiet", "--short", "HEAD"]).trim() || null;
  } catch {
    return null;
  }
}

/** True when HEAD points at a commit; false in a repo where nothing was committed yet. */
export function hasCommits(repo: string): boolean {
  try {
    git(repo, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Commits on HEAD that the upstream branch does not have, counted against the
 * remote-tracking ref as it is on disk: no network. Null when there is no
 * upstream or the count cannot be read.
 */
export function unpushed(repo: string): number | null {
  try {
    const count = Number(git(repo, ["rev-list", "--count", "@{upstream}..HEAD"]).trim());
    return Number.isInteger(count) ? count : null;
  } catch {
    return null;
  }
}

/** Porcelain lines for staged, unstaged or untracked changes under `paths`. */
export function dirtyPaths(repo: string, paths: readonly string[]): string[] {
  if (paths.length === 0) return [];
  return git(repo, ["status", "--porcelain", "--", ...paths])
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

/** Runs `git pull --rebase` in `repo`; throws GitError with git's message on failure. */
export function pullRebase(repo: string): void {
  git(repo, ["pull", "--rebase"]);
}

/** True while a rebase is in progress in `repo` (e.g. after a conflicted pull). */
export function isRebasing(repo: string): boolean {
  let dir: string;
  try {
    dir = git(repo, ["rev-parse", "--absolute-git-dir"]).trim();
  } catch {
    return false;
  }
  return existsSync(path.join(dir, "rebase-merge")) || existsSync(path.join(dir, "rebase-apply"));
}

/** What git is in the middle of. A commit would fail (merge, cherry-pick), end up inside it (rebase, am) or end it (revert). */
export function operationInProgress(repo: string): "merge" | "cherry-pick" | "revert" | "rebase" | "am" | null {
  const dir = gitDir(repo);
  if (isRebasing(repo)) return existsSync(path.join(dir, "rebase-apply", "applying")) ? "am" : "rebase";
  if (existsSync(path.join(dir, "MERGE_HEAD"))) return "merge";
  if (existsSync(path.join(dir, "CHERRY_PICK_HEAD"))) return "cherry-pick";
  return existsSync(path.join(dir, "REVERT_HEAD")) ? "revert" : null;
}

/** Best-effort `git rebase --abort`, used to restore the repo after a failed pull. */
export function abortRebase(repo: string): void {
  try {
    git(repo, ["rebase", "--abort"]);
  } catch {
    // no rebase was in progress (the pull failed before one began)
  }
}

/** The git directory of a repo: `.git`, a worktree's own gitdir, or a submodule's. Absolute. */
export function gitDir(repo: string): string {
  return path.resolve(repo, git(repo, ["rev-parse", "--git-dir"]).trim());
}

export function isGitRepo(dir: string): boolean {
  if (!existsSync(dir)) return false;
  try {
    return git(dir, ["rev-parse", "--is-inside-work-tree"]).trim() === "true";
  } catch {
    return false;
  }
}

/** One history walk, newest first. The last addition seen for a path is its first. */
export function firstAdded(repo: string, targets: string[]): Map<string, number> {
  const dates = new Map<string, number>();
  if (!git(repo, ["rev-parse", "--revs-only", "HEAD"]).trim()) return dates;
  // An empty field introduces each author timestamp. -z keeps pathnames
  // literal, including spaces, tabs and newlines. Git adds one LF before
  // the first path of each commit, which is separate from the name.
  const fields = git(repo, [
    "log", "--topo-order", "--no-show-signature", "--no-notes", "--relative",
    "--diff-filter=A", "--no-renames", "--format=%x00%at", "--name-only", "-z",
    "--", ...targets,
  ]).split("\0");
  let time = 0;
  for (let i = 0; i < fields.length - 1; i++) {
    let file = fields[i]!;
    if (!file) {
      time = Number(fields[++i]) * 1000;
      file = fields[++i]!.slice(1);
    }
    dates.set(file, time);
  }
  return dates;
}

/** Use the same instant for new entries and their first commit, even across midnight. */
export function authorTime(repo: string): number {
  if (!process.env.GIT_AUTHOR_DATE) return Math.floor(Date.now() / 1000) * 1000;
  const match = / (\d+) [+-]\d{4}$/.exec(git(repo, ["var", "GIT_AUTHOR_IDENT"]).trim());
  if (!match) throw new GitError("Cannot determine the author date for the archive index");
  return Number(match[1]) * 1000;
}

export interface StagedChange {
  status: "A" | "M" | "D";
  /** path relative to the repo, `/`-separated */
  path: string;
  /** object id of the staged content (all zeros for a deletion) */
  blob: string;
}

/**
 * Stages everything under `paths` (additions, edits and deletions). `renamed`
 * are old names that git would keep for a file whose name changed only in case.
 */
export function stage(repo: string, paths: readonly string[], renamed: readonly string[] = []): StagedChange[] {
  const known = paths.filter(
    (p) => existsSync(path.join(repo, p)) || git(repo, ["ls-files", "-z", "--", p]).length > 0,
  );
  if (known.length === 0) return [];
  if (renamed.length) git(repo, ["update-index", "--force-remove", "-z", "--stdin"], renamed.map((p) => `${p}\0`).join(""));
  git(repo, ["add", "-A", "--", ...known]);
  // --relative: the archive can be a folder inside a larger repo
  const out = git(repo, ["diff", "--cached", "--relative", "--raw", "--no-abbrev", "--no-renames", "-z", "--", ...known]);
  const parts = out.split("\0").filter(Boolean);
  const changes: StagedChange[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    // ":<old mode> <new mode> <old id> <new id> <status>", then the path
    const [, , , blob, code] = parts[i]!.split(" ");
    const status = code === "A" || code === "D" ? code : "M";
    changes.push({ status, path: parts[i + 1]!, blob: blob! });
  }
  return changes;
}

/** Files under `paths` that git has no copy of and would add to the next commit. */
export function untrackedFiles(repo: string, paths: readonly string[]): string[] {
  if (paths.length === 0) return [];
  return git(repo, ["ls-files", "-z", "--others", "--exclude-standard", "--", ...paths]).split("\0").filter(Boolean);
}

/** Files under `paths` that git leaves out of every commit because an ignore rule matches them. */
export function ignoredFiles(repo: string, paths: readonly string[]): string[] {
  if (paths.length === 0) return [];
  return git(repo, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--", ...paths]).split("\0").filter(Boolean);
}

/** The bytes git would commit for a staged path (`git show :path`, from the index, not the working tree). */
export function stagedBytes(repo: string, rel: string): Buffer {
  try {
    return execFileSync("git", ["-c", "core.quotepath=false", "show", `:0:${rel}`], {
      cwd: repo,
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (err) {
    const e = err as { stderr?: Buffer | string; message: string };
    throw new GitError(`git show failed for ${rel}: ${String(e.stderr || e.message).trim()}`);
  }
}

/** Size in bytes of each object, or 0 for one git does not have. One process, and nothing is read into memory. */
export function blobSizes(repo: string, ids: readonly string[]): number[] {
  if (ids.length === 0) return [];
  const out = git(repo, ["cat-file", "--batch-check=%(objectsize)"], ids.map((id) => `${id}\n`).join("")).split("\n");
  return ids.map((_, i) => Number(out[i]) || 0);
}

/**
 * The content of git objects, read with one process: starting one per file takes
 * longer than checking a small file. Throws when any of them cannot be read.
 */
export function readBlobs(repo: string, ids: readonly string[]): Map<string, Buffer> {
  let out: Buffer;
  try {
    out = execFileSync("git", ["cat-file", "--batch"], {
      cwd: repo,
      input: ids.map((id) => `${id}\n`).join(""),
      stdio: ["pipe", "pipe", "pipe"],
      maxBuffer: Infinity,
    });
  } catch (err) {
    const e = err as { stderr?: Buffer | string; message: string };
    throw new GitError(`git cat-file failed: ${String(e.stderr || e.message).trim()}`);
  }
  const blobs = new Map<string, Buffer>();
  let at = 0;
  for (const id of ids) {
    // "<id> <type> <size>", the content, a line break; or "<id> missing"
    const end = out.indexOf(10, at);
    const [name, type, size] = out.toString("latin1", at, Math.max(at, end)).split(" ");
    const from = end + 1;
    const to = from + Number(size);
    if (name !== id || type !== "blob" || !(to < out.length)) throw new GitError(`git cat-file failed: cannot read ${id}`);
    blobs.set(id, out.subarray(from, to));
    at = to + 1;
  }
  return blobs;
}

export interface StagedFile {
  /** path relative to the top of the repo, `/`-separated */
  path: string;
  kind: "file" | "symlink" | "submodule" | "unmerged";
  /** size in bytes of the staged content; 0 unless `kind` is "file" */
  size: number;
}

/** The top folder of the work tree that holds `cwd`. Throws GitError outside one. */
export function workTreeRoot(cwd: string): string {
  // `--show-cdup` ("../" or empty) keeps the caller's spelling of the path;
  // `--show-toplevel` resolves symlinks, so its paths would not be under `cwd`.
  const [inside, up = ""] = git(cwd, ["rev-parse", "--is-inside-work-tree", "--show-cdup"]).split("\n");
  if (inside !== "true") throw new GitError("not inside a git work tree");
  return path.resolve(cwd, up);
}

/**
 * What `git commit` would add or change, for the whole repo. Works before the
 * first commit. A rename is listed under its new name and a deletion is left
 * out. Every git call runs in `cwd`: inside a hook GIT_INDEX_FILE can be
 * relative to it, and names the temporary index of `git commit -a`.
 */
export function stagedFiles(cwd: string): StagedFile[] {
  // T is a type change, e.g. a symlink replaced by a regular file; U is a conflict.
  const out = git(cwd, ["diff", "--cached", "--raw", "--no-abbrev", "--no-renames", "--no-relative", "--diff-filter=AMTU", "-z"]);
  const fields = out.split("\0");
  const files: StagedFile[] = [];
  const blobs: { file: StagedFile; id: string }[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    // ":<old mode> <new mode> <old id> <new id> <status>", then the path
    const [, mode, , id, status] = fields[i]!.split(" ");
    const kind = status === "U" ? "unmerged" : mode === "120000" ? "symlink" : mode === "160000" ? "submodule" : "file";
    const file: StagedFile = { path: fields[i + 1]!, kind, size: 0 };
    files.push(file);
    if (kind === "file") blobs.push({ file, id: id! });
  }
  if (blobs.length) {
    const sizes = blobSizes(cwd, blobs.map((b) => b.id));
    blobs.forEach(({ file }, i) => {
      file.size = sizes[i]!;
    });
  }
  return files;
}

export function unstage(repo: string, paths: readonly string[]): void {
  // `git reset` needs a HEAD; on a repo without commits fall back to `git rm --cached`
  try {
    git(repo, ["reset", "-q", "--", ...paths]);
  } catch {
    git(repo, ["rm", "-r", "-q", "--cached", "--ignore-unmatch", "--", ...paths]);
  }
}

/**
 * True when the index holds changes under `paths` and no others, so that a plain
 * `git commit` records exactly those. False in the middle of a merge, cherry-pick
 * or revert, which a plain commit would conclude.
 */
function onlyStaged(repo: string, paths: readonly string[]): boolean {
  const dir = gitDir(repo);
  if (["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD"].some((name) => existsSync(path.join(dir, name)))) return false;
  const names = (...args: string[]) =>
    git(repo, ["diff", "--cached", "--name-only", "--no-renames", "--no-relative", "-z", ...args]);
  return names() === names("--", ...paths);
}

/** Commits only the given paths and returns the short hash. */
export function commit(repo: string, message: string, paths: readonly string[], time?: number): string {
  const date = time === undefined || process.env.GIT_AUTHOR_DATE ? [] : ["--date=" + new Date(time).toISOString()];
  // With paths, git reads the working tree again. That fails for a file that
  // became a folder and for a name that changed only in case, so the paths are
  // given only when something else is staged as well.
  git(repo, ["commit", "-q", ...date, "-m", message, ...(onlyStaged(repo, paths) ? [] : ["--", ...paths])]);
  return git(repo, ["log", "-1", "--format=%h"]).trim();
}

const SAVED = "Any commit from this run is saved locally; only the push did not happen.";

/** The one remote's name when there is exactly one; otherwise "origin". */
function remoteForHint(repo: string): string {
  const remotes = git(repo, ["remote"]).trim().split("\n").filter((r) => r !== "");
  return remotes.length === 1 ? (remotes[0] ?? "origin") : "origin";
}

/** Runs only after a failed push. Says what to type; never runs git remote add or push -u itself. */
function explainPushFailure(repo: string, output: string): string {
  // git's own words: another machine pushed first
  if (/\((?:fetch first|non-fast-forward)\)/.test(output)) {
    return `the remote has commits that are not here yet. Bring them in and push again: vefkit archive --pull --push. ${SAVED}`;
  }
  if (git(repo, ["remote"]).trim() === "") {
    return `no remote is configured. Add one with: git remote add origin <url>. ${SAVED}`;
  }
  try {
    git(repo, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
  } catch {
    const branch = git(repo, ["rev-parse", "--abbrev-ref", "HEAD"]).trim();
    if (branch === "HEAD") {
      return `HEAD is detached, so there is no branch to push. Make one from here (git switch -c <name>), then run: git push -u ${remoteForHint(repo)} <name>. ${SAVED}`;
    }
    return `the current branch has no upstream. Run once: git push -u ${remoteForHint(repo)} ${branch}. ${SAVED}`;
  }
  return `git push failed (see the output above). ${SAVED}`;
}

export function push(repo: string): void {
  // Git prints the remote path on stdout and stderr; inherit would echo a
  // secret in that path straight to the terminal.
  const result = spawnSync("git", ["push"], { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const stdout = redactText((result.stdout ?? "").trim());
  const stderr = redactText((result.stderr ?? "").trim());
  // stdout is the report, which may be JSON
  if (stdout) console.error(stdout);
  if (stderr) console.error(stderr);
  if (result.status !== 0) throw new GitError(explainPushFailure(repo, stderr));
}
