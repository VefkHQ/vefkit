# Commands and options

Every command with its options and exit codes.

Run `vefkit help` for general help, or `vefkit help <command>` for the same
usage as `vefkit <command> --help`.

```text
vefkit archive [options]
  -n, --dry-run          show what would change, write nothing
  -m, --message <text>   commit message (default: "<area>: sync N files (+a ~m -d)")
      --index            include a browsable INDEX.md in the same commit
      --push             run "git push" after the commit
      --pull             run "git pull --rebase" before planning (dry run only says so)
      --only <name>      run only the source with this "area" or "to"; repeatable
  -c, --config <path>    config file (default: ./vefkit.config.json)
  -v, --verbose          list every file, including excluded ones
  -q, --quiet            print only the commit and push lines, session rewrite
                         warnings and the secret report of a blocked run
      --format <text|json|sarif>
                         report for people (default), one JSON document,
                         or SARIF 2.1.0 for code scanning

vefkit index [options]   write INDEX.md at the archive root
  -n, --dry-run          count entries by area and scan without writing
  -c, --config <path>    config file (default: ./vefkit.config.json)

vefkit init [folder...] [options]
      --preset <name>     add a session preset source (claude-code, codex, gemini); repeatable
  -f, --force             overwrite an existing vefkit.config.json
                          Each folder becomes a source archived under its name.

vefkit lint [path...] [options]
      --format <text|json|sarif>
                            text (default), one JSON document, or SARIF 2.1.0
      --max-warnings <n>    exit 1 when there are more than n warnings
      --fix                 repair the findings that have exactly one correct fix
  -n, --dry-run             with --fix: print the changes as a diff, write nothing
  -c, --config <path>       config file (default: ./vefkit.config.json, if present)
      --explain <rule>      print why a rule exists and the document it enforces

vefkit rules [options]
      --format <text|json>  aligned text (default), or JSON with each rule's pattern
                            and rotate link (null if unavailable)
      --lint                list the lint rules instead, with the document each one
                            enforces and the day it was last compared with it

vefkit scan [path...] [options]
  -e, --exclude <pattern>  skip matching files or folders; can be repeated
      --gitignore          apply each folder's root .gitignore as excludes
      --as-archive         also skip secret files and transcripts, as archive does
      --staged             scan what is staged in git, not the files on disk
      --max-size <size>    check files up to this size (default: 10MB), e.g. 2GB;
                           over 10 MB only plain text, read a piece at a time
  -v, --verbose            list every skipped file
      --format <text|json|sarif>
                           text (default), one JSON document, or SARIF 2.1.0
      --write-baseline     write .vefkit-baseline.json and exit 0
      --baseline <path>    report only findings not in this baseline
      --no-baseline        ignore the baseline file
  -c, --config <path>      apply the "secrets" section of this config file

vefkit doctor [options]  check Node, git, the config, the archive repo and
                         every source folder; changes nothing
  -c, --config <path>    config file (default: ./vefkit.config.json)
vefkit doctor --sessions [--home <folder>]
                         locate session files in the current or a saved home

vefkit completion <bash|zsh|fish>
                         print a completion script (see "Shell completion")
```

If the only config is `vefkit.config.mjs` or `vefkit.config.js`, `init` refuses
to create a second config even with `--force`.

## When a run fails: doctor

`vefkit doctor` is the quickest way to find out why a first run fails, and why a
scheduled run stopped reaching the remote: with a remote configured it notes a
branch without an upstream and commits that were never pushed (counted against
the local copy of the remote branch, without a network call), and a detached
HEAD. With one of these notes the last line is `No errors, 1 note to look at.`
instead of `All good.`; the exit code stays 0.

It also looks at the folders where Claude Code, Codex and Gemini CLI keep their
sessions (`~/.claude/projects`, `~/.codex/sessions` and `~/.gemini/tmp`, or where
`CLAUDE_CONFIG_DIR`, `CODEX_HOME` and `GEMINI_CLI_HOME` point). If the group or
other users of the machine can get into one, `doctor` notes it and prints the
`chmod` command that closes it. It reads the mode bits of the folders only: it
opens no session, changes no permission, and the exit code stays 0. A folder that is private further up (a `~/.claude`
with mode `700`) is not reported. The check is skipped on Windows.

```text
✓ Node 22.11.0
✓ git 2.47.1
✓ config /Users/you/my-archive/vefkit.config.json
✓ archive repo /Users/you/my-archive
! the archive repo has no remote
    "vefkit archive --push" needs one: git remote add origin <url>
✗ source /Users/you/Documents/notes does not exist
    create the folder, or fix "from" in the config

1 problem found.
```

It exits `1` when a check fails; a line that starts with `!` is advice only.

## Mistyped commands and exit codes

A mistyped command gets a hint: `vefkit archvie` prints `Did you mean "archive"?`
instead of the whole help. A mistyped long option gets one too: `vefkit scan --exlude=x .`
prints `Did you mean "--exclude"?` before the usage.

Exit codes: `0` ok, `1` secret scan blocked the commit, `2` usage or config
error, `3` git or file system error, or another `vefkit archive` already running
in this repo (it holds `vefkit.lock` in the repo's git directory; a lock from a
dead process or older than a day is replaced). `--dry-run` also exits `1` on a
secret, so it works as a check in scripts.

`vefkit archive` stages and commits the configured targets and, with `--index`,
the root `INDEX.md`. Other uncommitted work in the archive repo is left alone.

## Shell completion

`vefkit completion <bash|zsh|fish>` prints a completion script on standard
output. vefkit never writes to your shell files; you load the output yourself.
The commands and flags in it come from vefkit's own command list, so they match
the version you installed.

```bash
# bash (add to ~/.bashrc)
eval "$(vefkit completion bash)"

# zsh (add to ~/.zshrc, after compinit)
source <(vefkit completion zsh)

# fish
vefkit completion fish > ~/.config/fish/completions/vefkit.fish
```

Then `vefkit ar<TAB>` completes to `archive`, `vefkit archive --<TAB>` lists
its flags, and `--config <TAB>` completes file paths. An unknown shell name
exits `2`. PowerShell is not supported yet.
