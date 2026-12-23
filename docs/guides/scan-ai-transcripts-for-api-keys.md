# Find API keys in Claude Code and Codex transcripts

Coding agents save sessions as plain text. A key you pasted, or a tool printed,
stays in those files. This checks them on your machine:

> `npx github:VefkHQ/vefkit` builds and runs the `main` branch. The npm release
> 0.1.0 does not have `scan` or `doctor` yet.

```bash
npx github:VefkHQ/vefkit scan ~/.claude/projects    # Claude Code
npx github:VefkHQ/vefkit scan ~/.codex/sessions     # Codex
npx github:VefkHQ/vefkit scan .                     # any folder, no git repo needed
```

```text
✗ Secret scan: 1 finding in 1 file. 1 file scanned, 0 skipped.
  my-project/session.jsonl
    line 1: GitHub token [github-token]  ghp_******** (40 chars)
    rotate GitHub token: https://github.com/settings/tokens
```

The value is masked, nothing is changed and nothing is sent anywhere. The exit
code is `1` when something is found, so it works in scripts. Not sure where your
agents keep sessions? Run `npx github:VefkHQ/vefkit doctor --sessions`.

## I found a key. What now?

Rotate it at the provider first; the report links to the page for many
providers. Deleting the transcript does not make an exposed key safe again.
vefkit does not edit or redact transcripts.

## What it does not do

It matches known token formats and `key = "value"` assignments. It does not use
entropy, read git history, or test whether a key still works. For those, use
[gitleaks](https://github.com/gitleaks/gitleaks) or
[TruffleHog](https://github.com/trufflesecurity/trufflehog). Files over 10 MB are
not checked: the report lists them by name and then does not say "clean".
Compressed Codex sessions (`.zst`) are not unpacked and count as skipped binary
files, so look at the "skipped" number in the first line.
