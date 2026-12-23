# Roadmap

Live status and priorities are on the
[public roadmap board](https://github.com/orgs/VefkHQ/projects/2). This file is
the short version: what shipped, what is next, and the ideas we want to keep but
are not working on. Last checked: 2026-12-22.

vefkit is one CLI whose commands grow over time. Each command solves one chore
around AI-assisted work, ships on its own, and shares the same config file
(`vefkit.config.*`, one top-level key per command).

| Version | Theme | Status |
| --- | --- | --- |
| v0.1.0 | `vefkit archive`, `vefkit init` | published on npm as [`@vefkhq/vefkit`](https://www.npmjs.com/package/@vefkhq/vefkit) |
| v0.1.x | `vefkit scan`, `rules`, `doctor`, `index`, more secret rules, hardening | on `main`, not yet on npm |
| v0.2 | `vefkit lint` | in progress |
| later | ideas below, `vefkit fleet`, `vefkit docs` | not scheduled |

## v0.1.x: `archive` and `scan`

Copy AI session exports and notes into a git repo, scan for secrets, commit.
What is already on `main` is listed in the [CHANGELOG](CHANGELOG.md). Open work
is in the [v0.1.x milestone](https://github.com/VefkHQ/vefkit/milestone/1).

Known limits:

- Windows is not covered by CI yet ([#7](https://github.com/VefkHQ/vefkit/issues/7)).
- The secret scan is pattern-based: known token formats and `key = "value"` assignments, no entropy analysis.
- One archive repo per config file.

## v0.2: `lint`

Catch mistakes in the files that steer coding agents, before the agent does.
Open work is in the [v0.2 milestone](https://github.com/VefkHQ/vefkit/milestone/2).

- `CLAUDE.md` / `AGENTS.md`: broken file references, oversized files, contradicting rules, secrets ([#13](https://github.com/VefkHQ/vefkit/issues/13))
- Skills (`SKILL.md`): frontmatter, missing or vague `description`, dead links to bundled files ([#14](https://github.com/VefkHQ/vefkit/issues/14))
- `.mcp.json`: schema, duplicate server names, hard-coded tokens ([#15](https://github.com/VefkHQ/vefkit/issues/15))
- Machine-readable output and a non-zero exit code for CI ([#12](https://github.com/VefkHQ/vefkit/issues/12), [#19](https://github.com/VefkHQ/vefkit/issues/19))
- `--fix` for the safe cases ([#21](https://github.com/VefkHQ/vefkit/issues/21))

## Later

Ideas we like and have not scheduled. Their issues are closed to keep the open
list short; the write-ups stay there. If you want to build one, open a
[discussion](https://github.com/VefkHQ/vefkit/discussions) first.

- **Redact instead of block**: archive a copy with the secrets replaced ([#107](https://github.com/VefkHQ/vefkit/issues/107))
- **Watch mode**: `vefkit archive --watch` ([#44](https://github.com/VefkHQ/vefkit/issues/44))
- **Documentation site** on GitHub Pages ([#24](https://github.com/VefkHQ/vefkit/issues/24))
- **Homebrew tap** ([#26](https://github.com/VefkHQ/vefkit/issues/26))
- **Automatic release of stale issue claims** ([#61](https://github.com/VefkHQ/vefkit/issues/61))
- **`fleet`** (idea stage): run one check or command across many repos from a single list
- **`docs`** (idea stage): generate and refresh project docs from the repo itself

Order and scope follow real use: a command moves up when we need it in our own work.
