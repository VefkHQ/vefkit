# Get a file back from the archive

The archive is an ordinary Git repo, so every version that was ever committed is
still there, also of a file that `"mirror": true` has deleted since. Run the
commands below in the archive repo. `notes/plan.md` stands for your file.

## Find the version

All versions of one file, newest first:

```bash
git log --date=short --format="%h %ad %s" -- notes/plan.md
```

Files that were deleted, with the commit that deleted them, if you no longer know the name:

```bash
git log --diff-filter=D --name-only --date=short --format="%h %ad" -- notes
```

A word that was in the file, when you know neither the name nor the date:

```bash
git log -S"garden fence" --name-only --date=short --format="%h %ad" -- notes
```

## Write it into the source folder

Put the file back where it came from, not into the archive folder: the next run
copies from the source to the archive, and never the other way. Take the commit
from the list (`3f2a1bc` here) and give the copy a new name, so that it does not
replace a file you still have:

```bash
git show 3f2a1bc:notes/plan.md > ~/Documents/notes/plan-old.md
```

For a file that is gone, the commit in the list is the one that deleted it. Add
`~1` for the version just before it:

```bash
git show 3f2a1bc~1:notes/plan.md > ~/Documents/notes/plan.md
```

Windows PowerShell changes the encoding of a file it writes with `>`. Use the ZIP
file below there; it works for a single file too.

## Get a whole folder as it was on a day

This writes a ZIP file next to the repo and changes nothing in it:

```bash
git archive --format=zip -o ../notes-old.zip "$(git rev-list -1 --before="2026-12-01 23:59" HEAD)" notes
```

Or name a commit: `git archive --format=zip -o ../notes-old.zip 3f2a1bc notes/plan.md`.

## What cannot come back

- What vefkit never copied: [protected files](../../README.md#what-is-never-copied)
  such as `.env`, files over `maxFileSize`, and everything in `archive.exclude`.
- Versions between two runs. Only the state at each run is saved.
- A session from its Markdown page. To be able to use the original again,
  [archive the raw files too](keep-claude-code-sessions.md#can-i-resume-a-session-from-the-archive).

## If you already put it into the archive folder

With `"mirror": true` the next run sees a file that the source does not have. It
commits the file, so that it is not lost, says so, and the run after that deletes
it from the folder again. Move it into the source folder to keep it.
