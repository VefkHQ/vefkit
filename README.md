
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
- [Antigravity, OpenCode and Muse Code](docs/sessions.md#archive-antigravity-opencode-and-muse-code-sessions)
  and [Gemini CLI](docs/sessions.md#archive-gemini-cli-sessions)
  can each have their own Markdown archive
- Claude Code transcripts can be archived as readable Markdown pages with a
  project index ([how](docs/sessions.md#archive-claude-code-sessions-as-markdown))
- [Browse the whole archive](#browse-the-whole-archive) from one Markdown page

## Archive your AI sessions

[Claude Code](https://code.claude.com/docs/en/claude-directory) normally deletes
local transcripts older than 30 days. vefkit turns them into readable Markdown
pages and keeps those in your archive:

```bash
vefkit init --preset claude-code --preset codex   # in your archive repo
vefkit archive --dry-run
```

| Agent | How to archive it |
| --- | --- |
| Claude Code | `--preset claude-code` ([guide](docs/guides/keep-claude-code-sessions.md), [details](docs/sessions.md#archive-claude-code-sessions-as-markdown)) |
| Codex | `--preset codex` ([guide](docs/guides/keep-codex-sessions.md), [details](docs/sessions.md#source-presets)) |
| Gemini CLI | `--preset gemini` ([details](docs/sessions.md#archive-gemini-cli-sessions)) |
| Antigravity, OpenCode, Muse Code | a source in the config ([details](docs/sessions.md#archive-antigravity-opencode-and-muse-code-sessions)) |
| Cursor | not yet; `vefkit doctor --sessions` shows where the files are |

`vefkit doctor --sessions` lists the sessions it finds on this computer, without
opening them ([all locations](docs/sessions.md#find-saved-sessions)).
A page with a secret in it blocks the run like any other file. To keep the page
and mask the secret, see
[`onSecret`](docs/sessions.md#archive-claude-code-sessions-as-markdown).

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
[`vefkit doctor --sessions`](docs/sessions.md#find-saved-sessions).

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
holds a secret is shown masked.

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

Detected: private key blocks, AWS access keys, AWS secret access keys, GitHub tokens, Anthropic and
OpenAI keys, Google API keys, Slack tokens and webhooks, Discord webhook URLs, Stripe live keys, webhook signing secrets (`whsec_`), npm
tokens, PyPI API tokens, crates.io API tokens, Doppler tokens, RubyGems.org API keys, Cloudflare API tokens and Origin CA keys, Twilio API key SIDs, Telegram bot tokens, OpenRouter keys, Replicate tokens, Hugging Face tokens, SendGrid keys, Groq API keys, JWTs, passwords inside
URLs, passwords in `curl -u user:password` commands, `Authorization: Bearer`
headers, GitLab tokens (access, deploy, runner, job, trigger, feed, agent and the other documented prefixes), Grafana service account and Cloud access policy tokens, DigitalOcean tokens, Sentry auth tokens, age secret keys, Azure Storage account keys in connection strings, Supabase secret keys, Shopify access tokens, HashiCorp Vault tokens, Tailscale keys, Notion tokens, and hard-coded
`api_key = "…"` and `DB_PASSWORD=…` style assignments.

It also looks inside base64, gzip, zstd, tar and ZIP files (`.docx`, `.xlsx`).
Placeholders such as `your_api_key` and vendor sample keys are not findings.

This is a safety net, not a guarantee. It catches known token formats; it cannot
know that a random-looking string in prose is your password. For repos that
matter, also turn on your git host's push protection
(see [Keep your archive private](#keep-your-archive-private)).

More: [what each rule reads and leaves out](docs/secret-scan.md),
[your own rules and switching one off](docs/secret-scan.md#custom-rules-and-disabled-rules),
the [threat model](docs/threat-model.md), which says what the scan does not catch,
and [how fast it is](docs/performance.md).

### Scan any folder

The same rules run on their own, with no config file and no git repo. Nothing is
written, and the exit code is `1` when something is found:

```bash
npx @vefkhq/vefkit scan .    # the current folder, without installing
vefkit scan notes/ deploy.md       # folders and single files
pbpaste | vefkit scan -            # standard input, reported as (stdin)
vefkit scan --staged               # what git commit is about to record
```

`.env` files, key files and raw `.jsonl` transcripts are read too. For all
options see [Scan any folder](docs/secret-scan.md#scan-any-folder). In a repo
that already has findings, start with a
[baseline](docs/secret-scan.md#adopt-it-in-a-repo-that-already-has-findings):
then only new ones fail.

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
that already has findings, commit a [baseline](docs/secret-scan.md#adopt-it-in-a-repo-that-already-has-findings) first.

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
| `skill/frontmatter` | error | `SKILL.md` has no frontmatter, the frontmatter cannot be read, `name` or `description` is missing or empty, the description is over 1,024 characters, or `compatibility` is over 500. | |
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
  source also has a [session coverage](docs/sessions.md#check-session-coverage) object named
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
  config switched off (see [Custom rules and disabled rules](docs/secret-scan.md#custom-rules-and-disabled-rules)).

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
[Archive Claude Code sessions as Markdown](docs/sessions.md#archive-claude-code-sessions-as-markdown)
and [Why archive?](#archive-your-ai-sessions).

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
