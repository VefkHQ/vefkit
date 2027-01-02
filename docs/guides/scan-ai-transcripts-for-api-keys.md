# Find API keys in Claude Code and Codex transcripts

Coding agents save sessions as plain text. A key you pasted, or a tool printed,
stays in those files. This checks them on your machine:

```bash
npx @vefkhq/vefkit scan ~/.claude/projects    # Claude Code
npx @vefkhq/vefkit scan ~/.codex/sessions     # Codex
npx @vefkhq/vefkit scan .                     # any folder, no git repo needed
```

```text
✗ Secret scan: 1 finding in 1 file. 1 file scanned, 0 skipped.
  my-project/session.jsonl
    line 1: GitHub token [github-token]  ghp_******** (40 chars)
    rotate GitHub token: https://github.com/settings/tokens
```

The value is masked, nothing is changed and nothing is sent anywhere. The exit
code is `1` when something is found, so it works in scripts. Not sure where your
agents keep sessions? Run `npx @vefkhq/vefkit doctor --sessions`.

## I found a key. What now?

Rotate it at the provider first; the report links to the page for many
providers. Deleting the transcript does not make an exposed key safe again.
vefkit never edits the transcripts themselves. Its archive can hold pages with
the values masked: see [`onSecret`](../sessions.md#archive-claude-code-sessions-as-markdown).

## What it does not do

It matches known token formats and `key = "value"` assignments. It does not use
entropy, read git history, or test whether a key still works. For those, use
[gitleaks](https://github.com/gitleaks/gitleaks) or
[TruffleHog](https://github.com/trufflesecurity/trufflehog). Files over 10 MB
are not checked, and compressed Codex sessions (`.zst`) count as skipped binary
files, so look at the "skipped" number in the first line. Files that are too large
are listed by name, and the report then does not say "clean".

The version after 0.2.1 checks both: large text files with `--max-size 2GB`, and
`.zst` files up to 10 MB unpacked, with Node 22.15 or later.
