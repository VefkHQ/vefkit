# Security Policy

vefkit stands between people's files and a git history, so we take reports
about it seriously.

## Reporting a vulnerability

Please **do not open a public issue**. Email **collaboration@vefkmedia.com**
with:

- what the problem is and what it lets someone do
- steps to reproduce, or a proof of concept
- the vefkit version (`vefkit --version`), Node version and OS

You will get an answer within 5 working days. We will agree on a fix and a
disclosure date with you, and credit you in the release notes unless you
prefer otherwise.

If the report contains a real credential, redact it. We never need the value.

## In scope

- A way to make `vefkit archive` write outside the archive repo, or modify or
  delete anything in a source folder
- A way to make it run commands it was not asked to run (for example through
  file names or config values)
- A file that the documented built-in excludes should stop, but that is copied

## Not a vulnerability

- A secret format the scanner does not know yet. That is a welcome
  [feature request](https://github.com/VefkHQ/vefkit/issues/new/choose); the
  README states that the scan is pattern-based and not a guarantee.
- A `vefkit.config.mjs` running code: JavaScript config files are code by design.

## Supported versions

Only the latest release receives fixes.
