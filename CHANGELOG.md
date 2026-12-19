# Changelog

All notable changes to vefkit are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- `vefkit init <folder>...` writes a config with those folders as sources, so
  `vefkit archive --dry-run` works right after it. Folders inside the home
  directory are written as `~/...`. Without arguments `init` behaves as before.
- `vefkit scan [path...]` runs the secret rules on any folder or file, with no
  config file and no git repo. Same report as the archive block, `--exclude`
  can be repeated, exit code `1` on findings. Symlinks are never followed;
  binary and unreadable files are reported as skipped. Files that could not be
  checked for secrets (a corrupt or oversized gzip) are listed by name, and the
  run does not print "clean" while any file is unchecked.

### Changed

- `vefkit archive` now stops with a configuration error (exit code `2`, was `3`)
  when none of the source folders exist. The message names the config file,
  lists the missing folders once, points out an unedited `vefkit init` starter
  config and says what to edit. No git command runs in that case.

### Security

- Gzip files are scanned inside: `notes.md.gz` with a token in it blocks the
  run like a plain file would. Unpacking stops at `archive.maxFileSize`; a
  larger or corrupt gzip, and any binary file, is archived with a notice that
  it was not scanned, listed in the run output (with `--verbose`, file by
  file). Archive formats (`*.tar`, `*.tgz`, `*.bz2`, `*.xz`, `*.7z`, `*.rar`)
  are now in the built-in excludes.
- **Breaking for JavaScript configs:** `vefkit.config.mjs` and
  `vefkit.config.js` are no longer picked up from the current folder, because
  loading them runs their code. Pass the file with `--config <path>` to use
  it. Only `vefkit.config.json` is discovered automatically; when a JavaScript
  config is found instead, the error says so and shows the flag.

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
