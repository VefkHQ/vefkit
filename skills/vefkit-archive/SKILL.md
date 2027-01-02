---
name: vefkit-archive
description: Archive the user's AI sessions and notes into their git archive with vefkit. Use when the user asks to archive, back up, or sync agent sessions or notes with vefkit. Runs a dry run first, reads the exit code, and handles a blocked secret scan without showing the secret.
---

# vefkit archive

Use this skill when the user wants their AI sessions or notes copied into a
git archive with `vefkit archive`.

## Before the first run

- `vefkit: command not found`: ask the user before you install it
  (`npm install --global @vefkhq/vefkit`, Node 20 or newer).
- `no vefkit.config.json`: run vefkit in the archive repo, the git repo that
  receives the copies, not in the project you work on. Ask where it is. If there
  is none yet, `vefkit init --preset claude-code` in a git repo writes the
  config; show it to the user before the first dry run.

## Sequence

1. Dry run first. Run `vefkit archive --dry-run` and read the plan: the counts
   per area and any secret finding. Nothing is written.
2. Show the plan to the user in a few lines: how many files in each area, and
   whether the scan found anything.
3. Commit only after the plan looks right: run `vefkit archive`.
4. Push only if the user asked for a push. Never pass `--push` on your own.
   Pass `--pull` only when the user asked to catch up from another machine.

## Exit codes

- `0`: the run finished. Report what was committed, or that nothing changed.
- `1`: the secret scan blocked the commit. Nothing was copied or committed.
  Go to the next section.
- `2`: a usage or config error. Show the error line and fix the command or
  the config with the user. Do not guess at config values.
- `3`: a git or file system error. Show the error line and stop; do not retry
  in a loop.

## When the secret scan blocks

- Report the file and the line that vefkit names, and the rule name.
- Never print, copy, or "fix" the secret value, even to show the user what it
  is. The report never shows the value; keep it that way.
- Do not add the file to `archive.allowSecrets`, mark the line with
  `vefkit-allow` or disable a rule unless the user asks for that in so many words.
- Tell the user what to do: rotate the credential at its provider, then remove
  it from the source file. If the file need not be archived, offer to add it to
  `archive.exclude`; the report prints the line to paste. Ask whether the match is
  a false positive. Then run the dry run again.

## Limits

- vefkit has no network code of its own. It only runs `git` in the archive
  repo.
- Other uncommitted work in the archive repo is left alone. Do not stage or
  discard it.
