# Roadmap

Live status and priorities are on the
[public roadmap board](https://github.com/orgs/VefkHQ/projects/2). This file is
the short version: what shipped, what is next, and the ideas we want to keep but
are not working on. Last checked: 2026-12-24.

vefkit is one CLI whose commands grow over time. Each command solves one chore
around AI-assisted work, ships on its own, and shares the same config file
(`vefkit.config.*`, one top-level key per command).

| Version | Theme | Status |
| --- | --- | --- |
| v0.1.0 | `vefkit archive`, `vefkit init` | on npm |
| v0.2.0 | `scan`, `lint`, `doctor`, `index`, `rules`, `completion`, session pages for five agents, hardening | on npm as [`@vefkhq/vefkit`](https://www.npmjs.com/package/@vefkhq/vefkit) |
| next | open issues in the [v0.1.x](https://github.com/VefkHQ/vefkit/milestone/1) and [v0.2](https://github.com/VefkHQ/vefkit/milestone/2) milestones | in progress |
| later | ideas below, `vefkit fleet`, `vefkit docs` | not scheduled |

## Next

- Windows as a required CI platform ([#7](https://github.com/VefkHQ/vefkit/issues/7))
- The column of each finding ([#130](https://github.com/VefkHQ/vefkit/issues/130))
- Assignments inside JSON-escaped strings ([#133](https://github.com/VefkHQ/vefkit/issues/133)) and unquoted `KEY=value` lines ([#9](https://github.com/VefkHQ/vefkit/issues/9))
- The GitHub Action (on `main`) in a release ([#23](https://github.com/VefkHQ/vefkit/issues/23))
- `vefkit scan --staged` for commit hooks ([#216](https://github.com/VefkHQ/vefkit/issues/216))
- Text inside `.docx`, `.xlsx` and `.zip` files ([#217](https://github.com/VefkHQ/vefkit/issues/217))
- A faster scan on large folders ([#218](https://github.com/VefkHQ/vefkit/issues/218))
- Gemini CLI sessions as Markdown pages ([#219](https://github.com/VefkHQ/vefkit/issues/219))
- `lint` for more agent files: GEMINI.md and Copilot instructions ([#220](https://github.com/VefkHQ/vefkit/issues/220)), subagents ([#221](https://github.com/VefkHQ/vefkit/issues/221)), hooks ([#222](https://github.com/VefkHQ/vefkit/issues/222))

Known limits:

- The secret scan is pattern-based: known token formats and `key = "value"` assignments, no entropy analysis.
- One archive repo per config file.
- Cursor sessions cannot be converted yet ([#11](https://github.com/VefkHQ/vefkit/issues/11)).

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
