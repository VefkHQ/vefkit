# vefkit

Archive your AI sessions into git, and block any secret before a single file is copied.

[![npm version](https://img.shields.io/npm/v/%40vefkhq%2Fvefkit)](https://www.npmjs.com/package/@vefkhq/vefkit)
[![CI](https://github.com/VefkHQ/vefkit/actions/workflows/ci.yml/badge.svg)](https://github.com/VefkHQ/vefkit/actions/workflows/ci.yml)
[![Install smoke](https://github.com/VefkHQ/vefkit/actions/workflows/install-smoke.yml/badge.svg)](https://github.com/VefkHQ/vefkit/actions/workflows/install-smoke.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Node 20+](https://img.shields.io/badge/node-20%2B-brightgreen)](package.json)
[![zero dependencies](https://img.shields.io/badge/dependencies-0-brightgreen)](package.json)

<img src="https://raw.githubusercontent.com/VefkHQ/vefkit/main/docs/demo.gif" width="720" alt="Terminal recording: vefkit init, then vefkit archive is blocked by a GitHub token in one file and nothing is copied; after the line is removed, vefkit archive commits three files; vefkit scan reports a clean folder.">

```bash
npm install -g @vefkhq/vefkit
```

## What do you want to do?

| I want to | Command |
| --- | --- |
| Copy session exports and notes into a git repo, with a secret scan first | `npx @vefkhq/vefkit archive --dry-run` ([quickstart](#30-second-quickstart)) |
| Keep Claude Code sessions as Markdown pages | [guide](docs/guides/keep-claude-code-sessions.md) |
| Keep Codex sessions as Markdown pages | [guide](docs/guides/keep-codex-sessions.md) |
| Get a deleted file or an older version back from the archive | [guide](docs/guides/get-a-file-back.md) |
| Check a folder, or old transcripts, for API keys and tokens | `npx @vefkhq/vefkit scan .` ([guide](docs/guides/scan-ai-transcripts-for-api-keys.md)) |
| Check `CLAUDE.md`, `AGENTS.md`, skills and `.mcp.json` | `npx @vefkhq/vefkit lint` ([guide](docs/guides/lint-claude-md-and-agents-md.md)) |
| Find mistakes in a project's `.mcp.json` | [guide](docs/guides/check-mcp-json.md) |
| Find where your agents store sessions | `npx @vefkhq/vefkit doctor --sessions` |
| Block a commit that holds a secret | [pre-commit hook](#block-secrets-at-commit-time) |

Coming from 0.1.0? Read [Upgrading from 0.1.0](CHANGELOG.md#upgrading-from-010)
first. This README follows `main`; what is not on npm yet is listed under
*Unreleased* in the [CHANGELOG](CHANGELOG.md).

[30-second quickstart ↓](#30-second-quickstart)

**`vefkit archive`** copies your AI session exports, agent outputs and project
notes into a git repo, **scans them for secrets before anything is written**,
and commits with a tidy `<area>: <what>` message. **`vefkit scan`** runs the
same check on any folder, with no setup.

Your work with Claude, Cursor and Codex ends up scattered over export folders
and project directories. A git archive makes it searchable, diffable and backed
up. The catch is that session logs are exactly where API keys get pasted.
`vefkit archive` is the copy-and-commit step with a seatbelt.

- Zero runtime dependencies: runs wherever Node 20+ runs. An
  [install test](https://github.com/VefkHQ/vefkit/actions/workflows/install-smoke.yml)
  installs the packed tarball on Debian 12, Ubuntu 22.04, Alpine and macOS and
  through `npx`, and fails if the install pulls in any other package. Windows
  runs in the same test but is not required to pass yet
- Sources are read-only: vefkit never modifies or deletes anything in them
- A secret blocks the whole run before a single file is copied, and each
  finding links to the provider page where you rotate the key
- [Antigravity, OpenCode and Muse Code](#archive-antigravity-opencode-and-muse-code-sessions)
  and [Gemini CLI](#archive-gemini-cli-sessions)
  can each have their own Markdown archive
- Claude Code transcripts can be archived as readable Markdown pages with a
  project index ([how](#archive-claude-code-sessions-as-markdown))
- [Browse the whole archive](#browse-the-whole-archive) from one Markdown page

## Why archive?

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

## 30-second quickstart

```bash
npm install -g @vefkhq/vefkit

mkdir my-archive && cd my-archive && git init
# before the first push, make the remote private: see "Keep your archive private" below
vefkit init                 # writes vefkit.config.json
# edit "sources" in vefkit.config.json: point "from" at your folders
vefkit archive --dry-run    # see what would happen
vefkit archive              # copy, scan, commit
```

```text
✓ /Users/you/Documents/claude-exports → claude-exports/  +12 ~0 -0, 0 unchanged, 3 excluded
    + claude-exports/2026-12-01-logo-brief.md
    …
✓ commit 3f9a2c1  claude-exports: sync 12 files (+12 ~0 -0)
```

The starter file has two placeholder sources for you to edit.
`vefkit init ~/Documents/claude-exports` writes the config with that folder
already in it; it takes any number of folders. Pass `--preset claude-code`,
`--preset codex` or `--preset gemini` (repeatable, and mixable with folders) to
add a session preset source without editing the file by hand.

To locate existing sessions before choosing a source, run
[`vefkit doctor --sessions`](#find-saved-sessions).

Just want to check a folder for secrets? `npx @vefkhq/vefkit scan .` needs no setup.

To run it every day without thinking about it, copy a cron, launchd or systemd
recipe from [docs/recipes.md](docs/recipes.md). The same page has a hook that
[runs it after every Claude Code session](docs/recipes.md#run-after-every-claude-code-session).

Add `--push` to push after the commit, or `--pull --push` to catch up with another machine first (see [Two machines](#two-machines)). If the push fails, for example because there is no remote or the branch has no upstream, vefkit prints the `git remote add` or `git push -u` line to run; the commit stays local. Without installing: `npx @vefkhq/vefkit archive --dry-run`.

## Browse the whole archive

Run these commands in your archive repo to preview the number of entries per
area, then write `INDEX.md` at the root.

```bash
vefkit index --dry-run
vefkit index
```

Open `INDEX.md` locally or in your git host's Markdown viewer. Each area has
links to its files, newest first. The standalone command reads only the
configured target folders. It works with the source drive disconnected and
leaves staging and committing to you.

To update the page and commit it with the next batch of files, run
`vefkit archive --index`. Add `--dry-run` to preview additions and removals
without writing anything. The root page links to any per-project session
indexes. A hand-written root `INDEX.md` must be moved before the first run.
Each run keeps the entries another machine wrote to the page: a line for a
file that is still in the repo, outside this machine's folders, stays under its
area. A file that is gone from the repo leaves the page. To list a folder that
no source writes, such as notes you keep by hand, name it in
`"index": { "extraFolders": ["hand"] }`. It must not overlap a source folder.
Vefkit recognizes its generated pages and indexes with either LF or CRLF
line endings. A Git checkout that changes only line endings leaves them
unchanged on the next run.

- Each date is the UTC day of the first Git commit that added the path. Files
  without history use their modification time. New files in `archive --index`
  use the upcoming commit date. Ties are sorted by path.
- Link text comes from the first Markdown heading or the file name without
  its extension. A session page is listed by its title or first prompt. A long heading is shortened. Binary files, raw JSONL and files above `maxFileSize` are
  listed by name. Symlinks and protected files are skipped.
- Both commands scan the generated page for secrets, including titles from
  files in `allowSecrets`. The page must fit within `maxFileSize`. A repeat
  run with the same entries leaves the file untouched.

## Configuration

`vefkit.config.json` lives in the folder you run `vefkit` from (usually the
archive repo itself). Use `--config <path>` to point elsewhere. Small configs
to copy, each checked by a test, are in [`examples/`](examples/).

```json
{
  "$schema": "https://raw.githubusercontent.com/VefkHQ/vefkit/main/schema/vefkit.config.schema.json",
  "archive": {
    "repo": ".",
    "sources": [
      { "from": "~/Documents/claude-exports", "to": "claude-sessions", "area": "claude" },
      { "from": "~/Documents/projects/acme/notes", "to": "projects/acme" }
    ],
    "exclude": ["*.log", "drafts/"],
    "maxFileSize": "10MB",
    "mirror": true
  }
}
```

| Key | Default | Meaning |
| --- | --- | --- |
| `repo` | config file's folder | The git repo that receives the copies. `~` and relative paths work. |
| `sources[].from` | required | Folder to copy from. Missing folders are skipped with a note. |
| `sources[].to` | required | Folder inside the archive repo. Must stay inside the repo. |
| `sources[].area` | first segment of `to` | The `<area>` in the commit message. |
| `sources[].sessions` | off | Set to `"markdown"` to convert sessions into pages and a folder index. |
| `sources[].sessionFormat` | `"claude-code"` | In Markdown mode, select `"claude-code"`, `"antigravity"`, `"opencode"`, `"muse"`, `"codex"` or `"gemini"`. |
| `sources[].toolResultLines` | `20` | Claude Code only. Lines to keep per tool result. Use `0` to omit result text. |
| `exclude` | `[]` | Extra patterns, added to the built-in list below. |
| `allowSecrets` | `[]` | Patterns for files that are archived without a secret scan. See below. |
| `maxFileSize` | `10MB` | Larger files are skipped. |
| `decodeDepth` | `1` | Levels of base64 the secret scan decodes: `0` is off, `3` is the most. See [the secret scan](#the-secret-scan). |
| `mirror` | `true` | Delete archive files whose source is gone (like `rsync --delete`). A source folder with no file left in it deletes nothing: the run says so instead. A file Git has no copy of is committed first and deleted by the next run. |

Unknown keys inside `archive` or a `sources[]` entry are rejected with a
`did you mean` hint, so a typo like `exlude` cannot silently turn a rule off.

The `$schema` line is optional. `vefkit init` writes it, and editors that
understand JSON Schema (VS Code, JetBrains, Zed) use it for completion and
inline errors while you type. vefkit itself never fetches it; the same file
ships in the package as `schema/vefkit.config.schema.json`.

A JavaScript config (`vefkit.config.mjs` or `.js` with a default export) works
too, but only when you name it: `vefkit archive --config vefkit.config.mjs`.
vefkit never loads one just because it is in the folder, since loading it runs
its code. Each command reads its own top-level key, so future commands will not
collide with `archive`.

### Find saved sessions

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

### Archive Claude Code sessions as Markdown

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

### Source presets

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

### Archive Antigravity, OpenCode and Muse Code sessions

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

### Archive Gemini CLI sessions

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

### Check session coverage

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

### What is never copied

Built in, no configuration needed:

- **Secrets and credentials:** `.env`, `.env.*` (except `.env.example`), `*.pem`,
  `*.key`, `*.p12`, `*.pfx`, `*.keystore`, `id_rsa*`, `id_ed25519*`, `.npmrc`, `.netrc`
- **Agent logins:** `.credentials.json` (Claude Code), `.codex/auth.json` (Codex)
- **Dependencies and build output:** `.git/`, `node_modules/`, `dist/`, `build/`,
  `out/`, `.next/`, `.nuxt/`, `.astro/`, `.vercel/`, `.turbo/`, `.cache/`,
  `coverage/`, `__pycache__/`, `.venv/`, `venv/`
- **Video, audio and heavy binaries:** `*.mp4`, `*.mov`, `*.avi`, `*.mkv`, `*.webm`,
  `*.wav`, `*.mp3`, `*.m4a`, `*.aac`, `*.flac`, `*.ogg`, `*.aif(f)`, `*.aep`,
  `*.psd`, `*.zip`, `*.tar`, `*.tgz`, `*.bz2`, `*.xz`, `*.7z`, `*.rar`, `*.dmg`
- **Raw transcripts:** `*.jsonl`, `*.jsonl.gz`
- Anything larger than `maxFileSize`, `.DS_Store`
- **What the archive repo's own `.gitignore` matches** is copied but git leaves it
  out of the commit. Each run names those files, with `--quiet` too.
- **Symlinks:** never followed. On the source side a symlink is skipped and
  counted on the plan line next to excluded files (`--verbose` names each one).
  In the archive repo, vefkit refuses to write or delete through a symlink: if
  a target folder or any folder below it is a symlink, the run stops before
  copying or deleting anything, names the symlink and tells you to remove it.

Patterns in `exclude` use a small gitignore-like syntax: `*` within a path
segment, `**` across segments, a trailing `/` for folders only, a leading `/`
to anchor at the source root, and `!pattern` to re-include (the last match wins,
so `"!*.jsonl"` brings raw transcripts back). Unlike in a `.gitignore`, letter case
does not matter, and `[ab]` and `\` are ordinary characters. Run with `--verbose` to see every
skipped file and the pattern that skipped it.

### Protected files

Some names are **protected** and can never be archived, whatever `exclude`
says. They are applied after your patterns and cannot be negated — a `!` pattern
that tries to re-include one is a config error, e.g.
`archive.exclude: "!*.pem" cannot re-include a protected file (protected files can't be re-included; see README: protected files)`.
There is no switch to override this; open an issue if you have a real use case.
Protected files are listed as `protected` in the verbose output so you can tell
them apart from ordinary excludes.

These protections apply to `vefkit archive` only. `vefkit scan` reads these names
too, so a folder holding a `.env` or a private key cannot report clean. Its folder
walk skips only the noise group (dependencies, build output, media, archives).

The protected patterns are:

- any entry named `.git` — a folder *or* a worktree/submodule gitfile
- any entry named `.ssh` — a folder *or* a file
- `.env` and `.env.*`, except `.env.example`
- `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.keystore`
- `id_rsa*`, `id_ed25519*`
- `.npmrc`, `.netrc`
- `.credentials.json`, the Claude Code login
- `auth.json` inside a `.codex` folder, the Codex login, also when the source is
  the `.codex` folder itself. An `auth.json` anywhere else is archived, so a
  `CODEX_HOME` with another name needs its own `exclude` line

A source whose path contains a `.git` or `.ssh` folder **at any depth** is a
config error: `~/.ssh/keys` and `repo/.git/hooks` are refused as well as a root
named `.git` or `.ssh`. vefkit never walks git internals or SSH metadata as an
archive source, even though those folders are also excluded when they appear
*below* a root. On Windows, `.git.` and `.git ` (trailing dot or space) are
treated as `.git`, both for entries and for source paths.

Ordinary `exclude` patterns are matched literally, so on Linux `notes.` is not
the same name as `notes`; the trailing-dot/space handling applies only to
protected names.

### What gets copied

Copied files are written to the archive as `0644`, so executable bits from a
source script are never committed (`git ls-files --stage` shows `100644`). A
source file that is not readable by group or others is written as `0600`
instead. Directories created by vefkit keep your umask. On Windows, where file
mode bits do not apply, mode handling is skipped.

## The secret scan

Every new or changed file is scanned **before it is copied**. If anything is
found, nothing is copied, nothing is committed, and you get the file, the line
and the kind of secret, with the value redacted. File and folder names are
checked with the same rules, because a name is committed too; a name that
holds a secret blocks the run and is shown masked:

```text
✗ Secret scan blocked the commit: 1 finding in 1 file.
  /Users/you/Documents/notes/deploy.md
    line 14: GitHub token [github-token]  ghp_******** (40 chars)
    rotate GitHub token: https://github.com/settings/tokens

  Nothing was copied or committed. To fix it:
    - remove or rotate the secret in the source file, or
    - add the file to "archive.exclude" in your config, or
    - to archive it anyway, add the file to "archive.allowSecrets", or
    - if it is a false positive, put "vefkit-allow" on that line or "vefkit-allow-next-line" on the line above.
  In either list, write the file like this:
    "/deploy.md"
```

A finding shows the file and line (or `name:` for a secret in a file or folder
name), the rule and its description, the rotation link when one is known, and a
redacted preview: **at most the rule's fixed public prefix** (such as `ghp_`,
`AKIA`, `sk-ant-`, `sk-or-v1-`, `r8_`, `SG.` or
`https://hooks.slack.com/`), followed by `******** (N chars)`. Generic
rules — private key blocks, AWS secret access keys, Discord webhook tokens,
Telegram bot tokens, passwords in `curl` commands, `Authorization: Bearer`
headers, passwords inside URLs, hard-coded secret assignments (quoted or as `KEY=value`)
and custom rules — have no public prefix, so their preview is only `******** (N chars)`.

A finding never shows any other part of a secret: no head, tail or middle of
the value; no unmasked secret in a file or folder name (including finding paths
and mirror-removal lines); and no secret echoed by a config, git or CLI error,
including `git push` output (those messages are masked before they are printed
with built-in and configured custom rules). This applies to text, JSON and SARIF
output, in normal, `--verbose` and `--dry-run` runs alike.

Detected: private key blocks, AWS access keys, AWS secret access keys, GitHub tokens, Anthropic and
OpenAI keys, Google API keys, Slack tokens and webhooks, Discord webhook URLs, Stripe live keys, webhook signing secrets (`whsec_`), npm
tokens, PyPI API tokens, crates.io API tokens, Doppler tokens, RubyGems.org API keys, Cloudflare API tokens and Origin CA keys, Twilio API key SIDs, Telegram bot tokens, OpenRouter keys, Replicate tokens, Hugging Face tokens, SendGrid keys, Groq API keys, JWTs, passwords inside
URLs, passwords in `curl -u user:password` commands, `Authorization: Bearer`
headers, GitLab tokens (access, deploy, runner, job, trigger, feed, agent and the other documented prefixes), Grafana service account and Cloud access policy tokens, DigitalOcean tokens, Sentry auth tokens, age secret keys, Azure Storage account keys in connection strings, Supabase secret keys, Shopify access tokens, HashiCorp Vault tokens, Tailscale keys, Notion tokens, and hard-coded
`api_key = "…"` and `DB_PASSWORD=…` style assignments. Obvious placeholders (`your_api_key`,
`<token>`, `xxxx…`) and closed private key blocks without a key in them are ignored, and so are vendor sample keys such as
`AKIAIOSFODNN7EXAMPLE` (see [Allow patterns](#allow-patterns-and-the-sample-filter)). So are values of such assignments that point
at a secret instead of being one: a file path, a URL without credentials, a
`${VAR}` reference or an upper-case variable name such as `ANTHROPIC_API_KEY`.
The assignment rule reads at most 64 characters of a key name on each side of
the keyword (`api_key`, `secret`, `token`, `password`, `private_key`), which
keeps it fast on very long lines: a single unbroken name with more than that
around the keyword is not matched. A `.` or `-` in the name starts the count again.

Two rules read what is typed into a shell, which is where a session transcript
keeps most of its secrets: `command-password` finds a password given as an
argument to `sshpass -p`, `docker login -p`/`--password`, `redis-cli -a`,
`--password` of `mysql`, `mysqldump`, `mariadb` and `wget`, `-pPASSWORD` of
the three MySQL clients, `kubectl --from-literal` for a name that contains
`password`, `secret`, `token` or `api_key`, and `aws configure set
aws_secret_access_key`. It also finds one that is piped in:
`echo '…' | sudo -S`, or into a command with `--password-stdin` or
`--with-token`. `gh secret set NAME --body …` and a `.netrc` line in a script
(`machine … login … password …`) count as well, and so do `WITH PASSWORD '…'` and
`IDENTIFIED BY '…'` in SQL. `api-key-header`
finds the value of an `X-API-Key` header. A shell variable (`-p "$PASSWORD"`)
and `--password-stdin` by itself are not findings. For the short flags (`-p` of the MySQL
clients, `-a` of `redis-cli`) the name has to be the command itself: at the
start of a line, after `;`, `|`, `&`, a quote, `run:` or `RUN`, with `sudo`,
`env`, a path or `docker exec` in front. A container called `mysql` in
`docker run --name mysql -p3306:3306` or a file called `mysql.c` is not one.

`generic-secret` leaves out a value that only points at a secret: under a name
that ends in `name`, `header`, `label`, `field`, `param`, `path`, `file`, `env`,
`var`, `ref`, `type`, `prefix`, `attr`, `policy`, `audience`, `action`, `button` or `tag`, a value made of
plain words joined by `-`, `_`, `/`, `.` or `:`, or written as one (`MasterPasswordField`)
(`SECRET_KEY_HEADER = "x-secret-key-name"`, `secret_name = "prod/db/primary"`). The
same holds for the `existingSecret` of a Helm chart.
A value with a digit, or the same value under another name, is still reported.
It also leaves out a value without digits that repeats its name
(`changePassword: "label.change-password"`, `refresh_token: "test-refresh-token"`),
a sentence in a script written without spaces (a Japanese or Thai translation of
"wrong password"), and the name of a resource or a digest (`arn:…`, `urn:…`,
`op://…`, `sha256:…`, `example.com/rac/ssh-token`), a template with named
fields (`session:{user_id}:token`), a list of names in capitals
(`DB_PASSWORD,API_TOKEN`) and what a command prints (`$(</run/secrets/db)`).
A value that a tool encrypted so that it can be committed is not a finding for these
rules either: SOPS and hiera-eyaml (`ENC[…]`), Jasypt (`ENC(…)`), Spring Cloud Config
(`{cipher}…`), dotenvx (`encrypted:…`) and Sealed Secrets.
`aws-access-key` leaves out the key ID in a presigned S3 link
(`X-Amz-Credential=…`): every such link carries it, and the ID alone gives no
access. The link itself works until it expires.
`url-credentials` leaves out the bare word `password` (`user:password@host`), a
variable of the code around it (`{user}:{config.password}@`) and a user name that
is its own password on this computer (`postgres:postgres@localhost`).

`config-secret` finds a value without quotes in YAML, INI or a properties file
(`password: …`, `client_secret = …`). The value needs 16 characters, a letter and a
digit, and words with a number are not one. Under a name that ends in `password`,
`passwd` or `passphrase` 12 characters are enough, with quotes or without.

`named-secret` finds a value that stands apart from its name: `name: DB_PASSWORD`
with `value: …` next to it or on the line below (a Kubernetes manifest, the
environment of a container), `<add key="ApiKey" value="…"/>`, `<password>…</password>`,
`<string name="api_key">…</string>` and the default in `${DB_PASSWORD:-…}`. The value
needs 12 characters, with a letter and a digit. The hidden fields of a web form (`authenticity_token`) are not findings.

`connection-password` finds `Password=…`, `Pwd=…` and `SharedAccessKey=…` in a
connection string (`Server=…;User Id=sa;Password=…;`), 8 characters or more, with a
letter and a digit.

`env-secret` finds a value without quotes, as in a `.env` file, an `export`,
`setenv DB_PASSWORD …`, `set -gx DB_PASSWORD …`, `ENV DB_PASSWORD …` or
`docker run -e DB_PASSWORD=…`. The name is in capitals and ends in `_KEY`,
`APIKEY`, `SECRET`, `TOKEN`, `PASSWORD`, `PASSWD`, `PASSPHRASE` or `_PWD`, where
an ending such as `_PROD`, `_OLD`, `_BASE` or `_2` may follow. The value has 12
characters or more, with a letter and a digit. Not findings: `$OTHER_VAR`, a
path, a URL, a function call, an example (`abc123…`, `whsec_…` cut short with
`...`), words joined with a number (`node-modules-v2`), and names that say the
value is public or only an identifier (`VAPID_PUBLIC_KEY`, `CACHE_KEY`). A
password made only of letters, or of words and a number, is therefore missed.

`url-query-secret` finds a credential in the query string of an `http(s)` or JDBC URL
(`?api_key=…`, `access_token`, `auth_token`, `client_secret`, `token`,
`secret`, `password`), 16 characters or more. The download link that Firebase makes
for a file (`?alt=media&token=…`) is not one. Other parameter names
(`page_token`, `code_challenge`, `state`) are not read. `bearer-token` also
reads the `Token` scheme (`Authorization: Token …`).

`basic-auth-header` finds an `Authorization: Basic` value, but only when it is
valid base64 that decodes to printable `user:password` text with a password of
four characters or more. The decoded text is never printed. The pairs that
documentation uses (`user:password`, `username:password` and the `Aladdin`
example of RFC 7617) and placeholder passwords are not findings.

Text inside a JSON string is read without its escapes as well, at any depth:
`\"password\": \"…\"` in a transcript line or on a page made from a session is the
same finding as `"password": "…"`, and `\n` counts as a line break. The finding
is on the line of the file.

Base64 is looked into too, because a secret pasted as `echo … | base64` or a
Kubernetes `Secret` does not show its plain text. A run of 24 or more base64
characters (standard or URL-safe alphabet, with or without `=` padding) is
decoded, and the decoded text is scanned with the same rules. The finding stays
on the line of the original value, and its description ends with
`(inside base64)`. `archive.decodeDepth` sets how many levels are opened: `1` by
default (one value decoded once), up to `3` for base64 inside base64, `0` to
switch it off. Not decoded: the payload of a `data:image/…`, `data:audio/…` or
`data:video/…` URL (a screenshot is a file, not text), and any value that does
not decode to UTF-8 text without control characters (an image, a hash, an
archive). Base64 that `base64` wrapped over several lines (full lines of 76
or 64 characters and a shorter last one, also with CRLF) is joined before
decoding, so a token that crosses a line break is found; the finding is
reported on the first line of the block. The built-in sample filter and
`allowPatterns` apply to decoded text as well. One file may produce at most
8 MiB of decoded bytes over all its values and levels; the rest of the file is
scanned as plain text only, and the file is listed as not fully checked (`scan`
and `archive` never print "clean" for it). Size counts even when the value
turns out to be binary, so a large blob cannot slow a run.

Claude Code saves "Don't ask again" approvals as command strings in
`.claude/settings.local.json` and `.claude/settings.json`. `vefkit archive`
checks each `permissions.allow` entry on its own: a command that embeds a
credential is reported by its key path (for example `permissions.allow[0]`),
with the credential redacted. The approved command is never printed and the
settings files are only read, never rewritten. Only settings files the plan
would copy are checked (an `archive.exclude` rule keeps them out), a value
already reported by another rule is not reported twice, and the check honours
`secrets.disabledRules` (`"claude-permission-allow"`) and
`secrets.allowPatterns`.

When you cannot edit the file (generated exports, vendor docs full of example
tokens), list it in `archive.allowSecrets`, with the same pattern syntax as
`exclude`, relative to the source folder:

```json
{ "archive": { "allowSecrets": ["vendor-docs/**", "fixtures/fake-keys.md"] } }
```

Matching files are copied **without being scanned**, so keep the list narrow.
Every run prints which files skipped the scan.

10,000 notes of about 4 KB are scanned in about 2 seconds on an Apple M4 Pro. The full
table, and how to measure it on your machine, is in [docs/performance.md](docs/performance.md).

Gzip files (`.gz`), and zstd files (`.zst`) with Node 22.15 or later, are unpacked
in memory and scanned like text. The unpacked
output is capped at `archive.maxFileSize` (10 MB by default), which is also the
limit against gzip bombs. Only one level is unpacked: a gzip inside a gzip is
treated as a binary file. Of a gzip file that is corrupt or larger than the cap,
the part that could be unpacked is scanned. Such a file, and any binary file, is
still archived, but the run lists it as archived without a full secret scan. In a
binary file only the readable bytes are checked: a token stored as plain text in
it still blocks the run, but compressed or encoded content is not opened. If such
a file may contain credentials, add it to `archive.exclude`.

A tar archive, as it is (`.tar`) or in a gzip (`.tar.gz`, `.tgz`), is read file by
file, and a finding names the file inside: `in/notes.md line 3`. It is recognised
by its content, not by its name. File names, records and anything that is not
part of a file are checked too. An archive that is cut off or damaged, holds a
sparse file, more than 50,000 entries or another archive is listed as not fully checked.

ZIP containers are opened in memory the same way: `.docx`, `.xlsx`, `.pptx`,
`.odt`, `.epub` and plain `.zip` (`*.zip` is excluded by default, so it is
scanned only when you name it or re-include it). A finding names the file
inside, for example `word/document.xml line 2`. The size cap is for all of its
entries together, and at most 10,000 entries are read. A container that is encrypted, corrupt,
over a limit, in ZIP64 format or packed with another method than Deflate, and
one with another archive inside, is listed as not fully checked. In Word,
PowerPoint and Excel files the text of each paragraph or cell is put together
first, so a token with half of it in bold is found too.

Text is read as UTF-8, with or without a BOM, or as UTF-16 when the file starts
with a BOM. `\r\n`, `\n` and a lone `\r` give the same findings and line
numbers. A file in another encoding (Latin-1, for example) is listed with the
reason `not text`: its readable bytes are still checked, but it does not count
as scanned. Paths in every report use `/`, on Windows too.

Each line is also checked with invisible characters removed and with JSON, URL,
HTML and e-mail (`=3D`) escapes decoded once, so a token in a JSON string or a
link is still found. The codes for terminal colors are removed too. A token that a terminal or an editor broke over up to four lines is put
together again and reported on its first line; this covers formats with a fixed
prefix, not passwords or `api_key = "…"` assignments.

This is a safety net, not a guarantee. It catches known token formats; it cannot
know that a random-looking string in prose is your password. For repos that
matter, also turn on your git host's push protection
(see [Keep your archive private](#keep-your-archive-private)).
[docs/threat-model.md](docs/threat-model.md) lists what the scan handles, with
the code and test for each, and what it does not.

### Custom rules and disabled rules

Teams have their own token formats, and sometimes one built-in rule is too
noisy for a set of files. A top-level `secrets` section in `vefkit.config.json`
covers both:

```json
{
  "secrets": {
    "disabledRules": ["jwt"],
    "allowPatterns": ["^SEALED\\["],
    "rules": [
      { "id": "acme-key", "description": "ACME internal key", "pattern": "\\bacme_[a-z0-9]{32}\\b" }
    ]
  }
}
```

- `disabledRules` lists built-in rule ids to switch off (`vefkit rules` prints
  them). An unknown id is a config error that lists the valid ids.
- `rules` adds your own. `id` is kebab-case and must not be the id of a
  built-in rule. `pattern` is a JavaScript regular expression source; in JSON
  every backslash is written twice. `flags` is optional and can only be `"i"`.
- A pattern that does not compile, or that matches the empty string, is a
  config error (exit code `2`) that names the rule.
- Custom findings print like built-in ones, with a redacted preview, and block
  the commit the same way.
- When rules are disabled, every run prints one line, for example
  `! secret rules disabled: jwt`, so a weakened scan stays visible. In
  `--format json` output the same ids are in `disabledRules`.

`vefkit archive` and `vefkit index` read the section from their config.
`vefkit scan` reads no config by default; pass `--config <path>` to scan with
the same rules. Patterns run on every line of every scanned file: keep them
anchored and simple, because a slow expression slows the whole run.

### Allow patterns and the sample filter

Two things drop a finding by its value, and both are counted:

- `allowPatterns` is a list of regular expressions (JavaScript source, no
  flags, at most 200 characters each). A finding whose value matches one is
  dropped. The value is the secret itself: the whole token for a token format,
  the quoted value for `api_key = "…"` style rules, and it is cut to its first
  512 characters before the match. In the example above, `^SEALED\[` lets
  the `SEALED[…]` values of a team's own encryption tool through; the formats of
  SOPS and similar tools are known already. A pattern that does not
  compile, that is too long or that matches the empty string is a config error
  (exit code `2`) that names the entry. Keep patterns anchored and simple: a wide
  one such as `.` hides every secret in the run, and the length limits bound
  the work but do not make a nested quantifier such as `(a+)+$` safe.
- The built-in sample filter drops a token that is clearly a documentation
  sample: a value of a token format that contains `EXAMPLE`, `PLACEHOLDER`,
  `YOUR_` or `YOUR-` in upper case (`AKIAIOSFODNN7EXAMPLE`), or eight `x`
  or `X` in a row. It is on for every run, is not configurable and also applies to your
  own `secrets.rules`, so keep those narrow. Values of
  `api_key = "…"` style rules already skipped the usual placeholders
  (`your_api_key`, `<token>`, `${VAR}`, `changeme`); that did not change.
  A key that only looks like a sample, such as one with its last character
  changed, is still a finding.

`vefkit scan` and `vefkit archive` print how many findings were let through,
for example `2 findings let through by the built-in sample filter or
secrets.allowPatterns`, and the JSON documents carry the count as `suppressed`.
The line is printed every run when `allowPatterns` is set.

### Scan any folder

The same rules run on their own, with no config file and no git repo:

```bash
npx @vefkhq/vefkit scan .    # the current folder, without installing
vefkit scan notes/ deploy.md       # folders and single files
vefkit scan . --exclude "vendor/"  # can be repeated
vefkit scan . --gitignore          # also skip what .gitignore ignores
pbpaste | vefkit scan -            # standard input, reported as (stdin)
vefkit scan --staged               # what git commit is about to record
```

```text
✗ Secret scan: 1 finding in 1 file. 2 files scanned, 1 skipped.
  notes/deploy.md
    line 2: GitHub token [github-token]  ghp_******** (40 chars)
    excluded: 1 by .env
```

Nothing is written. Folders are walked with the noise excludes (`.git/`,
`node_modules/`, build output, media, archives), so `.env` files, key files and
raw `.jsonl` transcripts are scanned too. Add `--as-archive` to skip them the way
`archive` does, for a preview of what archive would block. The summary says how
many files were skipped and why. Symlinks are never followed. Binary files and files that
cannot be read are counted as skipped, not as scanned; a token stored as plain
text in a binary file is still reported. A file that is not valid UTF-8 is
counted the same way, with the reason `not text`. Gzip, zstd (with Node 22.15 or
later) and ZIP files (`.docx`, `.xlsx`) are unpacked once and scanned like text. A file over 10 MB, a file or
folder that cannot be read, and a gzip or ZIP that cannot be read in full are
not checked, or only in part, and `scan` lists them by name under "Not checked
for secrets". A run that did not check some file never prints "clean".
`--max-size 2GB` raises the limit, for long transcripts and logs: plain text over
10 MB is read a piece at a time, so it does not fill the memory. The exit code is `1` when
something is found, so it works in scripts.

`vefkit scan` checks `permissions.allow` in the same two Claude settings files
as its own set of scan units. A finding names the entry key path
(`permissions.allow[0]`) instead of printing the approved command or its
credential, and the files are never rewritten. Each finding carries a digest
of the matched value, so `scan --write-baseline` hides only that credential;
`--config` applies `secrets.disabledRules` (`"claude-permission-allow"`) and
`secrets.allowPatterns` to this check too. An explicit `-e .claude/` opts out;
`--as-archive` and `--gitignore` do not hide the check.

`--gitignore` is off by default: a file git would ignore can still hold a live
secret, so the default looks at it. With the flag, each scanned folder's root
`.gitignore` adds its patterns to that folder's excludes and those files are
counted as `ignored by .gitignore` in the skipped summary. Only the root file
is read (not nested or global ignore files), no git command runs and no git
repo is needed. A file passed directly as a path is always scanned even if a
pattern matches it, and an explicit `-e` still wins over a `.gitignore` line.
The patterns use the same matcher as `exclude`: `*`, `**`, `?`, a trailing `/`,
a leading `/` and a leading `!` with last match winning. Character classes and
backslash escapes are not supported: those lines are ignored and listed with
`--verbose`. Protected credential files (`.env`, keys, ...) are always scanned
with the flag too — whether a `.gitignore` line names them directly or ignores
the folder holding them — though git metadata (`.git/`) is never walked and an
explicit `-e` still wins. Only the first 1 MB of `.gitignore` is read; a larger
or unreadable one is not applied and is reported in the output.

### Adopt it in a repo that already has findings

A team that turns `vefkit scan` on in an old repo gets every old finding on day
one. A baseline records them, so only new ones fail from then on:

```bash
vefkit scan . --write-baseline   # writes .vefkit-baseline.json, exits 0
vefkit scan .                    # reads it: only findings not in it, exits 1 if any
```

```text
✓ Secret scan: clean. 42 files scanned, 3 skipped.
  2 findings suppressed by baseline .vefkit-baseline.json.
  Resolved, no longer found (1):
    notes/old.md  [github-token]
  Run vefkit scan --write-baseline to rewrite the baseline without them.
```

The file lists, sorted, a fingerprint, the rule id and the path of each finding.
The fingerprint is a SHA-256 of rule id, path and the matched text, so a finding
that moves to another line stays suppressed and a changed secret is new. No
secret value, preview or line number is stored, and writing the baseline twice
gives the same bytes. Commit it. `scan` reads `.vefkit-baseline.json` in the
folder it runs from when it exists; `--baseline <path>` reads another file (and
fails if it is missing or not a baseline) and `--no-baseline` ignores it.
`--write-baseline` writes every current finding. Entries for files that run did
not check (outside the paths given, excluded, skipped) are kept, so a partial
run never drops them. The same secret repeated in one file is one entry. Entries
for files that were not checked are never listed as resolved. With `--format json` the document
gains `"baseline": { "file", "suppressed", "resolved" }`.

**A baseline hides real secrets.** Everything in it is still in the repository
until someone rotates it. Treat the baseline as a to-do list, not as approval,
and rotate the credentials it lists. A short or guessable secret can be
confirmed by someone who already knows the rule and the path, so keep the file
as private as the repository.

### Block secrets at commit time

The same rules can stop a commit. With the [pre-commit](https://pre-commit.com)
framework, add this to `.pre-commit-config.yaml`:

```yaml
repos:
  - repo: https://github.com/VefkHQ/vefkit
    rev: v0.2.1
    hooks:
      - id: vefkit-scan
```

The hook receives the staged file names, so it scans only what the commit
touches, not the whole tree. Without the framework, a plain git hook in
`.git/hooks/pre-commit` does the same (make it executable):

```sh
#!/bin/sh
vefkit scan --staged
```

`--staged` reads the staged content, not the files on disk, so a secret that
was staged and then removed only from the file is still found. It covers the
whole repo from any subfolder, skips deleted files, and also checks files in
folders a normal scan leaves out, such as `dist/`; `--exclude` still applies.
Staged symlinks and submodules are counted as skipped.

The hook exits `1` when it finds a secret, which stops the commit. The
framework passes only files that exist in the commit, so deleted paths are not
scanned.

To report a vulnerability in vefkit itself, see [SECURITY.md](SECURITY.md).

### Run it in GitHub Actions

This repository is also an action. A finding fails the step and is shown on its
file and line in the pull request, with the value redacted:

```yaml
name: vefkit
on: [push, pull_request]

permissions:
  contents: read

jobs:
  scan:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - uses: VefkHQ/vefkit@v0.2.1
      - uses: VefkHQ/vefkit@v0.2.1
        with:
          command: lint            # CLAUDE.md, AGENTS.md, skills and .mcp.json
```

| Input | Default | |
| --- | --- | --- |
| `command` | `scan` | `scan` or `lint` |
| `path` | `.` | files or folders, one per line |
| `args` | | more options of that command, one per line, such as `--exclude=docs/` |
| `version` | the release the action belongs to | an exact npm version, or `latest` |

The action installs vefkit from npm outside your checkout and needs Node 20 or
newer on the runner, which GitHub-hosted runners have. It needs no token. It
checks the files of the checked-out commit, not the git history. For a repo
that already has findings, commit a [baseline](#adopt-it-in-a-repo-that-already-has-findings) first.

## Keep your archive private

Prompts, client names and file paths are sensitive even when no token is in
them, and [the secret scan](#the-secret-scan) does not look for those.

- Create the remote as a **private** repository, and [check its visibility](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/managing-repository-settings/setting-repository-visibility) before the first `--push`.
- Turn on your host's push protection as a second net. On GitHub, private repositories need [a paid plan with Secret Protection](https://docs.github.com/en/get-started/learning-about-github/about-github-advanced-security) for [push protection](https://docs.github.com/en/code-security/concepts/secret-security/push-protection).
- Use [two-factor authentication](https://docs.github.com/en/authentication/securing-your-account-with-two-factor-authentication-2fa/configuring-two-factor-authentication) on the account that owns the archive.
- Keep `archive.allowSecrets` short: files listed there are copied without a scan.
- Archive only what you would be comfortable keeping: session exports can contain other people's names and emails.
- If a secret was pushed anyway, rotate it first, then [clean the history](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository). Deleting the file in a new commit is not enough.

## Lint agent files

`vefkit lint` checks the files that steer coding agents and reports file, line,
rule and message. It writes nothing unless you pass `--fix`, and needs no
config or git repo.

```sh
vefkit lint                 # the current folder
vefkit lint packages/api    # one folder
vefkit lint --format json   # one JSON document for scripts and CI
```

It reads `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md` and `GEMINI.md` at any
depth, GitHub Copilot's `.github/copilot-instructions.md` and
`.github/instructions/**/*.instructions.md`, every `SKILL.md`, every `.mcp.json` and `.cursor/mcp.json`, and below a `.claude` folder `settings.json`,
`settings.local.json` and Markdown files. In a Claude Code plugin (a folder with
`.claude-plugin/plugin.json`) it also reads `hooks/hooks.json`. Folders are walked with the noise
excludes (`.git`, `node_modules`, build output). Symlinks are never followed.
A file over 1 MB is skipped and listed. A folder with none of these files
prints `Nothing to lint` and exits `0`.

```text
CLAUDE.md
  12:1  error    GitHub token [github-token] ghp_******** (40 chars); remove it from the file and rotate it  memory/no-secrets
✗ Lint: 1 error, 0 warnings in 1 of 4 files.
```

Every rule names the vendor document or specification it enforces and the day
it was last compared with it. `vefkit lint --explain <rule>` prints both with
the reason for the rule, and `vefkit rules --lint` lists them all. A rule with
no such document behind it is advisory: it is `off` until you give it a
severity under `lint.rules`.

```text
$ vefkit lint --explain skill/name-mismatch
skill/name-mismatch
  The skill name must be kebab-case and equal to its folder name

  Why:      The specification limits a name to lowercase letters, digits and single hyphens, at most 64 characters, and requires it to equal the folder name.
  Default:  error
  Files:    skill
  Source:   https://agentskills.io/specification
  Checked:  2026-12-22
```

| Rule | Default | Checks | `--fix` |
| --- | --- | --- | --- |
| `no-secrets` | error | A credential in a skill, `.mcp.json`, settings or `.claude` Markdown file, found with the same rules as `vefkit archive`. The value is never printed. | |
| `memory/broken-reference` | error | An `@path` import or a relative Markdown link in `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md` or `GEMINI.md` points to a file that does not exist. Copilot documents no imports, so its files are not checked for them. | |
| `memory/import-depth` | warning | An `@import` starts a chain more than four hops deep (a file that imports a file that imports …). Claude Code stops at four, so the files past that are not loaded. | |
| `memory/too-long` | warning | The file has more lines than `maxLines` (default 400). | |
| `memory/agents-too-large` | warning | An `AGENTS.md` is larger than `maxBytes` (default 32768, Codex's `project_doc_max_bytes`). | |
| `memory/no-secrets` | error | A credential in a memory file, `GEMINI.md` or a Copilot instruction file, which sessions load. | |
| `memory/duplicate-heading` | off | The same heading appears twice at one level of the same section. | |
| `memory/dead-command` | warning | A command such as `npm run build` names a script that the nearest `package.json` does not have. | |
| `skill/frontmatter` | error | `SKILL.md` has no frontmatter, the frontmatter cannot be read, `name` or `description` is missing or empty, `name` uses a reserved word (`anthropic`, `claude`), `name` or `description` contains XML tags, the description is over 1,024 characters, or `compatibility` is over 500. | |
| `skill/listing-truncated` | warning | The combined `description` and `when_to_use` text is over 1,536 characters, the limit where Claude Code truncates it in the skill listing. Skills without `when_to_use` are not reported. | |
| `skill/misspelled-field` | warning | A frontmatter field is at most two characters away from a known one, such as `allowed_tools` for `allowed-tools` or `user-invokable` for `user-invocable`. Claude Code ignores an unknown field without an error. Fields that are not close to a known one are left alone. | |
| `skill/name-mismatch` | error | The skill `name` is not kebab-case (lowercase letters, digits, single hyphens, at most 64 characters) or differs from its folder name. | yes |
| `skill/vague-description` | warning | The description is under 40 characters (`minLength`) or never says when to use the skill. | |
| `skill/broken-link` | error | A relative link, or a bundled file named in inline code (`scripts/…`, `references/…`, `assets/…`), does not exist. A bundled file is also looked up in the folders above the skill, up to the linted one. `${CLAUDE_SKILL_DIR}/…` is the skill folder; a path that starts with another variable is not checked. | |
| `skill/too-long` | warning | The body after the frontmatter has more lines than `maxLines` (default 500). | |
| `skill/frontmatter-whitespace` | off | Trailing whitespace on a frontmatter line, or no newline at the end of `SKILL.md`. | yes |
| `agent/frontmatter` | error | A subagent in `.claude/agents/`: the frontmatter cannot be read, `name` or `description` is missing or empty, the `name` is one Claude Code skips (starts with `-`, contains `:`, over 256 characters), `tools` or `disallowedTools` is not text or a list, or `permissionMode` is not a documented mode. Only a warning: a misspelled optional field, such as `max_turns` for `maxTurns`, a misspelled tool or model, and a value of `memory`, `effort`, `isolation` or `color` that is not documented. | |
| `mcp/invalid-json` | error | `.mcp.json` does not parse; the finding carries the line and column of the first error. | |
| `mcp/schema` | error | A server has neither `command` nor `url`, a `url` without `type`, an unknown `type`, a field of the wrong type (`command`, `args`, `env`, `url`, `headers`, `timeout`), or a `timeout` under 1,000 ms. | |
| `mcp/hard-coded-secret` | error | A string in `.mcp.json` (`env`, `headers`, `args` or anywhere else) matches a secret rule. The message names the field and suggests `${VAR}`; the value is never printed. | |
| `mcp/command-not-found` | warning | A server `command` is not on `PATH`, or a relative command path does not exist. `npx`, `uvx`, `docker` and values with `${VAR}` are not checked. | |
| `mcp/insecure-url` | warning | A server `url` uses `http://` or `ws://` for a host other than `localhost`, `127.x.x.x`, `[::1]` or `*.localhost`. | |
| `mcp/deprecated-transport` | warning | A server has `"type": "sse"`. Claude Code documents the SSE transport as deprecated; use `"type": "http"` where the server offers it. | |
| `mcp/duplicate-server` | warning | A server name appears twice under `mcpServers`: only the last entry is used. | yes |
| `mcp/unpinned-package` | warning | A server is started with `npx`, `pnpx`, `pnpm dlx`, `yarn dlx`, `bunx`, `bun x`, `uvx`, `uv tool run` or `pipx run` and a package without an exact version (`pkg`, `pkg@latest`, `pkg@^1`). Pin it: `pkg@1.2.3`, or `pkg==1.2.3` for `uvx`, `uv tool run` and `pipx run`. Paths, URLs and git references are not checked. | |
| `mcp/broad-root` | warning | A filesystem MCP server is given `/`, `~`, `$HOME`, `${HOME}`, `%USERPROFILE%`, a drive root (`C:\`), or a user home directory (`/Users/<name>`, `/home/<name>`, `C:\Users\<name>`), including via Docker `--mount`/`-v`. Pass one project folder instead. | |
| `settings/invalid-json` | error | `.claude/settings.json` or `settings.local.json` does not parse, for example after a comment or a trailing comma. Claude Code then skips the whole file, with its `deny` rules and hooks. | |
| `settings/schema` | error | A field of the settings file has the wrong type: `"deny": "Read(.env)"` instead of a list, `"cleanupPeriodDays": "30"` instead of a number. Checked are `permissions` with its lists and about twenty common fields; an unknown field is not reported. | |
| `settings/hook-schema` | error | In the `hooks` of `.claude/settings.json` or `settings.local.json`: a misspelled event name or hook type, a missing required field, or a wrong type (the groups, `matcher`, `hooks`, `type`, the required fields, `args`, `timeout`). A name that is not close to a documented one is only a warning. | |
| `settings/hook-matcher-ignored` | warning | A hook group has a `matcher` on an event without matcher support (`Stop`, `UserPromptSubmit`, `PostToolBatch`, `TaskCreated`, `TaskCompleted`, `TeammateIdle`, `WorktreeCreate`, `WorktreeRemove`, `MessageDisplay`, `CwdChanged`). Claude Code ignores it and runs the hook every time. `""` and `"*"` are not reported. | |
| `settings/hook-command-not-found` | warning | A hook `command` that is a relative path, or starts with `$CLAUDE_PROJECT_DIR`, does not exist in the project. | |
| `settings/ignored-permission` | warning | `permissions.defaultMode` is not a documented mode, or is `auto` or `bypassPermissions` in `.claude/settings.json` or `settings.local.json` of a project, where Claude Code ignores it. Also an `allow`, `ask` or `deny` entry that Claude Code skips or never matches, such as `Write(secrets/**)` in `deny`. | |
| `settings/broad-permission` | warning | An `allow` entry in a project's `.claude/settings.json` covers every shell command (`Bash`, `Bash(*)`, `PowerShell`), or reads or edits `~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.config/gh` or the whole home folder. | |
| `security/invisible-unicode` | error | Zero-width characters, bidirectional controls and Unicode tag characters (U+200B–U+200F, U+202A–U+202E, U+2060–U+2064, U+2066–U+2069, U+E0000–U+E007F) in any agent file, also as `\u200b` escapes in JSON. The finding names the code point and column. | |
| `security/pipe-to-shell` | error | Download-and-run in one step (`curl … \| sh`, `wget … \| bash`, `curl … \| tee file \| sh`, `bash <(curl …)`, `iex (irm …)`) in a hook command, an MCP `command`/`args`, or the text of a Markdown agent file. | |
| `security/risky-env` | warning | An `env` entry in `.mcp.json` or settings that makes programs load extra code: `LD_PRELOAD`, `LD_AUDIT`, `DYLD_INSERT_LIBRARIES`, `NODE_OPTIONS`, `PYTHONSTARTUP`, `GIT_SSH_COMMAND`, `BASH_ENV`, `PERL5OPT`, `RUBYOPT`. | |
| `security/html-comment-instructions` | warning | An HTML comment in a Markdown agent file that addresses the agent or tells it to act: hidden in the rendered view, readable by an agent. | |
| `security/remote-instructions` | warning | A line that tells the agent to fetch a URL and follow what it finds there. | |

Notes on the memory rules:

- Imports follow the [Claude Code memory docs](https://code.claude.com/docs/en/memory):
  a relative `@path` resolves from the folder of the file that holds it, and
  text in code spans and fenced code blocks is not an import. Only text that
  reads as a file path is checked (it starts with `./` or `../`, or ends in a
  file extension), so `@someone` and `@scope/package` are left alone. Home
  (`@~/…`) and absolute paths are not checked: they differ per machine.
- `memory/too-long` counts lines. The same docs suggest staying under 200
  lines per file; set a stricter limit with
  `"memory/too-long": ["warning", { "maxLines": 200 }]`.
- `memory/dead-command` reads fenced shell blocks and inline code, and knows
  `npm`, `pnpm`, `yarn` and `bun` with `run <script>`, plus `npm test`. A line
  that changes folder or names a workspace (`cd`, `--workspace`, `--filter`,
  `--prefix`) is skipped. Without a readable `package.json` at or above the
  file the rule reports nothing.

Exit codes: `0` no error finding, `1` an error finding, or more warnings than
`--max-warnings <n>` allows, `2` usage or config error.

Notes on the skill rules:

- The limits are those of the [Agent Skills specification](https://agentskills.io/specification)
  and the [skill authoring best practices](https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices),
  checked on 2026-12-22. Claude Code alone treats `name` and `description` as
  optional; a skill that leaves them out cannot be uploaded elsewhere. Switch
  `skill/frontmatter` off if your skills only ever run in Claude Code.
- Frontmatter is read by a small built-in reader, not a YAML library: plain
  and quoted `key: value` lines and block scalars (`|`, `>`) are read, nested
  lists and maps are accepted but not looked into. A line it cannot read is
  reported by `skill/frontmatter` with its line number.
- `skill/vague-description` looks for trigger wording such as "Use when",
  "before", "after" or "asks", or a `when_to_use` field. It is a hint, not a
  judgement of the text. The words are English, so a description written in
  another script (Chinese, Japanese, Cyrillic, Arabic) is only checked for its
  length, where a Chinese, Japanese or Korean character counts as two.

Notes on the subagent rule:

- The fields and the reasons why Claude Code skips a file follow the
  [Claude Code subagents page](https://code.claude.com/docs/en/sub-agents),
  checked on 2026-12-26. `model` is not checked against a list, and an unknown
  field that is not close to a known one is left alone.
- Claude Code treats Markdown without frontmatter in that folder, such as a
  `README.md`, as documentation, so it is not reported. Neither is frontmatter
  that has no subagent field at all.
- When the frontmatter cannot be read, only the first problem is shown.
- Agents of plugins (`agents/` outside a `.claude` folder) are not checked.

Notes on the `.mcp.json` rules:

- The file shape, the server types (`stdio`, `http`, `sse`, `ws`) and the
  `${VAR}` and `${VAR:-default}` expansion follow the
  [Claude Code MCP docs](https://code.claude.com/docs/en/mcp), checked on
  2026-12-22.
- `mcp/command-not-found` describes the machine it runs on. A command that is
  missing in CI can still exist on your laptop, so the rule is a warning;
  switch it off in CI if it only adds noise there.
- The `mcp/` rules also run on Cursor's `.cursor/mcp.json`, with what the
  [Cursor MCP page](https://cursor.com/docs/mcp) says, checked on 2027-01-01: a
  `url` needs no `type`, the variable to write is `${env:NAME}`, `auth` is read
  for hard-coded credentials, and comments are accepted. Server types, `timeout`,
  a relative `command` and `mcp/deprecated-transport` are not checked there,
  because that page does not say what is right.

Notes on the hook rules:

- The event names, the hook types (`command`, `http`, `mcp_tool`, `prompt`,
  `agent`) and their required fields follow the
  [Claude Code hooks reference](https://code.claude.com/docs/en/hooks), checked
  on 2026-12-26. Claude Code adds events often, so a name that is merely unknown
  stays a warning, also when you set the rule to `error`. Other optional fields
  are not checked.
- `settings/hook-command-not-found` never runs a command. It reads the first
  word of a shell line, or the whole `command` when the hook has `args`. A line that needs a shell to understand, a name on `PATH`, an
  absolute path, a PowerShell hook and the settings in your home folder are not
  checked. The message shows the path up to its first space, never the whole
  command, which can hold a credential.
- `settings/ignored-permission` reports only what the
  [permissions page](https://code.claude.com/docs/en/permissions) says has no
  effect, checked on 2026-12-31. A path rule for `Write`, `NotebookEdit`, `Glob`
  or `Grep` is the one to look for in `deny`: it blocks nothing, while
  `Edit(path)` and `Read(path)` do. A misspelled tool name is not reported.
- `settings/broad-permission` does not judge single commands such as
  `Bash(curl *)`, nor `Read` and `Edit` without a path, and it leaves
  `settings.local.json` and the settings in your home folder alone.
- Both name an entry by its place (`permissions.allow[2]`), because its text can
  hold a credential.
- The hook rules also run on `hooks/hooks.json` of a plugin. There
  `settings/hook-command-not-found` looks for the file after
  `${CLAUDE_PLUGIN_ROOT}/`, also behind an interpreter (`node`, `bash`,
  `python3`). Hooks written in `plugin.json`, and hooks in skill or agent
  frontmatter, are not checked.

Notes on the security rules:

- Agent files are an attack surface: a skill or `CLAUDE.md` copied from the
  internet can carry text that a reviewer does not see. These rules look for
  the known shapes of that. They are heuristics. A clean result does not prove
  a file is safe, and a finding is a reason to read the line, not a verdict.
- `security/invisible-unicode` leaves ordinary uses alone: an emoji with a
  variation selector, a zero-width joiner inside an emoji sequence, the tag
  characters of a flag emoji, and joiners between letters of scripts that
  need them (Arabic, Persian, Devanagari and others).
- `security/pipe-to-shell` treats a fenced code block in a Markdown file as
  documentation and reports nothing there, and neither for `curl ... | sh`
  or `curl | sh`, which name no address. In hook commands and `.mcp.json`
  every match is reported, because that text is executed.
- `security/html-comment-instructions` skips comments in code and comments
  that tools write for themselves (`markdownlint`, `prettier-ignore`,
  `vefkit-allow`). Claude Code removes block-level HTML comments from
  `CLAUDE.md` before the model sees it; other tools and a direct file read do
  not, which is why the rule stays on for every Markdown agent file.

### Fix the safe cases

Some findings have exactly one correct repair. `vefkit lint --fix` applies
those and leaves everything else to you:

```sh
vefkit lint --fix --dry-run   # print the changes as a diff, write nothing
vefkit lint --fix             # apply them, then report what is left
```

| Rule | What `--fix` does |
| --- | --- |
| `skill/frontmatter-whitespace` | Removes trailing whitespace from frontmatter lines and adds the missing newline at the end of the file. |
| `skill/name-mismatch` | Rewrites `name` to the folder name, only when the two differ by letter case or `_` against `-`. |
| `mcp/duplicate-server` | Removes the later copy of a server entry, only when both entries are byte-identical. |

- Only files that `vefkit lint` checks are ever written, each in place.
- A file that could not be read as what it is (`mcp/invalid-json`, `settings/invalid-json`, or a
  frontmatter line `skill/frontmatter` cannot read) is not touched.
- Fixes that overlap are applied one per run; the summary says when another
  run would repair more. Once nothing is fixable, `--fix` changes nothing.
- The run ends with `fixed N, remaining M.` and the usual exit code for what
  remains.
- Not fixable, by design: anything that needs judgement, such as a vague
  description or a broken reference. A hard-coded secret is never rewritten:
  remove it yourself and rotate the key.

### Lint configuration

The config file is optional. A `lint` section in `vefkit.config.json` switches
a rule off or changes its severity:

```json
{
  "lint": {
    "rules": {
      "no-secrets": "warning",
      "memory/duplicate-heading": "off",
      "memory/too-long": ["warning", { "maxLines": 200 }]
    }
  }
}
```

A value is `"off"`, `"warning"` or `"error"`. A rule that takes options is
written as `["warning", { "option": 1 }]`. An unknown rule id is a config error
with a `did you mean` hint.

### Lint output

`--format json` prints exactly one JSON document and nothing else:

```json
{
  "version": 1,
  "files": [".mcp.json", "CLAUDE.md"],
  "findings": [
    {
      "file": "CLAUDE.md",
      "line": 12,
      "column": 1,
      "severity": "error",
      "rule": "memory/no-secrets",
      "message": "GitHub token [github-token] ghp_******** (40 chars); remove it from the file and rotate it",
      "fixable": false
    }
  ],
  "skipped": [{ "file": "AGENTS.md", "reason": "larger than 1 MB" }],
  "errors": 1,
  "warnings": 0
}
```

`files` lists every file that was checked, `/`-separated and relative to the
folder `vefkit lint` runs in. `line` and `column` are 1-based. `severity` is
`"error"` or `"warning"`. `fixable` is `true` when the finding has exactly one
correct repair. A `--fix` run reports what is left and adds `"fixed"`, the
number of findings it repaired. `skipped` lists agent files that were found but not read.
`version` changes only when a key is removed or changes meaning.

## JSON output

`vefkit archive --format json` and `vefkit scan --format json` print exactly
one JSON document on stdout and no progress lines, so the output can go
straight into `jq` or a script. Errors stay plain text on stderr, and the exit
codes are the same as in text mode. Previews are redacted: the document never
holds a secret value. An unknown `--format` value is a usage error (exit `2`).

```sh
vefkit archive --dry-run --format json | jq '.status'
```

`vefkit archive --format json`:

```json
{
  "status": "blocked",
  "sources": [
    {
      "from": "/Users/you/Documents/notes",
      "to": "notes",
      "missing": false,
      "added": 2,
      "modified": 1,
      "removed": 0,
      "unchanged": 40,
      "excluded": 3
    }
  ],
  "secrets": [
    {
      "file": "/Users/you/Documents/notes/todo.md",
      "line": 12,
      "rule": "github-token",
      "description": "GitHub token",
      "preview": "ghp_******** (40 chars)",
      "archivePath": "notes/todo.md"
    }
  ],
  "allowed": [],
  "unscanned": [{ "file": "notes/logo.png", "reason": "binary" }],
  "disabledRules": [],
  "suppressed": 0,
  "commit": null,
  "pushed": false
}
```

- `status` is `"committed"`, `"no-changes"`, `"dry-run"` or `"blocked"`.
- `sources` has one entry per configured source, with file counts. `missing`
  is `true` when the source folder does not exist. `keptForEmptySource` is the
  number of archived files that were not deleted because the source folder is
  empty, `keptUncommitted` the number that the next run deletes because Git has no
  copy of them yet. Each visited Markdown
  source also has a [session coverage](#check-session-coverage) object named
  `coverage`. It contains `candidates`, `withReplies`, `promptOnly`,
  `withoutPrompt`, `skipped`, `skipReasons` (counts by reason), `partial`,
  `retained` and `rewritten` (a count of pages). With `"onSecret": "redact"` a
  source with newly masked pages has `redacted`, a list of `{ "file", "rules" }`
  with the number of values per rule, plus `"wasArchived": true` when the
  archive already held the page with a value in it. Skipped conversions count
  under `coverage.skipped` and are excluded from `sources[].excluded`.
- `secrets` lists every finding. `file` is the source file to fix and
  `archivePath` is where it would land in the archive. `line` is 1-based, and
  `0` when the secret is in a file or folder name (the name is masked) or in a
  `permissions.allow` entry; in the latter case `entry` names the key path. For
  a finding in a ZIP container such as a `.docx`, or in a tar archive, `member`
  names the file inside it and `line` is a line of that file.
- `allowed` lists the files that skipped the scan through `archive.allowSecrets`.
- `unscanned` lists files archived without a readable scan, with the reason.
- `commit` is `{ "hash": "…", "message": "…" }` after a commit and `null`
  otherwise. `pushed` is `true` after a successful `--push`.

`vefkit scan --format json`:

```json
{
  "status": "findings",
  "scanned": 42,
  "skipped": 3,
  "secrets": [
    {
      "file": "notes/todo.md",
      "line": 12,
      "rule": "github-token",
      "description": "GitHub token",
      "preview": "ghp_******** (40 chars)"
    }
  ],
  "unscanned": [{ "file": "backup.gz", "reason": "gzip file not fully checked: larger than the size limit once unpacked" }],
  "notices": [],
  "disabledRules": [],
  "suppressed": 0
}
```

- `status` is `"clean"`, `"findings"`, or `"unchecked"` when nothing was found
  but some files could not be checked (listed in `unscanned`).
- `scanned` and `skipped` are file counts.
- `notices` holds messages about a `.gitignore` that could not be applied.
- `disabledRules`, in both documents, lists the built-in secret rules that the
  config switched off (see [Custom rules and disabled rules](#custom-rules-and-disabled-rules)).

- `suppressed`, in both documents, is the number of findings dropped by the
  built-in sample filter or `secrets.allowPatterns`. For `archive` it counts
  the final scan of the files that would be committed.

Keys are only added in a minor release; removing or renaming one is a breaking
change. For the lint document see [Lint output](#lint-output).

## SARIF output

`--format sarif` on `vefkit scan`, `vefkit archive` and `vefkit lint` prints
one [SARIF 2.1.0](https://docs.oasis-open.org/sarif/sarif/v2.1.0/sarif-v2.1.0.html)
document, the format that GitHub code scanning and most CI dashboards read.

```sh
vefkit scan . --format sarif > vefkit.sarif
```

- `tool.driver.rules` lists every rule of the run: the secret rules (with
  your custom ones) for `scan` and `archive`, the lint rules for `lint`.
- Each finding is one `result` with `ruleId`, a `level` (`error`, or `warning`
  for lint warnings), a message, the file as a relative URI and the line.
- The secret value never appears: the message holds the redacted preview only.
- `partialFingerprints` is derived from the rule, the path and the line, so a
  second upload of the same finding does not open a second alert.
- Exit codes are the same as in text mode: `1` when there are findings.

A workflow that uploads the report to GitHub code scanning with
[`github/codeql-action/upload-sarif`](https://docs.github.com/en/code-security/code-scanning/integrating-with-code-scanning/uploading-a-sarif-file-to-github):

```yaml
name: vefkit
on: [push, pull_request]

permissions:
  contents: read
  security-events: write

jobs:
  scan:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version: 22
      - id: scan
        run: npx --yes @vefkhq/vefkit scan . --format sarif > vefkit.sarif
        continue-on-error: true
      - uses: github/codeql-action/upload-sarif@536ab0cf61cdc964bbc218ac93b5274e7c297b2c # v4
        with:
          sarif_file: vefkit.sarif
          category: vefkit
      - if: steps.scan.outcome == 'failure'
        run: exit 1
```

The output is checked against the SARIF 2.1.0 schema in the test suite. The
upload step itself has not been run against a live repository yet, so treat
the workflow as a starting point. Code scanning is free for public
repositories; a private repository needs
[GitHub Code Security](https://docs.github.com/en/get-started/learning-about-github/about-github-advanced-security).

## Use it as a Claude Code skill

The repo ships a skill that tells the agent to dry run first and to never push
unless you ask. Install it from inside Claude Code:

```
/plugin marketplace add VefkHQ/vefkit
/plugin install vefkit --marketplace VefkHQ/vefkit
```

The skill lives in `skills/vefkit-archive/`. It is not part of the npm package.

## Commands and options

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

vefkit rules [options]
      --format <text|json>  aligned text (default), or JSON with each rule's pattern
                            and rotate link (null if unavailable)
  -h, --help                show this help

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

A mistyped command gets a hint: `vefkit archvie` prints `Did you mean "archive"?`
before the help. A mistyped long option gets one too: `vefkit scan --exlude=x .`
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

## Two machines

An archive is often fed from more than one machine: a laptop and a desktop, or
a laptop and a server that runs agents. Add `--pull` so the second machine
catches up before vefkit plans anything:

```bash
vefkit archive --pull --push
```

Each machine's `vefkit index` keeps the other machine's entries on the page (see
[Browse the whole archive](#browse-the-whole-archive)), so both machines' files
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

## FAQ

**How is this different from `rsync` plus a `git commit` in cron?**
The copy is the same idea. vefkit adds a secret scan that runs before anything
is copied and blocks the whole run on a finding, a fixed list of files it never
copies, and a commit message that says what changed. See
[The secret scan](#the-secret-scan) and [What is never copied](#what-is-never-copied).

**Does it upload anything anywhere?**
No. vefkit has no network code of its own; it only runs `git` in your archive
repo. `--push` runs `git push` and `--pull` runs `git pull --rebase`, and
without those flags nothing leaves the machine. See
[Commands and options](#commands-and-options).

**What happens if a secret is found?**
Nothing is copied or committed, and the exit code is `1`. The report names the
file, the line and the rule, never the value. See
[The secret scan](#the-secret-scan).

**Can I use it with a private repo, GitLab or Gitea?**
Yes. The archive is an ordinary git repo and `--push` is a plain `git push` to
whatever remote you set, with your existing git credentials. Keep that remote
private: see [Keep your archive private](#keep-your-archive-private).

**Why are `.jsonl` transcripts skipped, and how do I include them?**
Raw transcripts hold everything a tool printed, grow git history fast and can
contain secrets the scan misses. To include them anyway, add `"!*.jsonl"` to
`archive.exclude`; to keep them as readable pages instead, see
[Archive Claude Code sessions as Markdown](#archive-claude-code-sessions-as-markdown)
and [Why archive?](#why-archive).

## Roadmap

Wondering whether gitleaks, chezmoi or gitwatch fits better? See
[How vefkit compares](docs/comparison.md).

What shipped is in the [CHANGELOG](CHANGELOG.md); for what is next, see [ROADMAP.md](ROADMAP.md) and the
live [public roadmap board](https://github.com/orgs/VefkHQ/projects/2).

## Contributing

First-time contributors are welcome, and you will get help in the issue thread.

- Start with [#115](https://github.com/VefkHQ/vefkit/issues/115), pick a free
  [`good first issue`](https://github.com/VefkHQ/vefkit/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22+no%3Aassignee),
  or browse the [roadmap board](https://github.com/orgs/VefkHQ/projects/2).
- Short on time? These are
  [small, free and scoped for a first contribution](https://github.com/VefkHQ/vefkit/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22+label%3A%22size%3A+S%22+-label%3Aclaimed).
- Looking for something bigger? These are
  [free and take an afternoon or several days](https://github.com/VefkHQ/vefkit/issues?q=is%3Aissue+is%3Aopen+label%3A%22help+wanted%22+-label%3Aclaimed).
- To claim an issue, comment on it and mention the maintainer; you get assigned.
- The smallest useful change is a new secret rule:
  [Add a secret rule in 15 minutes](CONTRIBUTING.md#add-a-secret-rule-in-15-minutes).
- Setup, commit style and the PR flow are in [CONTRIBUTING.md](CONTRIBUTING.md);
  questions go to [Discussions](https://github.com/VefkHQ/vefkit/discussions).

```bash
npm install
npm test         # type-checks, then runs the node:test suite
npm run coverage # runs the suite and prints the coverage summary
npm run build    # emits dist/
```

## Contributors

Thank you to everyone who has built vefkit.

<a href="https://github.com/VefkHQ/vefkit/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=VefkHQ/vefkit" alt="Avatars of the people who have contributed to vefkit">
</a>

- [@OussamaBouali88](https://github.com/OussamaBouali88): hard excludes and protected files no config can override (#113, #147, #149), `scan --gitignore` (#155), command typo suggestions (#154), seeded property tests for the scanner (#156) and normalised file modes (#90)
- [@viftode4](https://github.com/viftode4): scanning the bytes that are actually committed (#162), scanning inside gzip files (#137), reading `.env`, key files and transcripts in `vefkit scan` (#161) and bounded scan rules (#135)
- [@okanerturan](https://github.com/okanerturan): Claude Code sessions as Markdown with a project index (#169) and the transcript retention guide (#168)
- [@AmmarJamil23](https://github.com/AmmarJamil23): rotation links for findings (#167), the Discord webhook rule (#157) and the PR template and README cleanup (#158, #159)
- [@mydd7](https://github.com/mydd7): UTF-16 and BOM decoding before the secret scan (#76), the skipped-files summary (#66) and unknown config key errors (#62)
- [@Moaz-Khur](https://github.com/Moaz-Khur): the First contribution (#93) and Contributors (#95) sections, the private reporting form and scope in SECURITY.md (#94), and GitHub Actions pinned to commit SHAs (#96)
- [@sapeya-dev](https://github.com/sapeya-dev): Telegram bot token (#75) and Twilio API key SID (#63) secret rules
- [@Divyanshgupta2580](https://github.com/Divyanshgupta2580): the `vefkit-allow-next-line` marker (#46)
- [@2k5shubham](https://github.com/2k5shubham): the public roadmap board link (#45)

If vefkit helped you, a star on GitHub helps other people find it.

## License

MIT © [VEFK HQ](https://github.com/VefkHQ)
