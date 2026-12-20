# Changelog

All notable changes to vefkit are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Secret scan: detect unquoted `KEY=value` env assignments (`env-secret` rule).
  References, paths, URLs without credentials, numbers, lowercase identifiers
  and function calls ending in `()` are ignored.
- Secret scan now detects Discord webhook URLs (`discord-webhook`), redacting
  only the token portion (#100).
- `vefkit init <folder>...` writes a config with those folders as sources, so
  `vefkit archive --dry-run` works right after it. Folders inside the home
  directory are written as `~/...`. Without arguments `init` behaves as before.
- `vefkit scan [path...]` runs the secret rules on any folder or file, with no
  config file and no git repo. Same report as the archive block, `--exclude`
  can be repeated, exit code `1` on findings. Symlinks are never followed;
  binary and unreadable files are reported as skipped. Files that could not be
  checked for secrets (a corrupt or oversized gzip) are listed by name, and the
  run does not print "clean" while any file is unchecked.
- `vefkit doctor` checks the setup before the first run: Node version, git,
  the config file, the archive repo and every source folder, one line per
  check with a hint for each problem. Exit code `1` when a check fails. It
  changes nothing and accepts `--config` (#30).
- `vefkit` now suggests the closest command on a typo: `vefkit archvie` prints
  `Did you mean "archive"?` before the help, when the edit distance is at most
  2 or at most a third of the typed length (#101).

- A JSON Schema for `vefkit.config.json` (`schema/vefkit.config.schema.json`,
  shipped in the package). `vefkit init` writes a `$schema` line that points to
  it, so editors offer completion and inline errors. The line is optional and
  vefkit never fetches the schema (#10).

### Changed

- Package metadata: expanded the npm `keywords` for discoverability (adding
  `claude-code`, `ai-agents`, `secret-scanning`, `secrets`, `session-archive`,
  `developer-tools`, `agents` and `zero-dependency`) and pointed `homepage` at
  the repository instead of the README anchor.
- **Breaking:** some files are now hard excludes that no config can override:
  `.git` entries (a folder *or* a worktree/submodule gitfile), `.env`/`.env.*`
  (except `.env.example`), `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa*` and
  `id_ed25519*`. This is a breaking change for configs that used to re-include
  a protected file with a `!` pattern (for example `!*.pem`): those configs now
  fail with a config error instead of archiving the file. Protected files are
  marked `protected` in verbose output. Hard excludes apply to `vefkit archive`
  only; `vefkit scan` keeps looking at those files.
- `vefkit archive` now stops with a configuration error (exit code `2`, was `3`)
  when none of the source folders exist. The message names the config file,
  lists the missing folders once, points out an unedited `vefkit init` starter
  config and says what to edit. No git command runs in that case.

### Security

- **Breaking:** `.npmrc`, `.netrc`, `*.keystore` and `.ssh` are now hard excludes,
  so a `!` pattern in `archive.exclude` can no longer re-include them. A source
  whose path contains a `.git` or `.ssh` folder at any depth is a config error,
  and on Windows the names `.git.` and `.git ` (trailing dot/space) are treated
  as `.git`. Hard excludes still apply to `vefkit archive` only; `vefkit scan`
  keeps looking at these names.
- Gzip files are scanned inside: `notes.md.gz` with a token in it blocks the
  run like a plain file would. Unpacking stops at `archive.maxFileSize`; a
  larger or corrupt gzip, and any binary file, is archived with a notice that
  it was not scanned, listed in the run output (with `--verbose`, file by
  file). Archive formats (`*.tar`, `*.tgz`, `*.bz2`, `*.xz`, `*.7z`, `*.rar`)
  are now in the built-in excludes.
- Release workflow for npm trusted publishing (GitHub OIDC): versions are
  published from GitHub Actions with no stored npm token, and npm attaches a
  provenance statement that links the package to the commit and workflow run
  that built it. `docs/releasing.md` describes the process and how to check a
  published version. Takes effect with the first release made through it (#84).
- **Breaking for JavaScript configs:** `vefkit.config.mjs` and
  `vefkit.config.js` are no longer picked up from the current folder, because
  loading them runs their code. Pass the file with `--config <path>` to use
  it. Only `vefkit.config.json` is discovered automatically; when a JavaScript
  config is found instead, the error says so and shows the flag.
- The `generic-secret` and `url-credentials` rules no longer take quadratic
  time on long lines of repeated text (a 60 KB line took several seconds).
  A key name is matched with at most 64 characters before and after the
  keyword, a URL scheme with at most 31. By @viftode4 in #135.

## [0.1.0] - 2026-12-19

First version. One command, `vefkit archive`.

### Added

- `vefkit archive`: copy configured source folders into a git archive repo and
  commit with an `<area>: <what>` message. Sources are never modified.
- Secret scan in front of every commit: 13 rules (cloud and AI provider keys,
  tokens, private keys, JWTs, URL passwords, hard-coded assignments). A finding
  blocks the run before anything is copied and reports file, line and rule with
  the value redacted. `vefkit-allow` on a line accepts a false positive.
- Built-in excludes for env files, keys, `node_modules`, build output, video and
  audio, raw `.jsonl` transcripts and files over 10 MB; extendable with
  gitignore-like `exclude` patterns, including `!` re-includes.
- `--dry-run`, `--push`, `--message`, `--config`, `--verbose`.
- Mirror mode (default on) removes archive files whose source is gone.
- `vefkit init` writes a starter `vefkit.config.json`.
- Config as `vefkit.config.json`, `.mjs` or `.js`, with one top-level key per command.
- Secret scan: detect Twilio API key SIDs (`twilio-key` rule).
- Secret scan: detect Telegram bot tokens (`telegram-bot-token` rule).
- `vefkit-allow-next-line` marker to suppress secret scan findings on the
  following line only (without allowing its own line).
- `archive.allowSecrets`: patterns for files that are archived without a secret
  scan, for false positives in files you cannot edit. Each run lists the files
  that skipped the scan.
- `vefkit archive` prints a one-line breakdown of skipped files by reason
  (most common first, at most four) unless `--verbose` is set.

### Fixed

- Archive copies normalise file modes: `0644` by default and `0600` for private
  source files, so executable bits are never recorded in git.
- Secret scan: UTF-16 files with a BOM are decoded instead of being skipped as
  binary, a UTF-8 BOM is stripped, and lone `\r` line endings give the same
  findings and line numbers as `\n`.
