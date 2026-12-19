# Roadmap

Live status, priorities, and target dates live on the
[public roadmap board](https://github.com/orgs/VefkHQ/projects/2).

vefkit is one CLI whose commands grow over time. Each command solves one chore
around AI-assisted work, ships on its own, and shares the same config file
(`vefkit.config.*`, one top-level key per command).

| Version | Command | Status |
| --- | --- | --- |
| v0.1 | `vefkit archive` | built, not yet published to npm |
| v0.2 | `vefkit lint` | next |
| later | `vefkit fleet`, `vefkit docs` | idea stage |

## v0.1: `archive`

Copy AI session exports and notes into a git repo, scan for secrets, commit.

- [x] Stack decision: Node 20+, TypeScript, zero runtime dependencies, `node:test`
- [x] CLI skeleton with a subcommand registry (`src/commands/`)
- [x] Config file: `vefkit.config.json` / `.mjs` / `.js`, validated with field-level errors
- [x] Built-in excludes: env files, keys, `node_modules`, build output, video/audio, `.jsonl`, files over 10 MB
- [x] User excludes with gitignore-like patterns and `!` re-includes
- [x] Secret scan that blocks before copying and explains each finding
- [x] `--dry-run`
- [x] `<area>: <what>` commit message, `--message` override
- [x] `--push`
- [x] Mirror mode (delete archive files whose source is gone)
- [x] `vefkit init`
- [x] Tests: config parsing, exclude rules, secret detection, end-to-end git flow
- [x] README with a 30-second quickstart
- [x] MIT license, CHANGELOG
- [x] CI workflow (GitHub Actions: Node 20/22/24 on Linux, Node 22 on macOS)
- [x] Local end-to-end run on a sample config
- [x] Create the public repo `VefkHQ/vefkit` and push `main`
- [x] First green CI run on GitHub
- [x] Contributor docs, issue and PR templates
- [ ] Try it for a week on the real archive, in place of the old zsh script
- [ ] `npm publish` as `vefkit@0.1.0` (needs owner OK)
- [ ] Tag `v0.1.0` and write the GitHub release (needs owner OK)

Known limits, accepted for v0.1:

- Not tested on Windows yet (paths are handled with `node:path`, but CI covers Linux and macOS only).
- The secret scan is pattern-based: known token formats and `key = "value"` assignments, no entropy analysis.
- One archive repo per config file.

## v0.2: `lint`

Catch mistakes in the files that steer coding agents, before the agent does.

- [ ] `CLAUDE.md` / `AGENTS.md`: broken file references, oversized files, contradicting rules, secrets
- [ ] Skills (`SKILL.md`): frontmatter schema, missing or too-vague `description`, dead links to bundled files
- [ ] `.mcp.json`: schema, duplicate server names, hard-coded tokens (reuses the archive secret rules), commands not on PATH
- [ ] `--format json` and a non-zero exit code for CI
- [ ] `--fix` for the safe cases
- [ ] v0.1 follow-ups: `archive.allowSecrets` path list, `vefkit archive --staged-only` as a pre-commit hook

## Later

- **`fleet`**: run one check or command across many repos (status, stale branches, missing configs) from a single list.
- **`docs`**: generate and refresh project docs (command reference, changelog drafts) from the repo itself.
- Windows CI, shell completions, a Homebrew tap.

Open work is tracked in [issues](https://github.com/VefkHQ/vefkit/issues), grouped by the
[v0.1.x](https://github.com/VefkHQ/vefkit/milestone/1) and [v0.2](https://github.com/VefkHQ/vefkit/milestone/2) milestones.

Order and scope follow real use: a command moves up when we need it in our own work.
