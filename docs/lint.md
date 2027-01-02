# Lint agent files

The full reference of `vefkit lint`. The table of all rules is in the
[README](../README.md#lint-agent-files).

## What it reads and prints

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

## Notes on the memory rules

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

## Notes on the skill rules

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

## Notes on the subagent rule

- The fields and the reasons why Claude Code skips a file follow the
  [Claude Code subagents page](https://code.claude.com/docs/en/sub-agents),
  checked on 2026-12-26. `model` is not checked against a list, and an unknown
  field that is not close to a known one is left alone.
- Claude Code treats Markdown without frontmatter in that folder, such as a
  `README.md`, as documentation, so it is not reported. Neither is frontmatter
  that has no subagent field at all.
- When the frontmatter cannot be read, only the first problem is shown.
- Agents of plugins (`agents/` outside a `.claude` folder) are not checked.

## Notes on the `.mcp.json` rules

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

## Notes on the hook rules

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

## Notes on the security rules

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

## Fix the safe cases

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

## Lint configuration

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

## Lint output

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
