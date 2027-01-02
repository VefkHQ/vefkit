# Keep Claude Code sessions after 30 days

Claude Code deletes local transcripts older than 30 days by default. Sessions you
started or last continued in Claude Desktop or Cowork are normally kept (Claude
Code 2.1.248 and later; the
[docs](https://code.claude.com/docs/en/claude-directory) list the exceptions).
There are two ways to keep the rest, and they work together:

1. **Raise the limit.** Set `cleanupPeriodDays` in `~/.claude/settings.json`,
   for example `"cleanupPeriodDays": 365`. The files stay on this machine only.
2. **Copy them into your own git repo.** The rest of this page does that with
   vefkit, as readable Markdown, and stops if it finds an API key.

Neither brings back a session that is already deleted.

## Copy sessions into a git repo

You need Node 20+ and git.

```bash
mkdir ai-archive && cd ai-archive && git init
```

Save this as `vefkit.config.json`:

```json
{
  "archive": {
    "sources": [{ "preset": "claude-code", "to": "claude-code" }],
    "mirror": false
  }
}
```

`"mirror": false` keeps a page after Claude Code deletes the original.

```bash
npx @vefkhq/vefkit archive --dry-run   # shows the plan, writes nothing
npx @vefkhq/vefkit archive             # scans, copies, commits
```

You get one Markdown page per session and an `INDEX.md` per project with the
start time and the title of each session, or its first prompt when it has no title.

## What if a session contains an API key?

Nothing is copied or committed. vefkit prints the file, the line and the kind of
secret, never the value, and exits with `1`. Rotate the key at the provider
first: it has been sitting in a plain text file. To leave that session out, add
its file to `archive.exclude`. To keep it with the value masked, set
`"onSecret": "redact"` on the source.

The scan knows common token formats. It can miss a password written in a
sentence, so keep the repo private.

## Can I resume a session from the archive?

Not from the Markdown pages. They hold the conversation text and short tool
result excerpts, without tool inputs, reasoning, images or subagents.

To keep the original files too, add a second source:

```json
{
  "archive": {
    "sources": [
      { "preset": "claude-code", "to": "claude-code" },
      { "from": "~/.claude/projects", "to": "claude-code-raw" }
    ],
    "exclude": ["!*.jsonl"],
    "mirror": false
  }
}
```

Raw files are larger and hold everything a tool printed. Files over 10 MB are
skipped unless you raise `maxFileSize`. To get a file back, see
[Get a file back from the archive](get-a-file-back.md). vefkit has no restore command; if you
want one for sessions, look at [Claude-Session-Backup](https://github.com/DazzleML/Claude-Session-Backup).

## Do it automatically

- [After every Claude Code session](../recipes.md#run-after-every-claude-code-session), with a `SessionEnd` hook
- [Once a day](../recipes.md#run-every-day), with cron, launchd or systemd

Both recipes call an installed `vefkit`. The daily ones push after the commit;
leave out `--push` to keep the archive on this machine. If you do push, make the
remote [private](../../README.md#keep-your-archive-private) first.
