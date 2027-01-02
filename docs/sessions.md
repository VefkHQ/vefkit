# Archive AI sessions

How to find the sessions your agents saved, and how to keep them as Markdown
pages in your archive.

## Find saved sessions

Run `vefkit doctor --sessions` in the same environment as the agent. It checks
file names without opening transcripts or databases, running an agent or loading
a config. Each `✓` means at least one regular file matched the displayed path.
A missing or inaccessible location gets a note. No git repo is required.

The defaults below start at your home directory (`$HOME` on macOS and Linux,
usually `%USERPROFILE%` on Windows). A tool running in WSL can have its own
Linux home. Run the command in WSL to check that home.

| Agent | Default path under the home directory |
| --- | --- |
| [Antigravity CLI (`agy`)](https://antigravity.google/docs/hooks/) | `.gemini/antigravity-cli/brain/*/.system_generated/logs/transcript.jsonl` |
| Antigravity app and IDE | Same layout under `.gemini/antigravity` and `.gemini/antigravity-ide`, respectively |
| [OpenCode](https://opencode.ai/docs/cli/) | `.local/share/opencode/opencode.db` |
| [Muse Code](https://dev.meta.ai/docs/cookbook/deterministic-replay) | `.local/share/muse/sessions/YYYY/MM/DD/*/session.jsonl` |
| [Claude Code](https://code.claude.com/docs/en/claude-directory) | `.claude/projects/*/*.jsonl` |
| [Codex](https://developers.openai.com/codex/config-advanced/) | `.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` and `.codex/archived_sessions/rollout-*.jsonl`, including `.zst` copies |
| [Cursor](https://forum.cursor.com/t/no-history-after-update-3-1-17/158566/7) | `.cursor/projects/*/agent-transcripts/*/*.jsonl` |
| [Gemini CLI](https://geminicli.com/docs/cli/session-management/) | `.gemini/tmp/*/chats/session-*.jsonl` or `.json` |

`XDG_DATA_HOME` replaces `.local/share` for OpenCode and Muse. A relative
`OPENCODE_DB` starts in the OpenCode data folder. Use `opencode debug paths db`
to confirm the active database, especially on a different release channel.
`CLAUDE_CONFIG_DIR` and `CODEX_HOME` replace `.claude` and `.codex` respectively.
[`GEMINI_CLI_HOME`](https://geminicli.com/docs/cli/enterprise/) sets the parent
of `.gemini` for Gemini CLI.

For a mounted backup, run `vefkit doctor --sessions --home "/path/to/saved home"`.
Point it at the saved user directory. This checks default paths there and ignores
the current machine's overrides. Linked directories in the backup are skipped.

**Keep agent profiles and live databases out of your archive.** They can contain
credentials and private context. This command only locates files. It leaves
`archive.sources` unchanged. Configure each session source separately as shown below.

## Source presets

A source can name a tool instead of a path (or be added directly with
`vefkit init --preset claude-code`). vefkit then looks up the tool's
own session folder on this machine. `init` also sets `"mirror": false` then, because
the tools delete old sessions and the archive should not follow:

```json
{
  "archive": {
    "sources": [
      { "preset": "claude-code", "to": "claude-code" },
      { "preset": "codex", "to": "codex" },
      { "preset": "gemini", "to": "gemini" }
    ],
    "mirror": false
  }
}
```

| Preset | Folder | Archived as |
| --- | --- | --- |
| `claude-code` | `$CLAUDE_CONFIG_DIR/projects` when [`CLAUDE_CONFIG_DIR`](https://code.claude.com/docs/en/claude-directory) is set, otherwise `~/.claude/projects` | Markdown pages, as in the section above (`sessions: "markdown"`) |
| `codex` | `$CODEX_HOME/sessions` when [`CODEX_HOME`](https://learn.chatgpt.com/docs/config-file/environment-variables) is set, otherwise `~/.codex/sessions` | Markdown pages, one per `YYYY/MM/DD/rollout-*.jsonl` file |
| `gemini` | `$GEMINI_CLI_HOME/.gemini/tmp` when [`GEMINI_CLI_HOME`](https://geminicli.com/docs/reference/configuration/) is set, otherwise `~/.gemini/tmp` | Markdown pages, as in [Archive Gemini CLI sessions](#archive-gemini-cli-sessions) |

- `vefkit archive --dry-run` prints the folder that was resolved and where it
  came from, for example `(claude-code preset, CLAUDE_CONFIG_DIR)`.
- An empty `CLAUDE_CONFIG_DIR`, `CODEX_HOME` or `GEMINI_CLI_HOME` counts as
  unset. `~` in it is expanded. A relative value is a config error, because it would depend on the
  folder vefkit runs in.
- A source has `from` or `preset`, not both. A preset sets `sessions` and
  `sessionFormat` itself; `to`, `area` and `toolResultLines` still apply.
- A tool that is not installed is skipped with a note, like any missing folder.
- Keep `"mirror": false` if you want sessions to stay in the archive after the
  tool deletes its own copies.

The `codex` page has the prompts, the replies and one line per tool call (its
name only). Reasoning, tool arguments and tool output are left out, and so are
the instructions, environment notes, hook texts, warnings and shell-command notes Codex adds as user messages and the tags around an attached image (recognised by their form in the Codex source, or the `# AGENTS.md instructions` heading; a prompt you wrapped in your own tags stays). Sessions
that Codex has compressed (`.jsonl.zst`) are read too, with Node 22.15 or later
and up to 256 MB unpacked. `archived_sessions` is not read. A line vefkit does not know or cannot parse is
skipped; OpenAI says the [transcript format may change](https://learn.chatgpt.com/docs/hooks.md).
The line format is read from the
[Codex source](https://github.com/openai/codex/blob/77ddaaf11869615f5ac5adcdd829a6bca12fecd8/codex-rs/history/src/rollout_payload.rs)
(`RolloutLine`, [`ResponseItem`](https://github.com/openai/codex/blob/77ddaaf11869615f5ac5adcdd829a6bca12fecd8/codex-rs/protocol/src/models.rs)).

There is no preset for Cursor yet: it keeps sessions as raw `.jsonl`
transcripts that vefkit cannot convert, so a preset would archive nothing.
`vefkit doctor --sessions` shows where those files are.

## Archive Claude Code sessions as Markdown

Use a dedicated target for a folder of [Claude Code transcripts](https://code.claude.com/docs/en/claude-directory).
This example keeps past sessions in the index after the original files disappear.

```json
{
  "archive": {
    "sources": [
      {
        "from": "~/Documents/claude-exports",
        "to": "sessions",
        "sessions": "markdown",
        "toolResultLines": 20
      }
    ],
    "mirror": false
  }
}
```

Run `vefkit archive --dry-run --verbose` to review the plan. Each
`project/id.jsonl` becomes `sessions/project/id.session.md`. Files directly in
the source folder work too. Each folder gets an `INDEX.md` with the UTC start,
title and size in bytes. The title is the name Claude Code shows for the session,
or the first prompt of a session without one. Sizes use the generated LF form, even when
Git checks out CRLF files. Unchanged pages keep their modification times.

This mode reads JSONL without a `!*.jsonl` rule. Explicit exclusions still
apply. It writes only Markdown. It keeps conversation text, tool names and
result excerpts with an omission count. It shows a slash command as one line under `## Command`, and a
`!command` the same way. The prompt of a scheduled task and a message from another
session or a subagent have their own headings, because nobody typed them there. Of a
subagent's message, `toolResultLines` lines are kept. It skips local
command output, background task notices, editor notes, setup messages, injected
`<system-reminder>` blocks, compaction summaries, reasoning, tool inputs,
the sessions of subagents and workflow journals. Images stay out of the page;
where you attached one it says `[Image]`.

The secret scan checks the generated pages and indexes before any copy.
A finding blocks the run and points to the Markdown line. `allowSecrets`
does not apply to these outputs, and neither do `vefkit-allow` markers found in
the transcript text: to skip a session, add its file to `archive.exclude`. The
report ends with the lines to paste there.

To keep such a session without its secret, set `"onSecret": "redact"` on the
source (the default is `"block"`):

```json
{ "preset": "claude-code", "to": "sessions", "onSecret": "redact" }
```

Each value the scan finds is then replaced by `[REDACTED:<rule>]` in the page
and its index, for example `[REDACTED:github-token]`. A private key goes up to
its last line. A value that is escaped, inside base64 or broken over several
lines takes those whole lines with it. The run names the pages and rules, the
transcript itself is never changed, and the masked page goes through the normal
scan, which still blocks the run if anything is left. Three limits:

- Only what the scan recognises is masked. A password in a sentence stays.
- A page that was archived with the value earlier is masked on the next run, but
  Git history keeps the earlier version. The run says so. A page whose
  transcript is gone stays as it is, only its index entry is masked: check the
  archive with `vefkit scan`.
- Ordinary copied files and file names still block the run.

Rotate a real key anyway: it is still in the original transcript.

Keep the archive private. Transcripts and
index titles can still contain sensitive information.

Inputs are read one line at a time, up to 1 GiB per file and 16 MiB per
record. `maxFileSize` limits each generated file. If a transcript is incomplete,
unreadable as JSONL or over a limit, vefkit reports the skip and keeps the
previous page and index entry, even in mirror mode. An oversized index stops
the run before any files are copied.

## Archive Antigravity, OpenCode and Muse Code sessions

Choose the sources you need and give each one a separate target. Keep JSON
exports in private folders outside Git. They can contain tool inputs, reasoning
and private context even after redaction. Always set `"sessions": "markdown"`
for these folders. Ordinary copy mode can commit the raw JSON.

```json
{
  "archive": {
    "mirror": false,
    "sources": [
      {
        "from": "~/.gemini/antigravity-cli/brain",
        "to": "agy",
        "sessions": "markdown",
        "sessionFormat": "antigravity"
      },
      {
        "from": "~/session-exports/opencode",
        "to": "opencode",
        "sessions": "markdown",
        "sessionFormat": "opencode"
      },
      {
        "from": "~/session-exports/muse",
        "to": "muse",
        "sessions": "markdown",
        "sessionFormat": "muse"
      }
    ]
  }
}
```

- **Antigravity** reads only `<id>/.system_generated/logs/transcript.jsonl`
  under the selected `brain` folder. For the app or IDE, use its own `brain`
  folder from [Find saved sessions](#find-saved-sessions). Each conversation
  becomes `<id>.session.md`. The Claude Code JSONL size limits also apply here.
  Vefkit replaces a message with a note if it contains `<ADDITIONAL_METADATA>`
  or if the request boundary is ambiguous, for example when the user quotes
  `</USER_REQUEST>`. Other messages stay on the page, including a readable
  reply to an omitted request. A complete request survives a cut in the
  following metadata. A broken JSON record, an incomplete request or a page
  with only notes leaves the last good page and index entry intact.
- **[OpenCode 2.x](https://opencode.ai/docs/cli/commands/)** writes JSON to
  standard output with `opencode session export <id>`. Save that output as
  `<id>.json`. Exports with `[redacted:text:…]` placeholders from `--sanitize`
  are skipped because the conversation text is missing.
- **[Meta Muse Code CLI](https://dev.meta.ai/docs/cookbook/audit-agent-sessions)**
  supports `muse export --session <id> --redacted --out <file.json>`. Use a
  version 1 JSON export with one root session. This reader skips child sessions
  and does not read the Muse desktop app's data.

Save one JSON file per session directly in the export folder or one project
folder below it. Each `project/id.json` becomes `project/id.session.md`.
The input limit is 32 MiB per JSON export. vefkit never runs the agents or
opens their live databases.

Run `vefkit archive --dry-run --verbose` to review the plan and skipped files.
These three readers keep only user and assistant text. A page can contain just
the prompt if no supported reply was recorded. Missing prompts and invalid
exports leave the previous page and index entry intact. The secret scan and
`maxFileSize` apply to both pages and indexes. Keep the archive private.

## Archive Gemini CLI sessions

Use `"preset": "gemini"` (see [Source presets](#source-presets)), or point a
source at Gemini CLI's own folder. `from` can also be one project in it or that
project's `chats` folder.

```json
{
  "archive": {
    "sources": [
      {
        "from": "~/.gemini/tmp",
        "to": "gemini",
        "sessions": "markdown",
        "sessionFormat": "gemini"
      }
    ],
    "mirror": false
  }
}
```

Each `chats/session-*.jsonl` file becomes one page with the prompts and the
replies. Thoughts, tool calls, tool output, token counts, the contents of files
named with `@path` and the context Gemini CLI adds to a prompt are left out.

- The file is a log in which later records change earlier ones, so vefkit
  replays it. A message you rewound is not on the page, and an edited one shows
  its last text.
- `/compress` is the exception: Gemini CLI replaces the history with a summary,
  and the page keeps the conversation and leaves the summary out.
- Older `.json` sessions work too, up to 32 MiB each. If the same session also
  exists as `.jsonl`, only that file is read.
- Subagent sessions are skipped, and so is everything outside `chats`.
- A session that is cut off or cannot be parsed is skipped with a reason, and
  its last good page stays.

The format is internal to Gemini CLI and can change. The reader follows
[`chatRecordingService.ts`](https://github.com/google-gemini/gemini-cli/blob/65067659da4db7a7f354379b7aa118b3cf2b749a/packages/core/src/services/chatRecordingService.ts)
as of December 2026.

## Check session coverage

Run `vefkit archive --dry-run` before updating your archive. Each Markdown
source gets a separate report, including sessions whose pages did not change.

```text
    Antigravity: 5 candidates, 2 with replies, 1 prompt only, 0 without a prompt, 2 skipped
    1 partial session with shortened or omitted messages
    skipped sessions: 1 invalid or incomplete session JSONL, 1 no supported session content
    keeping 1 previous page for skipped inputs
! Earlier messages changed or disappeared in 1 Antigravity session. Check Git history for earlier committed versions.
    ! agy/example.session.md
```

Each selected input counts once. A page with replies has at least one user
message followed by assistant text. A prompt-only page has no such reply.
Claude Code can also produce pages without a prompt, such as a tool-only
session. Skipped inputs count even when an earlier page stays in the index.
Excluded files, indexes and pages kept after source removal are outside the
count. Use `--verbose` for individual skip reasons. For malformed JSONL, the
reason includes the line number (counting blank lines) without printing its contents.

A partial session has at least one reader note about a shortened or omitted
user or assistant message. It still counts once in the four outcomes above.
A note alone cannot count as a message. A reply to an omitted prompt does
not count as a reply to an earlier question. Tool excerpts are ignored.

The warning means that previous user or assistant messages no longer appear
in the same order at the start of the new page. An edit or a compacted log
can cause this, even if the file grew. A newly omitted request that separates
a question from its earlier answer also triggers the warning. Dates, tool
sections and changes to note wording are ignored.
An ordinary archive run still replaces the page if the scan passes, even
with `"mirror": false`. Previous commits remain in Git history.

The text report describes the plan before the content scan. Use `--only`
to limit the sources. With `--quiet`, the counts stay hidden, but the rewrite
warning and affected paths still appear. Check scheduled logs for this warning.
Once the page is replaced, an unchanged run will no longer show it.

A count cannot prove that the original log was complete or that a commit
succeeded.

## Copy raw transcripts instead

[Claude Code](https://code.claude.com/docs/en/claude-directory) normally deletes
local CLI transcripts older than 30 days. You can set `cleanupPeriodDays` in
[`~/.claude/settings.json`](https://code.claude.com/docs/en/settings).

vefkit skips raw `*.jsonl` transcripts by default. To keep selected sessions,
copy them into a private export folder before cleanup. This example assumes
`../exports` is next to the archive repo containing `vefkit.config.json`.

```json
{
  "archive": {
    "sources": [{ "from": "../exports", "to": "sessions" }],
    "exclude": ["!*.jsonl"],
    "mirror": false
  }
}
```

Run `vefkit archive --dry-run --verbose` first. Check which files would be
copied or skipped. Raw transcripts can grow your git history quickly and
contain secrets the scanner misses. Files over 10 MB are skipped by default.
With `mirror: false`, the last archived copy stays in the current tree even
if the source file disappears or grows past the limit.
