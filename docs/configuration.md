# Configuration

Every key of `vefkit.config.json`, and what the archive never copies.

## The config file

`vefkit.config.json` lives in the folder you run `vefkit` from (usually the
archive repo itself). Use `--config <path>` to point elsewhere. Small configs
to copy, each checked by a test, are in [`examples/`](../examples/).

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
| `decodeDepth` | `1` | Levels of base64 the secret scan decodes: `0` is off, `3` is the most. See [the secret scan](../README.md#the-secret-scan). |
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

## What is never copied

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

## Protected files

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

## File modes

Copied files are written to the archive as `0644`, so executable bits from a
source script are never committed (`git ls-files --stage` shows `100644`). A
source file that is not readable by group or others is written as `0600`
instead. Directories created by vefkit keep your umask. On Windows, where file
mode bits do not apply, mode handling is skipped.
