# vefkit

One CLI for the chores around AI-assisted work. It starts with one command:

**`vefkit archive`** copies your AI session exports, agent outputs and project
notes into a git repo, **scans them for secrets before anything is written**,
and commits with a tidy `<area>: <what>` message.

Your work with Claude, Cursor and Codex ends up scattered over export folders
and project directories. A git archive makes it searchable, diffable and backed
up. The catch is that session logs are exactly where API keys get pasted.
`vefkit archive` is the copy-and-commit step with a seatbelt.

- Zero runtime dependencies, Node 20+
- Sources are read-only: vefkit never modifies or deletes anything in them
- A secret blocks the whole run before a single file is copied

## 30-second quickstart

```bash
npm install -g vefkit

mkdir my-archive && cd my-archive && git init
vefkit init                 # writes vefkit.config.json
# edit "sources" in vefkit.config.json to point at your folders
vefkit archive --dry-run    # see what would happen
vefkit archive              # copy, scan, commit
```

```text
✓ /Users/you/Documents/claude-exports → claude-sessions/  +12 ~0 -0, 0 unchanged, 3 excluded
    + claude-sessions/2026-12-01-logo-brief.md
    …
✓ commit 3f9a2c1  claude: sync 12 files (+12 ~0 -0)
```

Add `--push` to push after the commit. Without installing: `npx vefkit archive --dry-run`.

## Configuration

`vefkit.config.json` lives in the folder you run `vefkit` from (usually the
archive repo itself). Use `--config <path>` to point elsewhere.

```json
{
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
| `exclude` | `[]` | Extra patterns, added to the built-in list below. |
| `allowSecrets` | `[]` | Patterns for files that are archived without a secret scan. See below. |
| `maxFileSize` | `10MB` | Larger files are skipped. |
| `mirror` | `true` | Delete archive files whose source is gone (like `rsync --delete`). |

`vefkit.config.mjs` / `.js` with a default export also work. Each command reads
its own top-level key, so future commands will not collide with `archive`.

### What is never copied

Built in, no configuration needed:

- **Secrets and credentials:** `.env`, `.env.*` (except `.env.example`), `*.pem`,
  `*.key`, `*.p12`, `*.pfx`, `*.keystore`, `id_rsa*`, `id_ed25519*`, `.npmrc`, `.netrc`
- **Dependencies and build output:** `.git/`, `node_modules/`, `dist/`, `build/`,
  `out/`, `.next/`, `.nuxt/`, `.astro/`, `.vercel/`, `.turbo/`, `.cache/`,
  `coverage/`, `__pycache__/`, `.venv/`, `venv/`
- **Video, audio and heavy binaries:** `*.mp4`, `*.mov`, `*.avi`, `*.mkv`, `*.webm`,
  `*.wav`, `*.mp3`, `*.m4a`, `*.aac`, `*.flac`, `*.ogg`, `*.aif(f)`, `*.aep`,
  `*.psd`, `*.zip`, `*.dmg`
- **Raw transcripts:** `*.jsonl`, `*.jsonl.gz`
- Anything larger than `maxFileSize`, symlinks, `.DS_Store`

Patterns in `exclude` use a small gitignore-like syntax: `*` within a path
segment, `**` across segments, a trailing `/` for folders only, a leading `/`
to anchor at the source root, and `!pattern` to re-include (the last match wins,
so `"!*.jsonl"` brings raw transcripts back). Run with `--verbose` to see every
skipped file and the pattern that skipped it.

## The secret scan

Every new or changed file is scanned **before it is copied**. If anything is
found, nothing is copied, nothing is committed, and you get the file, the line
and the kind of secret, with the value redacted:

```text
✗ Secret scan blocked the commit: 1 finding in 1 file.
  /Users/you/Documents/notes/deploy.md
    line 14: GitHub token [github-token]  ghp_******** (40 chars)

  Nothing was copied or committed. To fix it:
    - remove or rotate the secret in the source file, or
    - add the file to "archive.exclude" in your config, or
    - if it is a false positive, put "vefkit-allow" on that line or "vefkit-allow-next-line" on the line above.
```

Detected: private key blocks, AWS access keys, GitHub tokens, Anthropic and
OpenAI keys, Google API keys, Slack tokens and webhooks, Stripe live keys, npm
tokens, Twilio API key SIDs, JWTs, passwords inside URLs, hard-coded
`api_key = "…"` style assignments, and unquoted `KEY=value` env lines. The env
rule skips identifiers such as `created_at_desc` and `user_profile_v2` and
function calls ending in `()`. Obvious placeholders (`your_api_key`, `<token>`,
`xxxx…`) are ignored.

When you cannot edit the file (generated exports, vendor docs full of example
tokens), list it in `archive.allowSecrets`, with the same pattern syntax as
`exclude`, relative to the source folder:

```json
{ "archive": { "allowSecrets": ["vendor-docs/**", "fixtures/fake-keys.md"] } }
```

Matching files are copied **without being scanned**, so keep the list narrow.
Every run prints which files skipped the scan.

This is a safety net, not a guarantee. It catches known token formats; it cannot
know that a random-looking string in prose is your password. For repos that
matter, also turn on your git host's push protection.

## Commands and options

```text
vefkit archive [options]
  -n, --dry-run          show what would change, write nothing
  -m, --message <text>   commit message (default: "<area>: sync N files (+a ~m -d)")
      --push             run "git push" after the commit
  -c, --config <path>    config file (default: ./vefkit.config.json)
  -v, --verbose          list every file, including excluded ones

vefkit init              create a starter vefkit.config.json
```

Exit codes: `0` ok, `1` secret scan blocked the commit, `2` usage or config
error, `3` git or file system error. `--dry-run` also exits `1` on a secret, so
it works as a check in scripts.

Only the configured target folders are staged and committed. Other uncommitted
work in the archive repo is left alone.

## Roadmap

`archive` is the first command of a growing toolkit: next is `vefkit lint` for
`CLAUDE.md`, skills and `.mcp.json`. See [ROADMAP.md](ROADMAP.md) and the
live [public roadmap board](https://github.com/orgs/VefkHQ/projects/2).

## Contributing

Issues labelled [`good first issue`](https://github.com/VefkHQ/vefkit/labels/good%20first%20issue)
are sized for an afternoon. Setup, commit style and the PR flow are in
[CONTRIBUTING.md](CONTRIBUTING.md); questions go to
[Discussions](https://github.com/VefkHQ/vefkit/discussions).

```bash
npm install
npm test        # type-checks, then runs the node:test suite
npm run build   # emits dist/
```

## License

MIT © [VEFK HQ](https://github.com/VefkHQ)
