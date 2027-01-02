# Keep Codex sessions as Markdown pages

Codex stores local session transcripts in `~/.codex/sessions`
([session locations](https://learn.chatgpt.com/docs/reference/troubleshooting)).
If you set [`CODEX_HOME`](https://learn.chatgpt.com/docs/config-file/environment-variables)
when running Codex, it changes the root of its state, including the session
folder. vefkit's `codex` preset reads `$CODEX_HOME/sessions` instead.

Keep a readable copy in a git repo you own, without moving the originals.

## Copy sessions into a git repo

You need Node 20+ and git, with your git author name and email set.

```bash
mkdir ai-archive && cd ai-archive && git init
```

Save this as `vefkit.config.json`:

```json
{
  "archive": {
    "sources": [{ "preset": "codex", "to": "codex" }],
    "mirror": false
  }
}
```

`"mirror": false` keeps a page even if the original later disappears. Run
these in the same environment where you use Codex. The guide uses the
released vefkit 0.2.1:

```bash
npm exec --yes --package @vefkhq/vefkit@0.2.1 -- vefkit archive --dry-run
```

Here is the dry run on one made-up session and one compressed-session
fixture (the source path is shortened to `$CODEX_HOME`):

```text
Dry run: nothing will be copied, committed or pushed.
✓ $CODEX_HOME/sessions (codex preset, CODEX_HOME) → codex/  +2 ~0 -0, 0 unchanged, 1 excluded, 0 symlinks skipped
    + codex/2026/12/01/rollout-2026-12-01T10-00-00-demo.session.md
    + codex/2026/12/01/INDEX.md
    excluded: 1 compressed Codex session (.zst)
    Codex: 1 candidate, 1 with replies, 0 prompt only, 0 without a prompt, 0 skipped
Secret scan: clean. 2 changes would be committed.
```

Check the resolved source folder and the secret scan. If the plan looks right:

```bash
npm exec --yes --package @vefkhq/vefkit@0.2.1 -- vefkit archive
```

This writes and commits one page per session plus an `INDEX.md` for each day.
It does not push; your config file remains available to commit separately.
For example, the page above contains:

```markdown
<!-- vefkit:codex-session -->
# Codex session

2026-12-01T10:00:00.000Z

## User

    Sort the sample list alphabetically.

## Tool

    shell

## Assistant

    Sorted the list.
```

## What if a session contains an API key?

The archive stops with exit code 1. Here are the report lines from a separate
made-up session whose first prompt contained a synthetic token:

```text
✗ Secret scan blocked the commit: 2 findings in 2 files.
  codex/2026/12/01/rollout-2026-12-01T10-00-00-demo.session.md
    line 8: GitHub token [github-token]  ghp_******** (40 chars)
  codex/2026/12/01/INDEX.md
    line 6: GitHub token [github-token]  ghp_******** (40 chars)
    rotate GitHub token: https://github.com/settings/tokens

  Nothing was copied or committed. To fix it:
    - remove or rotate the secret in the source file, or
    - add the file to "archive.exclude" in your config, or
    - in an ordinary note, put "vefkit-allow" on a false-positive line; markers inside session transcripts are ignored.
```

To keep these sessions with the values masked, set `"onSecret": "redact"` on the
source.

Rotate a real exposed key at its provider first. The scanner recognises common
token formats, not every password or sensitive detail in a conversation.

## Can I resume a session from the archive?

No. The pages keep prompts, replies and tool names, not reasoning, tool
arguments or outputs. Injected instructions, environment notes and shell-command
notes are left out too. Sessions that Codex has compressed (`.jsonl.zst`) are not converted
by vefkit 0.2.1; the next version reads them with Node 22.15 or later. The preset
does not read `archived_sessions`. Unrecognised or
unparseable lines are skipped; the [transcript format may change](https://learn.chatgpt.com/docs/hooks.md).

## Do it automatically

See [the daily archive recipe](../recipes.md#run-every-day). If you ever push the
archive to a remote, create it as a **private** repo and check its visibility
first. Conversation text can still contain confidential information; see
[Keep your archive private](../../README.md#keep-your-archive-private).
