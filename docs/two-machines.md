# Two machines

One archive repo, fed from more than one computer.

An archive is often fed from more than one machine: a laptop and a desktop, or
a laptop and a server that runs agents. Add `--pull` so the second machine
catches up before vefkit plans anything:

```bash
vefkit archive --pull --push
```

Each machine's `vefkit index` keeps the other machine's entries on the page (see
[Browse the whole archive](index-page.md)), so both machines' files
stay listed when they share one `INDEX.md`.

`--pull` runs `git pull --rebase` in the archive repo **before** the plan, so
the plan and mirror mode see the files the first machine added. If the repo has
no upstream, vefkit says so and continues. `--dry-run --pull` only says that it
would pull. Two machines may both clone a new, empty repository: the second one
finds the first one's branch on its first `--pull`. If the working tree has uncommitted changes in the folders vefkit
archives, or the rebase stops on a conflict, vefkit aborts the rebase, changes
nothing and exits `3` with a message naming the repo and what to do: commit or
stash those changes, or resolve the rebase by hand, then retry. Without the
flag nothing is pulled.

**Mirror mode caveat.** With the default `"mirror": true`, a file that exists
only on the other machine is in the archive after the pull but not in this
machine's source folders, so mirror mode plans to **delete** it. vefkit prints
a warning when a run with `--pull` deletes files in mirror mode. To keep both machines'
files, either set `"mirror": false` when they archive the same source folders,
or give each machine its own `"to"` folder (for example `notes/laptop` and
`notes/desktop`) so mirror mode only manages files that machine owns.
